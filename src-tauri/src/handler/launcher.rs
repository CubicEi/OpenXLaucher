mod arguments;
pub(crate) mod game_process_state;
mod identity;
mod java_runtime;
mod memory;
mod process;
mod startup_detection;

use std::path::PathBuf;

use serde_json::json;

use crate::handler::launch_trace_log::{launch_trace, launch_trace_error, launch_trace_warn};
use arguments::{build_jvm_arguments_inner, VersionJson};
use java_runtime::{get_java_major_version, required_java_major_from_jar};
use crate::downloader::mod_loader_installer_shared::pick_java_executable;
use crate::handler::config::is_auto_java_selection;
use crate::handler::game_dir::compute_game_directory;
use process::run_command;
use tauri::Emitter;

pub use arguments::build_jvm_arguments;
pub use game_process_state::get_running_game_state;
pub use process::kill_game_process;

/// 启动游戏（构建参数并执行 Java 进程）
#[tauri::command]
pub fn launch_game(
    app: tauri::AppHandle,
    minecraft_path: &str,
    java_path: &str,
    wrapper_path: &str,
    max_memory: &str,
    version_name: &str,
    minecraft_version: &str,
    player_name: &str,
    auth_token: &str,
    uuid: &str,
    authlib_injector_path: &str,
    yggdrasil_api: &str,
    prefetched_data: &str,
    loadType: &str,
    loadName: &str,
    window_width: &str,
    window_height: &str,
    custom_jvm_args: &str,
    process_priority: Option<String>,
    // Extra Minecraft client args appended after the main class (e.g. `--server` / quickPlay).
    extra_game_args: Option<Vec<String>>,
) -> Result<String, String> {
    crate::handler::system::schedule_launcher_profiles_check();

    launch_trace(
        "rust.entry",
        "launch_game 开始",
        Some(json!({
            "versionName": version_name,
            "minecraftVersion": minecraft_version,
            "playerName": player_name,
            "loadType": loadType,
            "loadName": loadName,
            "javaPath": java_path,
            "autoJava": is_auto_java_selection(java_path),
            "maxMemory": max_memory,
            "hasAuthToken": !auth_token.is_empty(),
            "authTokenLen": auth_token.len(),
            "uuidLen": uuid.len(),
            "hasYggdrasil": !yggdrasil_api.is_empty(),
            "processPriority": process_priority,
        })),
    );

    let mut resolved_java_path = if is_auto_java_selection(java_path) {
        let picked = pick_java_executable(minecraft_version);
        if picked.is_empty() {
            launch_trace_error(
                "rust.java",
                "自动选择 Java 失败：无可用安装",
                Some(json!({ "minecraftVersion": minecraft_version })),
            );
            return Err(
                "未配置可用的 Java：请先扫描或添加 Java，或下载对应版本的 Java 运行时".to_string(),
            );
        }
        launch_trace(
            "rust.java",
            "自动选择 Java",
            Some(json!({
                "minecraftVersion": minecraft_version,
                "resolvedJavaPath": picked,
            })),
        );
        picked
    } else {
        java_path.to_string()
    };
    let version_json_path = PathBuf::from(minecraft_path)
        .join("versions")
        .join(version_name)
        .join(format!("{}.json", version_name));

    let metadata_major: Option<u32> = (|| {
        let file = std::fs::File::open(&version_json_path).ok()?;
        let vj: VersionJson = serde_json::from_reader(file).ok()?;
        vj.java_version.map(|jv| jv.major_version)
    })();

    let version_jar_path = PathBuf::from(minecraft_path)
        .join("versions")
        .join(version_name)
        .join(format!("{}.jar", version_name));
    let jar_major = required_java_major_from_jar(&version_jar_path);
    let target_major = match (metadata_major, jar_major) {
        (Some(metadata), Some(actual)) if actual > metadata => {
            println!(
                "[启动器] 版本 JSON 声明 Java {}，但游戏 JAR 字节码需要 Java {}，以 JAR 为准",
                metadata, actual
            );
            Some(actual)
        }
        (Some(metadata), _) => Some(metadata),
        (None, actual) => actual,
    };

    if let Some(major) = target_major {
        println!(
            "[启动器] 版本 {} 的 javaVersion.majorVersion = {}",
            version_name, major
        );

        let current_major =
            crate::handler::java_scanner::validate_java_path(resolved_java_path.clone())
                .ok()
                .map(|inst| inst.major_version);

        let needs_swap = match current_major {
            Some(m) => {
                println!(
                    "[启动器] 当前 Java 路径 {} 的大版本号 = {}",
                    resolved_java_path,
                    m
                );
                m != major as i32
            }
            None => {
                println!(
                    "[启动器] 当前 Java 路径 {} 无效或无法获取版本号",
                    resolved_java_path
                );
                true
            }
        };

        if needs_swap {
            println!(
                "[启动器] Java 版本不匹配（需要 {}），正在搜索匹配的 Java 安装...",
                major
            );
            if let Some(matched) = crate::handler::java_scanner::find_java_by_major_version(major) {
                println!(
                    "[启动器] 已自动切换到匹配的 Java: {} (版本 {})",
                    matched.path, matched.version
                );
                resolved_java_path = matched.path.clone();
                launch_trace(
                    "rust.java",
                    "已按版本要求切换 Java",
                    Some(json!({
                        "requiredMajor": major,
                        "javaPath": matched.path,
                        "javaVersion": matched.version,
                    })),
                );
            } else {
                launch_trace_error(
                    "rust.java",
                    "未找到匹配的大版本 Java，中止启动",
                    Some(json!({
                        "requiredMajor": major,
                        "currentJavaPath": resolved_java_path,
                        "versionName": version_name,
                    })),
                );
                let _ = app.emit(
                    "java-incompatible",
                    serde_json::json!({
                        "requiredMajor": major,
                        "versionName": version_name,
                        "currentJavaPath": resolved_java_path,
                    }),
                );
                return Err(format!(
                    "需要 Java {}，当前环境未找到匹配的安装",
                    major
                ));
            }
        }
    } else {
        println!(
            "[启动器] 版本 {} 的版本 json 中未找到 javaVersion 字段",
            version_name
        );
        let java_major = get_java_major_version(&resolved_java_path);
        println!(
            "[启动器] Java 路径 {} 的大版本号 = {}",
            resolved_java_path, java_major
        );
    }

    launch_trace(
        "rust.build_args",
        "开始拼装 JVM 启动参数",
        Some(json!({
            "resolvedJavaPath": resolved_java_path,
            "versionName": version_name,
        })),
    );

    // 先构建参数
    let mut args = build_jvm_arguments_inner(
        app.clone(),
        minecraft_path,
        &resolved_java_path,
        wrapper_path,
        max_memory,
        version_name,
        minecraft_version,
        player_name,
        auth_token,
        uuid,
        authlib_injector_path,
        yggdrasil_api,
        prefetched_data,
        loadType,
        loadName,
        window_width,
        window_height,
        custom_jvm_args,
    )
    .map_err(|e| {
        launch_trace_error(
            "rust.build_args",
            "拼装 JVM 参数失败",
            Some(json!({ "error": e.to_string() })),
        );
        e.to_string()
    })?;

    if let Some(extra) = extra_game_args {
        for tok in extra {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                args.push(trimmed.to_string());
            }
        }
    }

    launch_trace(
        "rust.build_args",
        "JVM 参数拼装完成",
        Some(json!({
            "argCount": args.len(),
        })),
    );

    let game_directory = compute_game_directory(minecraft_path, loadType, loadName);

    let priority = process_priority
        .as_deref()
        .unwrap_or("medium")
        .to_string();

    launch_trace(
        "rust.spawn",
        "准备启动 Java 进程",
        Some(json!({
            "javaPath": resolved_java_path,
            "gameDirectory": game_directory.to_string_lossy(),
            "minecraftPath": minecraft_path,
            "priority": priority,
            "displayName": version_name,
        })),
    );

    // 再启动游戏
    run_command(
        args.clone(),
        PathBuf::from(&resolved_java_path),
        PathBuf::from(minecraft_path),
        app,
        minecraft_version.to_string(),
        game_directory.to_string_lossy().to_string(),
        version_name.to_string(),
        priority,
    )
    .map_err(|e| {
        let msg = e.to_string();
        launch_trace_error(
            "rust.spawn",
            "Java 进程启动失败",
            Some(json!({ "error": msg })),
        );
        msg
    })?;

    launch_trace(
        "rust.spawn",
        "Java 进程已 spawn，启动参数已交予系统",
        Some(json!({
            "argCount": args.len(),
        })),
    );

    Ok(args.join(" "))
}
