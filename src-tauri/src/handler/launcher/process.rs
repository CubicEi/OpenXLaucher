use crate::handler::game_dir::canonical_game_dir;
use crate::handler::launcher::game_process_state::{
    claim_termination_request, clear_process_if_pid, game_process_store, insert_process,
    mark_fully_started_if_pid, reset_termination_request_if_pid, GameProcess,
};
use crate::handler::launcher::startup_detection::{
    line_indicates_client_ready, needs_startup_complete_fallback,
};
use crate::handler::mod_update_locks::is_game_dir_mod_update_locked;
use serde::Serialize;
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use serde_json::json;
use tauri::Emitter;

use crate::handler::launch_trace_log::{launch_trace, launch_trace_error, launch_trace_warn};

fn is_game_fully_started(line: &str) -> bool {
    line_indicates_client_ready(line)
}

/// 早期版本与 1.6 以下常将日志写入 `logs/latest.log` 而非 stdout。
fn spawn_latest_log_watcher(
    game_dir: PathBuf,
    pid: u32,
    app_handle: tauri::AppHandle,
    started: std::sync::Arc<std::sync::atomic::AtomicBool>,
) {
    thread::spawn(move || {
        let log_path = game_dir.join("logs").join("latest.log");
        let deadline = Instant::now() + Duration::from_secs(180);
        let mut processed_lines = 0usize;
        while Instant::now() < deadline {
            if let Ok(content) = std::fs::read_to_string(&log_path) {
                let lines: Vec<&str> = content.lines().collect();
                for line in lines.iter().skip(processed_lines) {
                    if is_game_fully_started(line) && claim_startup_transition(&started) {
                        let is_current = {
                            let mut store = game_process_store().lock().unwrap();
                            mark_fully_started_if_pid(&mut store, pid)
                        };
                        if is_current {
                            let _ = app_handle.emit("game-fully-started", GamePidEvent { pid });
                        }
                        return;
                    }
                }
                processed_lines = lines.len();
            }
            thread::sleep(Duration::from_millis(400));
        }
    });
}

fn maybe_emit_fully_started(
    line: &str,
    pid: u32,
    started: &std::sync::atomic::AtomicBool,
    app_handle: &tauri::AppHandle,
) {
    if !is_game_fully_started(line) || !claim_startup_transition(started) {
        return;
    }
    let is_current_process = {
        let mut store = game_process_store().lock().unwrap();
        mark_fully_started_if_pid(&mut store, pid)
    };
    if is_current_process {
        let _ = app_handle.emit("game-fully-started", GamePidEvent { pid });
    }
}

/// 将进程结束状态转换为可展示的退出码。
/// Unix 上 `ExitStatus::code()` 在进程被信号终止时为 None；以前这类情况统一
/// 显示为 -1，无法区分 SIGABRT/SIGKILL 等真实原因。约定用负信号号表示它们。
pub(super) fn display_exit_code(status: std::process::ExitStatus) -> i32 {
    if let Some(code) = status.code() {
        return code;
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return -signal;
        }
    }

    -1
}

/// 游戏日志事件，发送给前端的结构体
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GameLogEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) pid: Option<u32>,
    pub(super) level: String,
    pub(super) message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GameProcessStartedEvent {
    pid: u32,
    game_dir: String,
    display_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GamePidEvent {
    pid: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GameExitedEvent {
    pid: u32,
    exit_code: i32,
    game_dir: String,
    /// True when the launcher requested kill/stop (not a spontaneous crash).
    termination_requested: bool,
    /// ZIP file name under OpenX/logs/game-launches/ when finalize succeeded.
    #[serde(skip_serializing_if = "Option::is_none")]
    report_file_name: Option<String>,
}

/// 解析 Minecraft log4j 日志行，提取日志级别
/// 支持格式: [HH:MM:SS] [Thread/LEVEL]: message
fn parse_log_level(line: &str) -> &'static str {
    // 跳过时间戳等标签，查找 [线程/LEVEL] 模式。
    let mut remaining = line;
    while let Some(start) = remaining.find('[') {
        let after_start = &remaining[start + 1..];
        let Some(end) = after_start.find(']') else {
            break;
        };
        let tag = &after_start[..end];
        if let Some(slash) = tag.rfind('/') {
            let level = &tag[slash + 1..];
            match level.to_uppercase().as_str() {
                "ERROR" | "FATAL" => return "error",
                "WARN" | "WARNING" => return "warn",
                _ => {}
            }
        }
        remaining = &after_start[end + 1..];
    }
    // fallback: 全文扫描关键词
    let u = line.to_uppercase();
    if u.contains("[ERROR]") || u.contains("[FATAL]") || u.contains("STDERR:") {
        "error"
    } else if u.contains("[WARN]") || u.contains("[WARNING]") {
        "warn"
    } else {
        "info"
    }
}

fn claim_startup_transition(started: &std::sync::atomic::AtomicBool) -> bool {
    started
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_ok()
}

#[cfg(unix)]
fn ensure_owner_executable(path: &std::path::Path) -> Result<(), String> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let metadata = std::fs::metadata(path).map_err(|e| format!("无法读取 Java 文件信息: {}", e))?;
    let permissions = metadata.permissions();
    if permissions.mode() & 0o100 != 0 {
        return Ok(());
    }

    let current_uid = nix::unistd::Uid::effective().as_raw();
    if metadata.uid() != current_uid {
        return Err(format!(
            "Java 文件不属于当前用户，不能修改执行权限: {}",
            path.display()
        ));
    }

    info!("Java 缺少所有者执行权限，正在修复: {}", path.display());
    let mut new_permissions = permissions;
    new_permissions.set_mode(new_permissions.mode() | 0o100);
    std::fs::set_permissions(path, new_permissions)
        .map_err(|e| format!("无法设置 Java 执行权限: {}", e))
}

/// 将启动配置中的优先级映射并应用到已启动的游戏进程。
/// Windows: BELOW_NORMAL / NORMAL / HIGH；失败仅记日志，不中断启动。
fn apply_process_priority(child: &std::process::Child, priority: &str) {
    let level = match priority {
        "low" | "medium" | "high" => priority,
        _ => "medium",
    };

    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use winapi::shared::minwindef::FALSE;
        use winapi::um::processthreadsapi::SetPriorityClass;
        use winapi::um::winbase::{
            BELOW_NORMAL_PRIORITY_CLASS, HIGH_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS,
        };

        let class = match level {
            "low" => BELOW_NORMAL_PRIORITY_CLASS,
            "high" => HIGH_PRIORITY_CLASS,
            _ => NORMAL_PRIORITY_CLASS,
        };
        let handle = child.as_raw_handle() as winapi::um::winnt::HANDLE;
        let ok = unsafe { SetPriorityClass(handle, class) };
        if ok == FALSE {
            warn!(
                "设置游戏进程优先级失败 (PID {}, priority={})",
                child.id(),
                level
            );
        } else {
            info!(
                "已设置游戏进程优先级: {} (PID {})",
                level,
                child.id()
            );
        }
    }

    #[cfg(unix)]
    {
        // nice 值：低=10、中=0、高=-5（提高优先级可能因权限失败，忽略即可）
        let nice = match level {
            "low" => 10,
            "high" => -5,
            _ => 0,
        };
        let pid = child.id() as i32;
        let rc = unsafe { libc::setpriority(libc::PRIO_PROCESS, pid as u32, nice) };
        if rc != 0 {
            warn!(
                "设置游戏进程优先级失败 (PID {}, nice={}, priority={})",
                pid, nice, level
            );
        } else {
            info!(
                "已设置游戏进程优先级: {} / nice={} (PID {})",
                level, nice, pid
            );
        }
    }

    #[cfg(not(any(windows, unix)))]
    {
        let _ = (child, level);
    }
}

pub fn run_command(
    args: Vec<String>,
    javaPath: PathBuf,
    MCPath: PathBuf,
    app_handle: tauri::AppHandle,
    minecraft_version: String,
    game_directory: String,
    display_name: String,
    process_priority: String,
) -> Result<(), Box<dyn std::error::Error>> {
    // 检查 Java 路径是否存在
    if !javaPath.exists() {
        launch_trace_error(
            "rust.spawn",
            "Java 可执行文件不存在",
            Some(json!({ "javaPath": javaPath.display().to_string() })),
        );
        return Err(format!("Java 路径不存在: {}", javaPath.display()).into());
    }

    // 校验 java_path 不是一个 .jar 文件
    if let Some(ext) = javaPath.extension() {
        if ext.eq_ignore_ascii_case("jar") {
            return Err(format!(
                "Java 路径指向了一个 .jar 文件而非 Java 可执行文件: {}\n请设置为 java 或 javaw 可执行文件的路径，例如 /usr/bin/java",
                javaPath.display()
            ).into());
        }
    }

    // 在 Unix 系统上检查并修复执行权限
    #[cfg(unix)]
    {
        ensure_owner_executable(&javaPath)?;
    }

    // 确保工作目录存在
    if !MCPath.exists() {
        std::fs::create_dir_all(&MCPath)
            .map_err(|e| format!("无法创建游戏目录 {}: {}", MCPath.display(), e))?;
    }

    let mut command = if cfg!(any(
        target_os = "windows",
        target_os = "linux",
        target_os = "macos"
    )) {
        Command::new(&javaPath)
    } else {
        return Err("不支持的操作系统".to_string().into());
    };

    // 设置工作目录为 minecraft_path（共享资源目录）
    // 游戏的实际运行目录通过 --game-dir 参数传递
    command.current_dir(&MCPath);
    command.args(&args);
    // 捕获标准输出和错误输出以便转发日志到前端
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());

    let game_dir_key = canonical_game_dir(Path::new(&game_directory));
    if is_game_dir_mod_update_locked(&game_dir_key) {
        launch_trace_warn(
            "rust.spawn",
            "实例模组更新中，拒绝启动",
            Some(json!({ "gameDir": game_dir_key })),
        );
        return Err("该实例模组正在更新，请稍后再启动".into());
    }

    // 持有同一个锁完成“启动 + 登记”，避免并发 spawn 互相覆盖登记。
    let mut store = game_process_store()
        .lock()
        .map_err(|e| format!("无法读取游戏进程状态: {}", e))?;

    match command.spawn() {
        Ok(mut child) => {
            let pid = child.id();
            info!("游戏启动成功，进程ID: {}", pid);
            launch_trace(
                "rust.spawn",
                "Java 子进程已创建",
                Some(json!({
                    "pid": pid,
                    "javaPath": javaPath.display().to_string(),
                    "workDir": MCPath.display().to_string(),
                    "gameDir": game_directory,
                    "displayName": display_name,
                    "argCount": args.len(),
                })),
            );
            apply_process_priority(&child, &process_priority);

            // 从子进程取出 stdout/stderr 管道
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();

            let label = if display_name.trim().is_empty() {
                game_dir_key.clone()
            } else {
                display_name.clone()
            };

            // 追加到全局多进程登记表（启动中，尚未完成初始化）。
            insert_process(
                &mut store,
                GameProcess {
                    pid,
                    fully_started: false,
                    termination_requested: false,
                    minecraft_version: minecraft_version.clone(),
                    game_dir: game_dir_key.clone(),
                    display_name: label.clone(),
                    started_seq: 0,
                },
            )?;
            drop(store);

            let launch_parameters = args.join("\n");
            crate::handler::game_launch_log::begin_session(
                pid,
                &label,
                &game_dir_key,
                &launch_parameters,
            );

            let _ = app_handle.emit(
                "game-process-started",
                GameProcessStartedEvent {
                    pid,
                    game_dir: game_dir_key.clone(),
                    display_name: label,
                },
            );

            // 用于检测"完全启动"的共享 flag
            let fully_started_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

            // 早期版本日志极少：若进程仍在运行，超时后视为启动成功，避免 UI 卡在 JVM 启动
            spawn_latest_log_watcher(
                PathBuf::from(&game_directory),
                pid,
                app_handle.clone(),
                fully_started_flag.clone(),
            );

            if needs_startup_complete_fallback(&minecraft_version)
                || needs_startup_complete_fallback(&display_name)
            {
                let handle = app_handle.clone();
                let flag = fully_started_flag.clone();
                let version_for_log = minecraft_version.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(10));
                    if !claim_startup_transition(&flag) {
                        return;
                    }
                    let is_current_process = {
                        let mut store = game_process_store().lock().unwrap();
                        mark_fully_started_if_pid(&mut store, pid)
                    };
                    if is_current_process {
                        info!(
                            "早期版本启动超时回退：视为已启动 (pid={}, version={})",
                            pid, version_for_log
                        );
                        let _ = handle.emit("game-fully-started", GamePidEvent { pid });
                    }
                });
            }

            // 读取 stdout / stderr；保留 JoinHandle，以便 wait 后收齐末尾日志再 finalize。
            let mut reader_handles = Vec::new();

            if let Some(out) = stdout {
                let handle = app_handle.clone();
                let flag = fully_started_flag.clone();
                reader_handles.push(thread::spawn(move || {
                    let reader = BufReader::new(out);
                    for line in reader.lines() {
                        if let Ok(line) = line {
                            crate::handler::game_launch_log::append_line(pid, &line);
                            let level = parse_log_level(&line).to_string();
                            println!("[{}] {}", level, line);
                            let _ = handle.emit(
                                "game-log",
                                GameLogEvent {
                                    pid: Some(pid),
                                    level: level.clone(),
                                    message: line.clone(),
                                },
                            );
                            maybe_emit_fully_started(&line, pid, &flag, &handle);
                        }
                    }
                }));
            }

            if let Some(err) = stderr {
                let handle = app_handle.clone();
                let flag = fully_started_flag.clone();
                reader_handles.push(thread::spawn(move || {
                    let reader = BufReader::new(err);
                    for line in reader.lines() {
                        if let Ok(line) = line {
                            crate::handler::game_launch_log::append_line(pid, &line);
                            let level = parse_log_level(&line).to_string();
                            println!("[{}] {}", level, line);
                            let _ = handle.emit(
                                "game-log",
                                GameLogEvent {
                                    pid: Some(pid),
                                    level: level.clone(),
                                    message: line.clone(),
                                },
                            );
                            maybe_emit_fully_started(&line, pid, &flag, &handle);
                        }
                    }
                }));
            }

            // 在后台线程中等待进程结束，结束时向前端发送事件
            thread::spawn(move || {
                let exit_code = match child.wait() {
                    Ok(status) => display_exit_code(status),
                    Err(e) => {
                        error!("等待游戏进程 {} 时出错: {}", pid, e);
                        -1
                    }
                };

                info!("游戏进程 {} 已结束，退出码: {}", pid, exit_code);

                for handle in reader_handles {
                    let _ = handle.join();
                }

                // 仅清除此等待线程对应的进程。旧线程不能清除或上报新进程。
                let (
                    should_emit,
                    launched_mc_version,
                    launched_game_dir,
                    termination_requested,
                    fully_started,
                ) = game_process_store()
                    .lock()
                    .map(|mut store| {
                        let snapshot = store.get(&pid).map(|gp| {
                            (
                                gp.minecraft_version.clone(),
                                gp.game_dir.clone(),
                                gp.termination_requested,
                                gp.fully_started,
                            )
                        });
                        let mc = snapshot
                            .as_ref()
                            .map(|s| s.0.clone())
                            .unwrap_or_default();
                        let gd = snapshot
                            .as_ref()
                            .map(|s| s.1.clone())
                            .unwrap_or_default();
                        let term = snapshot.as_ref().map(|s| s.2).unwrap_or(false);
                        let started = snapshot.map(|s| s.3).unwrap_or(false);
                        (clear_process_if_pid(&mut store, pid), mc, gd, term, started)
                    })
                    .unwrap_or((false, String::new(), String::new(), false, false));

                let report_file_name =
                    match crate::handler::game_launch_log::finalize_session(
                        pid,
                        exit_code,
                        termination_requested,
                        fully_started,
                    ) {
                        Ok(path) => Path::new(&path)
                            .file_name()
                            .and_then(|n| n.to_str())
                            .map(|s| s.to_string()),
                        Err(e) => {
                            warn!("写入游戏启动日志 ZIP 失败 (PID {}): {}", pid, e);
                            None
                        }
                    };

                if should_emit {
                    if exit_code == 0 && !launched_mc_version.is_empty() {
                        crate::handler::mod_updates::on_successful_game_exit(
                            &launched_mc_version,
                            &launched_game_dir,
                        );
                    }
                    let _ = app_handle.emit(
                        "game-exited",
                        GameExitedEvent {
                            pid,
                            exit_code,
                            game_dir: launched_game_dir,
                            termination_requested,
                            report_file_name,
                        },
                    );
                }
            });
            Ok(())
        }
        Err(e) => {
            let msg = format!("游戏启动失败 (Java: {}): {}", javaPath.display(), e);
            launch_trace_error(
                "rust.spawn",
                "Command::spawn 失败",
                Some(json!({
                    "error": e.to_string(),
                    "javaPath": javaPath.display().to_string(),
                })),
            );
            println!("{}", msg);
            Err(msg.into())
        }
    }
}

#[cfg(windows)]
fn terminate_process(pid: u32) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("无法运行 taskkill: {}", e))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "taskkill 失败: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

#[cfg(not(windows))]
fn terminate_process(pid: u32) -> Result<(), String> {
    let output = Command::new("kill")
        .args(["-9", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("无法运行 kill: {}", e))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "kill 失败: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

/// 终止指定（或最近一个）游戏进程（在游戏未完全启动前可调用）
#[tauri::command]
pub fn kill_game_process(pid: Option<u32>) -> Result<String, String> {
    // 先在锁内登记终止请求，再释放锁运行外部命令。
    let (target_pid, started) = {
        let mut store = game_process_store().lock().map_err(|e| e.to_string())?;
        claim_termination_request(&mut store, pid)?
    };

    if let Err(error) = terminate_process(target_pid) {
        if let Ok(mut store) = game_process_store().lock() {
            reset_termination_request_if_pid(&mut store, target_pid);
        }
        return Err(error);
    }

    if started {
        Ok(format!("游戏进程 (PID {}) 已终止", target_pid))
    } else {
        Ok(format!("启动中的游戏进程 (PID {}) 已取消", target_pid))
    }
}
