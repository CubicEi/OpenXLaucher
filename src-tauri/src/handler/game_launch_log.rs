//! Per-session game launch log collection → ZIP under OpenX/logs/game-launches/.

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;
use zip::write::FileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::app_paths::{
    ensure_portable_dirs, portable_config_dir, portable_game_launch_logs_dir, portable_logs_dir,
};
use crate::handler::mod_parser::parse_mods_in_directory;

const SETTINGS_FILE: &str = "game_log_settings.json";
const DEFAULT_RETENTION_DAYS: u32 = 7;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GameLogSettings {
    /// 1 | 7 | 30 | 0 (0 = never prune)
    pub retention_days: u32,
}

impl Default for GameLogSettings {
    fn default() -> Self {
        Self {
            retention_days: DEFAULT_RETENTION_DAYS,
        }
    }
}

impl GameLogSettings {
    fn clamp(mut self) -> Self {
        self.retention_days = match self.retention_days {
            0 | 1 | 7 | 30 => self.retention_days,
            _ => DEFAULT_RETENTION_DAYS,
        };
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMeta {
    pub status: String,
    pub exit_code: Option<i32>,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub duration_ms: Option<u64>,
    pub pid: u32,
    pub display_name: String,
    pub fully_started: bool,
    pub termination_requested: bool,
    #[serde(default)]
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLaunchReportSummary {
    pub file_name: String,
    pub display_name: String,
    pub status: String,
    pub exit_code: Option<i32>,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub duration_ms: Option<u64>,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLaunchReportDetail {
    pub meta: SessionMeta,
    pub console_log: String,
    pub launch_parameters: String,
    pub crash_report: Option<String>,
    pub mods_json: Option<String>,
    pub resourcepacks_json: Option<String>,
    pub datapacks_json: Option<String>,
    pub shaderpacks_json: Option<String>,
}

struct ActiveSession {
    pid: u32,
    display_name: String,
    game_dir: String,
    launch_parameters: String,
    started_at: DateTime<Local>,
    started_at_system: SystemTime,
    lines: Vec<String>,
    zip_file_name: String,
}

struct SessionStore {
    sessions: HashMap<u32, ActiveSession>,
}

fn session_store() -> &'static Mutex<SessionStore> {
    static STORE: OnceLock<Mutex<SessionStore>> = OnceLock::new();
    STORE.get_or_init(|| {
        Mutex::new(SessionStore {
            sessions: HashMap::new(),
        })
    })
}

fn settings_path() -> PathBuf {
    portable_config_dir().join(SETTINGS_FILE)
}

fn load_settings() -> GameLogSettings {
    ensure_portable_dirs();
    let path = settings_path();
    if !path.exists() {
        return GameLogSettings::default();
    }
    match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text)
            .map(GameLogSettings::clamp)
            .unwrap_or_default(),
        Err(_) => GameLogSettings::default(),
    }
}

fn save_settings(settings: &GameLogSettings) -> Result<(), String> {
    ensure_portable_dirs();
    let path = settings_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())
}

fn sanitize_instance_name(name: &str) -> String {
    let trimmed = name.trim();
    let base = if trimmed.is_empty() { "instance" } else { trimmed };
    let mut out = String::with_capacity(base.len());
    for ch in base.chars() {
        match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => out.push('_'),
            c if c.is_control() => out.push('_'),
            c => out.push(c),
        }
    }
    let out = out.trim_matches('.').trim().to_string();
    if out.is_empty() {
        "instance".to_string()
    } else {
        out.chars().take(80).collect()
    }
}

fn format_start_stamp(dt: DateTime<Local>) -> String {
    dt.format("%Y%m%d_%H%M%S").to_string()
}

fn iso_local(dt: DateTime<Local>) -> String {
    dt.to_rfc3339()
}

fn zip_options() -> FileOptions {
    FileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644)
}

fn write_zip_string(zip: &mut ZipWriter<File>, name: &str, content: &str) -> Result<(), String> {
    zip.start_file(name, zip_options())
        .map_err(|e| format!("写入 {name} 失败: {e}"))?;
    zip.write_all(content.as_bytes())
        .map_err(|e| format!("写入 {name} 失败: {e}"))
}

fn list_pack_names(game_dir: &Path, subdir: &str) -> Vec<String> {
    let dir = game_dir.join(subdir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() || path.is_file() {
            names.push(name.to_string());
        }
    }
    names.sort();
    names
}

/// Only accept Minecraft crash-reports written during this session.
/// Never fall back to an older file (normal exit / force-kill / JVM crash often have none).
fn find_session_minecraft_crash_report(
    game_dir: &Path,
    started_at: SystemTime,
) -> Option<String> {
    let crash_dir = game_dir.join("crash-reports");
    let entries = fs::read_dir(&crash_dir).ok()?;
    let mut best: Option<(SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("txt") {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        // Allow slight clock skew / delayed flush after process start.
        let earliest = started_at
            .checked_sub(std::time::Duration::from_secs(2))
            .unwrap_or(started_at);
        if modified < earliest {
            continue;
        }
        match &best {
            None => best = Some((modified, path)),
            Some((t, _)) if modified >= *t => best = Some((modified, path)),
            _ => {}
        }
    }
    let path = best.map(|(_, p)| p)?;
    fs::read_to_string(path).ok()
}

/// JVM fatal error log redirected to OpenX/logs/hs_err_<pid>.log via -XX:ErrorFile.
fn find_session_jvm_hs_err(pid: u32) -> Option<String> {
    let path = portable_logs_dir().join(format!("hs_err_{pid}.log"));
    if !path.is_file() {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// Collect crash evidence for this session only.
/// - Normal / launcher-forced terminate → no report attached
/// - Game crash → crash-reports/*.txt created after session start
/// - JVM crash → hs_err_<pid>.log (no Minecraft crash_report)
fn collect_session_crash_report(
    game_dir: &Path,
    pid: u32,
    started_at: SystemTime,
    exit_code: i32,
    termination_requested: bool,
) -> Option<String> {
    if termination_requested || exit_code == 0 {
        return None;
    }

    // Minecraft sometimes finishes writing the crash file slightly after wait() returns.
    std::thread::sleep(std::time::Duration::from_millis(300));

    if let Some(report) = find_session_minecraft_crash_report(game_dir, started_at) {
        return Some(report);
    }
    find_session_jvm_hs_err(pid).map(|hs| {
        format!(
            "---- JVM Fatal Error Log (hs_err_{pid}.log) ----\n\
             // No Minecraft crash-reports/*.txt for this session.\n\
             // This usually means a native/JVM crash or hard kill, not a handled game crash.\n\n\
             {hs}"
        )
    })
}

fn resolve_status(exit_code: i32, termination_requested: bool) -> &'static str {
    if termination_requested {
        "terminated"
    } else if exit_code == 0 {
        "normal"
    } else {
        // Non-zero without a report still counts as crashed/abnormal
        // (external kill, watchdog, etc.) — ZIP simply omits crash-report.txt.
        "crashed"
    }
}

fn build_zip_for_session(
    session: &ActiveSession,
    meta: &SessionMeta,
    crash_report: Option<&str>,
    mods_json: &str,
    resourcepacks_json: &str,
    datapacks_json: &str,
    shaderpacks_json: &str,
) -> Result<PathBuf, String> {
    ensure_portable_dirs();
    let dir = portable_game_launch_logs_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let zip_path = dir.join(&session.zip_file_name);
    let tmp_path = dir.join(format!("{}.tmp", session.zip_file_name));
    if tmp_path.exists() {
        let _ = fs::remove_file(&tmp_path);
    }

    let file = File::create(&tmp_path).map_err(|e| format!("创建 ZIP 失败: {e}"))?;
    let mut zip = ZipWriter::new(file);

    let meta_json = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    write_zip_string(&mut zip, "meta.json", &meta_json)?;
    write_zip_string(&mut zip, "console.log", &session.lines.join("\n"))?;
    write_zip_string(&mut zip, "launch_parameters.txt", &session.launch_parameters)?;
    if let Some(crash) = crash_report {
        write_zip_string(&mut zip, "crash-report.txt", crash)?;
    }
    write_zip_string(&mut zip, "mods.json", mods_json)?;
    write_zip_string(&mut zip, "resourcepacks.json", resourcepacks_json)?;
    write_zip_string(&mut zip, "datapacks.json", datapacks_json)?;
    write_zip_string(&mut zip, "shaderpacks.json", shaderpacks_json)?;

    zip.finish().map_err(|e| format!("完成 ZIP 失败: {e}"))?;
    if zip_path.exists() {
        let _ = fs::remove_file(&zip_path);
    }
    fs::rename(&tmp_path, &zip_path).map_err(|e| format!("保存 ZIP 失败: {e}"))?;
    Ok(zip_path)
}

/// Start collecting logs for a newly spawned game process.
pub fn begin_session(
    pid: u32,
    display_name: &str,
    game_dir: &str,
    launch_parameters: &str,
) {
    let started_at = Local::now();
    let stamp = format_start_stamp(started_at);
    let safe_name = sanitize_instance_name(display_name);
    let zip_file_name = format!("{safe_name}_{stamp}.zip");
    let session = ActiveSession {
        pid,
        display_name: display_name.to_string(),
        game_dir: game_dir.to_string(),
        launch_parameters: launch_parameters.to_string(),
        started_at,
        started_at_system: SystemTime::now(),
        lines: Vec::new(),
        zip_file_name,
    };
    if let Ok(mut store) = session_store().lock() {
        store.sessions.insert(pid, session);
    }
}

/// Append one stdout/stderr line (full history, not capped).
pub fn append_line(pid: u32, line: &str) {
    if let Ok(mut store) = session_store().lock() {
        if let Some(session) = store.sessions.get_mut(&pid) {
            session.lines.push(line.to_string());
        }
    }
}

/// Finalize session: write ZIP, drop in-memory buffer. Safe to call once per pid.
pub fn finalize_session(
    pid: u32,
    exit_code: i32,
    termination_requested: bool,
    fully_started: bool,
) -> Result<String, String> {
    let session = {
        let mut store = session_store()
            .lock()
            .map_err(|e| format!("session store lock: {e}"))?;
        store
            .sessions
            .remove(&pid)
            .ok_or_else(|| format!("未找到 PID {pid} 的启动日志会话"))?
    };

    let ended_at = Local::now();
    let duration_ms = ended_at
        .signed_duration_since(session.started_at)
        .num_milliseconds()
        .max(0) as u64;

    let game_path = PathBuf::from(&session.game_dir);
    let crash_report = collect_session_crash_report(
        &game_path,
        session.pid,
        session.started_at_system,
        exit_code,
        termination_requested,
    );
    let status = resolve_status(exit_code, termination_requested).to_string();

    let mods = parse_mods_in_directory(
        game_path
            .join("mods")
            .to_string_lossy()
            .as_ref(),
    );
    let mods_json = serde_json::to_string_pretty(&mods).unwrap_or_else(|_| "[]".into());
    let resourcepacks_json = serde_json::to_string_pretty(&list_pack_names(
        &game_path,
        "resourcepacks",
    ))
    .unwrap_or_else(|_| "[]".into());
    let datapacks_json =
        serde_json::to_string_pretty(&list_pack_names(&game_path, "datapacks"))
            .unwrap_or_else(|_| "[]".into());
    let shaderpacks_json =
        serde_json::to_string_pretty(&list_pack_names(&game_path, "shaderpacks"))
            .unwrap_or_else(|_| "[]".into());

    let mut meta = SessionMeta {
        status,
        exit_code: Some(exit_code),
        started_at: iso_local(session.started_at),
        ended_at: Some(iso_local(ended_at)),
        duration_ms: Some(duration_ms),
        pid: session.pid,
        display_name: session.display_name.clone(),
        fully_started,
        termination_requested,
        file_name: session.zip_file_name.clone(),
    };

    let zip_path = build_zip_for_session(
        &session,
        &meta,
        crash_report.as_deref(),
        &mods_json,
        &resourcepacks_json,
        &datapacks_json,
        &shaderpacks_json,
    )?;
    // Ensure file_name matches final path.
    meta.file_name = session.zip_file_name.clone();
    let _ = meta;

    // Refresh retention after each finalize.
    let _ = prune_game_launch_logs_inner(&load_settings());

    Ok(zip_path.to_string_lossy().to_string())
}

fn read_zip_entry_string(archive: &mut ZipArchive<File>, name: &str) -> Option<String> {
    let mut file = archive.by_name(name).ok()?;
    let mut buf = String::new();
    file.read_to_string(&mut buf).ok()?;
    Some(buf)
}

fn meta_from_zip(path: &Path) -> Option<SessionMeta> {
    let file = File::open(path).ok()?;
    let mut archive = ZipArchive::new(file).ok()?;
    let text = read_zip_entry_string(&mut archive, "meta.json")?;
    let mut meta: SessionMeta = serde_json::from_str(&text).ok()?;
    if meta.file_name.is_empty() {
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            meta.file_name = name.to_string();
        }
    }
    Some(meta)
}

fn detail_from_zip(path: &Path) -> Result<GameLaunchReportDetail, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    let meta_text = read_zip_entry_string(&mut archive, "meta.json")
        .ok_or_else(|| "ZIP 缺少 meta.json".to_string())?;
    let mut meta: SessionMeta =
        serde_json::from_str(&meta_text).map_err(|e| format!("解析 meta.json 失败: {e}"))?;
    if meta.file_name.is_empty() {
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            meta.file_name = name.to_string();
        }
    }
    Ok(GameLaunchReportDetail {
        meta,
        console_log: read_zip_entry_string(&mut archive, "console.log").unwrap_or_default(),
        launch_parameters: read_zip_entry_string(&mut archive, "launch_parameters.txt")
            .unwrap_or_default(),
        crash_report: read_zip_entry_string(&mut archive, "crash-report.txt"),
        mods_json: read_zip_entry_string(&mut archive, "mods.json"),
        resourcepacks_json: read_zip_entry_string(&mut archive, "resourcepacks.json"),
        datapacks_json: read_zip_entry_string(&mut archive, "datapacks.json"),
        shaderpacks_json: read_zip_entry_string(&mut archive, "shaderpacks.json"),
    })
}

fn zip_path_for_file_name(file_name: &str) -> Result<PathBuf, String> {
    let name = Path::new(file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无效的报告文件名".to_string())?;
    if !name.ends_with(".zip") || name.contains("..") {
        return Err("无效的报告文件名".to_string());
    }
    Ok(portable_game_launch_logs_dir().join(name))
}

fn prune_game_launch_logs_inner(settings: &GameLogSettings) -> Result<u32, String> {
    if settings.retention_days == 0 {
        return Ok(0);
    }
    ensure_portable_dirs();
    let dir = portable_game_launch_logs_dir();
    if !dir.exists() {
        return Ok(0);
    }
    let retention = chrono::Duration::days(settings.retention_days as i64);
    let cutoff = Utc::now() - retention;
    let mut removed = 0u32;
    let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("zip") {
            continue;
        }
        let modified = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| {
                let dt: DateTime<Utc> = t.into();
                Some(dt)
            });
        // Prefer started_at from meta when available.
        let started = meta_from_zip(&path)
            .and_then(|m| DateTime::parse_from_rfc3339(&m.started_at).ok())
            .map(|dt| dt.with_timezone(&Utc))
            .or(modified);
        let Some(started) = started else {
            continue;
        };
        if started < cutoff {
            if fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

/// Prune old ZIPs according to current settings (startup / after set).
pub fn prune_game_launch_logs() {
    let settings = load_settings();
    if let Err(e) = prune_game_launch_logs_inner(&settings) {
        warn!("prune game launch logs failed: {e}");
    }
}

#[tauri::command]
pub fn get_game_log_settings() -> Result<GameLogSettings, String> {
    Ok(load_settings())
}

#[tauri::command]
pub fn set_game_log_settings(settings: GameLogSettings) -> Result<GameLogSettings, String> {
    let clamped = settings.clamp();
    save_settings(&clamped)?;
    prune_game_launch_logs_inner(&clamped)?;
    Ok(clamped)
}

#[tauri::command]
pub fn list_game_launch_reports() -> Result<Vec<GameLaunchReportSummary>, String> {
    ensure_portable_dirs();
    let dir = portable_game_launch_logs_dir();
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("zip") {
            continue;
        }
        let Some(meta) = meta_from_zip(&path) else {
            continue;
        };
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(meta.file_name.as_str())
            .to_string();
        items.push(GameLaunchReportSummary {
            file_name,
            display_name: meta.display_name,
            status: meta.status,
            exit_code: meta.exit_code,
            started_at: meta.started_at,
            ended_at: meta.ended_at,
            duration_ms: meta.duration_ms,
            pid: meta.pid,
        });
    }
    items.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    Ok(items)
}

#[tauri::command]
pub fn get_game_launch_report(file_name: String) -> Result<GameLaunchReportDetail, String> {
    let path = zip_path_for_file_name(&file_name)?;
    if !path.exists() {
        return Err("报告不存在".to_string());
    }
    detail_from_zip(&path)
}

#[tauri::command]
pub fn export_game_launch_report(file_name: String, dest_path: String) -> Result<String, String> {
    let src = zip_path_for_file_name(&file_name)?;
    if !src.exists() {
        return Err("报告不存在或尚未写入完成".to_string());
    }
    let dest = PathBuf::from(&dest_path);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(&src, &dest).map_err(|e| format!("导出失败: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

/// Move one launch-report ZIP into the system recycle bin.
#[tauri::command]
pub fn delete_game_launch_report(file_name: String) -> Result<(), String> {
    let path = zip_path_for_file_name(&file_name)?;
    if !path.exists() {
        return Err("报告不存在".to_string());
    }
    crate::version_management::move_path_to_trash(&path)
}

#[tauri::command]
pub fn clear_game_launch_logs() -> Result<u32, String> {
    ensure_portable_dirs();
    let dir = portable_game_launch_logs_dir();
    if !dir.exists() {
        return Ok(0);
    }
    let mut removed = 0u32;
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("zip") {
            if fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

/// Resolve the newest ZIP file name for a pid (used by crash-dialog race handling).
#[tauri::command]
pub fn find_latest_game_launch_report_for_pid(pid: u32) -> Result<Option<String>, String> {
    let reports = list_game_launch_reports()?;
    Ok(reports
        .into_iter()
        .find(|r| r.pid == pid)
        .map(|r| r.file_name))
}

#[tauri::command]
pub fn get_latest_game_launch_report() -> Result<Option<GameLaunchReportDetail>, String> {
    let reports = list_game_launch_reports()?;
    let Some(first) = reports.into_iter().next() else {
        return Ok(None);
    };
    Ok(Some(get_game_launch_report(first.file_name)?))
}
