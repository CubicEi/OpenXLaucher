use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Java安装信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JavaInstallationInfo {
    pub path: String,
    pub version: String,
    pub major_version: i32,
    pub vendor: String,
    pub architecture: String,
    #[serde(default)]
    pub java_type: String,
}

/// 获取平台配置目录（与 auth::config_dir 一致）
fn config_dir() -> String {
    #[cfg(target_os = "macos")]
    let dir = {
        crate::app_paths::migrate_portable_layout();
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        format!("{}/Library/Application Support/OpenXLauncher/config", home)
    };

    #[cfg(target_os = "linux")]
    let dir = {
        crate::app_paths::migrate_portable_layout();
        crate::app_paths::linux_config_dir()
            .to_string_lossy()
            .to_string()
    };

    #[cfg(target_os = "windows")]
    let dir = {
        crate::app_paths::ensure_portable_dirs();
        crate::app_paths::portable_config_dir()
            .to_string_lossy()
            .into_owned()
    };

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows"), not(target_os = "linux")))]
    let dir = "./OpenX/config".to_string();

    let _ = fs::create_dir_all(&dir);
    dir
}

fn launcher_config_path() -> PathBuf {
    PathBuf::from(config_dir()).join("launcher.json")
}

/// 获取平台默认游戏目录（Windows：exe 旁 `.minecraft`；macOS：Application Support/minecraft）
fn default_minecraft_path() -> String {
    #[cfg(target_os = "windows")]
    {
        return crate::app_paths::portable_game_minecraft_dir()
            .to_string_lossy()
            .into_owned();
    }
    #[cfg(target_os = "macos")]
    {
        return crate::app_paths::macos_standard_minecraft_dir()
            .to_string_lossy()
            .into_owned();
    }
    #[cfg(target_os = "linux")]
    {
        crate::app_paths::linux_minecraft_dir()
            .to_string_lossy()
            .to_string()
    }
}

#[cfg(target_os = "macos")]
fn apply_macos_minecraft_path_policy(cfg: &mut LauncherPathsConfig) -> bool {
    let before_selected = cfg.selected_minecraft_path.clone();
    let before_paths = cfg.minecraft_paths.clone();
    let before_default = cfg.default_minecraft_path.clone();

    let standard = default_minecraft_path();
    cfg.default_minecraft_path = standard.clone();

    cfg.minecraft_paths
        .retain(|p| !crate::app_paths::is_macos_legacy_game_minecraft_path(Path::new(p)));

    let selected = cfg.selected_minecraft_path.trim();
    if selected.is_empty()
        || crate::app_paths::is_macos_legacy_game_minecraft_path(Path::new(selected))
    {
        cfg.selected_minecraft_path = standard.clone();
    }

    if !cfg.minecraft_paths.contains(&standard) {
        cfg.minecraft_paths.insert(0, standard.clone());
    }

    before_selected != cfg.selected_minecraft_path
        || before_paths != cfg.minecraft_paths
        || before_default != cfg.default_minecraft_path
}

#[cfg(not(target_os = "macos"))]
fn apply_macos_minecraft_path_policy(_cfg: &mut LauncherPathsConfig) -> bool {
    false
}

fn persist_launcher_paths_if_macos_migrated(cfg: &LauncherPathsConfig, migrated: bool) {
    if migrated {
        let _ = save_launcher_paths_config(cfg.clone());
    }
}

/// HMCL 配置文件结构（部分字段）
#[derive(Deserialize)]
#[allow(non_snake_case)]
struct HMCLConfig {
    #[serde(default)]
    #[allow(dead_code)]
    commonDirType: Option<String>,
    #[serde(default)]
    commonDirectory: Option<String>,
    #[serde(default)]
    configurations: Option<serde_json::Value>,
}

/// 从 HMCL 配置文件中提取游戏目录
fn detect_hmcl_minecraft_paths() -> Vec<String> {
    let mut paths = Vec::new();

    // 收集可能的 HMCL 配置文件位置
    let mut config_files = Vec::new();

    // 便携模式：当前目录下的 .hmcl/hmcl.json
    config_files.push(PathBuf::from(".hmcl").join("hmcl.json"));

    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            config_files.push(PathBuf::from(appdata).join(".hmcl").join("hmcl.json"));
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(home) = std::env::var("HOME") {
            config_files.push(PathBuf::from(home.clone()).join(".config").join("hmcl").join("hmcl.json"));
            config_files.push(PathBuf::from(home).join(".hmcl.json"));
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            config_files.push(PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("hmcl")
                .join("hmcl.json"));
        }
    }

    for config_file in config_files {
        if !config_file.exists() {
            continue;
        }

        if let Ok(content) = fs::read_to_string(&config_file) {
            if let Ok(hmcl_config) = serde_json::from_str::<HMCLConfig>(&content) {
                // 优先读取 commonDirectory（自定义通用目录）
                if let Some(common_dir) = hmcl_config.commonDirectory {
                    if !common_dir.is_empty() {
                        paths.push(common_dir);
                    }
                }

                // 从 configurations 中读取各个实例的游戏目录
                if let Some(configs) = hmcl_config.configurations {
                    if let Some(configs_obj) = configs.as_object() {
                        for (_instance_id, instance_config) in configs_obj {
                            if let Some(game_dir) = instance_config.get("gameDir").and_then(|v| v.as_str()) {
                                if !game_dir.is_empty() {
                                    paths.push(game_dir.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 去重
    paths.sort();
    paths.dedup();
    paths
}

/// 从 PCL2 配置文件中提取游戏目录
/// PCL2 便携模式配置位于 <启动器目录>/PCL/launcher_settings.ini，
/// 其中 CustomGameFolders= 保存了用户添加的游戏文件夹列表（分号分隔，GBK 编码）
fn detect_pcl2_minecraft_paths() -> Vec<String> {
    let mut paths = Vec::new();

    // 收集可能的 PCL2 启动器目录
    let mut pcl2_roots = Vec::new();

    // 便携模式：当前目录 / 可执行文件同目录
    pcl2_roots.push(PathBuf::from("."));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            pcl2_roots.push(dir.to_path_buf());
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            pcl2_roots.push(PathBuf::from(appdata).join("PCL"));
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(home) = std::env::var("HOME") {
            pcl2_roots.push(PathBuf::from(home).join(".local").join("share").join("PCL"));
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            pcl2_roots.push(PathBuf::from(home).join("Library").join("Application Support").join("PCL"));
        }
    }

    for root in pcl2_roots {
        // 便携模式：<root>/PCL/launcher_settings.ini
        let config_file = root.join("PCL").join("launcher_settings.ini");
        if config_file.exists() {
            if let Some(folders) = parse_pcl2_custom_game_folders(&config_file) {
                paths.extend(folders);
            }
            // 便携模式下默认游戏目录为 <root>/.minecraft
            let default_game_dir = root.join(".minecraft");
            if default_game_dir.is_dir() {
                paths.push(default_game_dir.to_string_lossy().into_owned());
            }
        } else {
            // 非便携模式：<root>/launcher_settings.ini
            let alt = root.join("launcher_settings.ini");
            if alt.exists() {
                if let Some(folders) = parse_pcl2_custom_game_folders(&alt) {
                    paths.extend(folders);
                }
            }
        }
    }

    paths.sort();
    paths.dedup();
    paths
}

/// 解析 PCL2 launcher_settings.ini 中的自定义游戏文件夹列表
/// 配置为 GBK 编码，先尝试 UTF-8，失败时用 GBK 解码
fn parse_pcl2_custom_game_folders(config_file: &Path) -> Option<Vec<String>> {
    let bytes = fs::read(config_file).ok()?;
    let content = String::from_utf8(bytes.clone()).unwrap_or_else(|_| {
        let (decoded, _, _) = encoding_rs::GBK.decode(&bytes);
        decoded.into_owned()
    });

    let mut folders = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('[') || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        let Some(eq) = line.find('=') else { continue };
        let key = line[..eq].trim();
        if !key.eq_ignore_ascii_case("CustomGameFolders") {
            continue;
        }
        let value = line[eq + 1..].trim();
        for folder in value.split(';') {
            let folder = folder.trim();
            if !folder.is_empty() {
                folders.push(folder.to_string());
            }
        }
        break;
    }
    Some(folders)
}

/// 智能判断目录是否为有效的 Minecraft 游戏目录
/// 通过检查关键文件和目录结构来区分 .minecraft 和 .hmcl
fn is_valid_minecraft_directory(path: &Path) -> bool {
    if !path.exists() || !path.is_dir() {
        return false;
    }

    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(_) => return false,
    };

    // 检查是否包含 HMCL 特有的文件（如果是，则不是 minecraft 目录）
    let hmcl_indicators = [".hmcl", "hmcl.json", "hmclversion.cfg"];
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str() {
            if hmcl_indicators.iter().any(|&indicator| name == indicator) {
                return false;
            }
        }
    }

    // 重新读取目录以检查 Minecraft 标准目录结构
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(_) => return false,
    };

    // 检查 Minecraft 标准目录结构
    let mc_indicators = ["versions", "libraries", "assets", "saves", "resourcepacks"];
    
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str() {
            if mc_indicators.iter().any(|&indicator| name == indicator) {
                return true;
            }
        }
    }

    false
}

/// 前端「由启动器自动选择」选项对应的占位路径（非真实可执行文件）
pub const JAVA_AUTO_SELECT_PATH: &str = "@openxlauncher/auto-java";

pub fn is_auto_java_selection(path: &str) -> bool {
    path.is_empty() || path == JAVA_AUTO_SELECT_PATH
}

/// 存储在 launcher.json 中的路径配置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LauncherPathsConfig {
    /// Java 可执行文件路径列表
    pub java_paths: Vec<String>,
    /// 当前选中的 Java 路径
    pub selected_java_path: String,
    /// Java安装信息映射 (major_version -> JavaInstallationInfo)
    #[serde(default)]
    pub java_installations: HashMap<String, JavaInstallationInfo>,
    /// 游戏目录路径列表
    pub minecraft_paths: Vec<String>,
    /// 当前选中的游戏目录
    pub selected_minecraft_path: String,
    /// 平台默认 .minecraft 路径（只读，仅供展示）
    pub default_minecraft_path: String,
}

impl Default for LauncherPathsConfig {
    fn default() -> Self {
        let def_mc = default_minecraft_path();
        Self {
            java_paths: Vec::new(),
            selected_java_path: JAVA_AUTO_SELECT_PATH.to_string(),
            java_installations: HashMap::new(),
            minecraft_paths: vec![def_mc.clone()],
            selected_minecraft_path: def_mc.clone(),
            default_minecraft_path: def_mc,
        }
    }
}

/// 读取 launcher.json，不存在时返回默认值
#[tauri::command]
pub fn get_launcher_paths_config() -> LauncherPathsConfig {
    let path = launcher_config_path();
    let def = LauncherPathsConfig::default();
    if path.exists() {
        match fs::read_to_string(&path) {
            Ok(text) => {
                let mut cfg: LauncherPathsConfig =
                    serde_json::from_str(&text).unwrap_or_else(|_| def.clone());
                // 始终填充最新的平台默认路径
                cfg.default_minecraft_path = default_minecraft_path();
                // 若 minecraft_paths 为空，加入默认路径
                if cfg.minecraft_paths.is_empty() {
                    cfg.minecraft_paths.push(cfg.default_minecraft_path.clone());
                }
                if cfg.selected_minecraft_path.is_empty() {
                    cfg.selected_minecraft_path = cfg.minecraft_paths[0].clone();
                }
                // 去重 java_paths，保持顺序
                {
                    let mut seen = std::collections::HashSet::new();
                    let mut dedup = Vec::new();
                    for p in cfg.java_paths.drain(..) {
                        if seen.insert(p.clone()) {
                            dedup.push(p);
                        }
                    }
                    cfg.java_paths = dedup;
                }
                // 去重 minecraft_paths，保持顺序
                {
                    let mut seen = std::collections::HashSet::new();
                    let mut dedup = Vec::new();
                    for p in cfg.minecraft_paths.drain(..) {
                        if seen.insert(p.clone()) {
                            dedup.push(p);
                        }
                    }
                    cfg.minecraft_paths = dedup;
                }
                
                // 从 HMCL / PCL2 配置文件检测游戏目录并添加到列表
                let hmcl_paths = detect_hmcl_minecraft_paths();
                for hmcl_path in hmcl_paths {
                    // 只添加通过验证的 Minecraft 目录，避免误判 .hmcl 目录
                    if is_valid_minecraft_directory(Path::new(&hmcl_path)) && !cfg.minecraft_paths.contains(&hmcl_path) {
                        cfg.minecraft_paths.push(hmcl_path);
                    }
                }
                let pcl2_paths = detect_pcl2_minecraft_paths();
                for pcl2_path in pcl2_paths {
                    if is_valid_minecraft_directory(Path::new(&pcl2_path)) && !cfg.minecraft_paths.contains(&pcl2_path) {
                        cfg.minecraft_paths.push(pcl2_path);
                    }
                }

                if cfg.selected_java_path.is_empty() {
                    cfg.selected_java_path = JAVA_AUTO_SELECT_PATH.to_string();
                }

                let migrated = apply_macos_minecraft_path_policy(&mut cfg);
                persist_launcher_paths_if_macos_migrated(&cfg, migrated);

                cfg
            }
            Err(_) => def,
        }
    } else {
        // 即使配置文件不存在，也尝试从 HMCL / PCL2 检测路径
        let mut cfg = def.clone();
        let hmcl_paths = detect_hmcl_minecraft_paths();
        for hmcl_path in hmcl_paths {
            if is_valid_minecraft_directory(Path::new(&hmcl_path)) && !cfg.minecraft_paths.contains(&hmcl_path) {
                cfg.minecraft_paths.push(hmcl_path);
            }
        }
        let pcl2_paths = detect_pcl2_minecraft_paths();
        for pcl2_path in pcl2_paths {
            if is_valid_minecraft_directory(Path::new(&pcl2_path)) && !cfg.minecraft_paths.contains(&pcl2_path) {
                cfg.minecraft_paths.push(pcl2_path);
            }
        }
        let migrated = apply_macos_minecraft_path_policy(&mut cfg);
        persist_launcher_paths_if_macos_migrated(&cfg, migrated);
        cfg
    }
}

/// 获取 Java 下载目录（应用数据目录下的 java 子目录）
#[tauri::command]
pub fn get_java_download_dir() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    let dir = {
        crate::app_paths::migrate_portable_layout();
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        format!("{}/Library/Application Support/OpenXLauncher/java", home)
    };

    #[cfg(target_os = "windows")]
    let dir = crate::app_paths::portable_java_dir()
        .to_string_lossy()
        .into_owned();

    #[cfg(target_os = "linux")]
    let dir = crate::app_paths::linux_java_dir()
        .to_string_lossy()
        .to_string();

    let _ = fs::create_dir_all(&dir);
    Ok(dir)
}

/// 将 launcher.json 持久化
#[tauri::command]
pub fn save_launcher_paths_config(config: LauncherPathsConfig) -> Result<(), String> {
    let path = launcher_config_path();
    // 写前去重
    let mut cfg = config;
    {
        let mut seen = std::collections::HashSet::new();
        let mut dedup = Vec::new();
        for p in cfg.java_paths.drain(..) {
            if seen.insert(p.clone()) {
                dedup.push(p);
            }
        }
        cfg.java_paths = dedup;
    }
    {
        let mut seen = std::collections::HashSet::new();
        let mut dedup = Vec::new();
        for p in cfg.minecraft_paths.drain(..) {
            if seen.insert(p.clone()) {
                dedup.push(p);
            }
        }
        cfg.minecraft_paths = dedup;
    }
    
    // 保存时也重新检测 HMCL 路径，确保不会丢失 HMCL 检测到的路径
    let hmcl_paths = detect_hmcl_minecraft_paths();
    for hmcl_path in hmcl_paths {
        if is_valid_minecraft_directory(Path::new(&hmcl_path)) && !cfg.minecraft_paths.contains(&hmcl_path) {
            cfg.minecraft_paths.push(hmcl_path);
        }
    }

    let mut root: serde_json::Value = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_else(|| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };
    if !root.is_object() {
        root = serde_json::json!({});
    }
    let paths_value = serde_json::to_value(&cfg).map_err(|e| e.to_string())?;
    if let serde_json::Value::Object(fields) = paths_value {
        let root_map = root
            .as_object_mut()
            .expect("launcher.json root must be object");
        for (key, value) in fields {
            root_map.insert(key, value);
        }
    }
    let text = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(&path, text).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct PortableFirstLaunchResult {
    pub executed: bool,
    pub recommended_memory_mb: u64,
    pub selected_java_path: String,
    pub selected_minecraft_path: String,
    /// 需要用户选择游戏目录后再次调用（此时尚未写入 launcher.json）
    pub needs_choice: bool,
    /// "standard_or_portable"（Windows 首次）、"standard_or_custom"（其他平台首次）、
    /// "missing_dir"（已配置的游戏目录不存在）
    pub choice_kind: String,
    pub standard_minecraft_path: String,
    pub portable_minecraft_path: String,
    /// `choice_kind == "missing_dir"` 时：已不存在的游戏目录
    pub missing_minecraft_path: String,
}

/// `versions/<name>/` 下至少有一个同名 `.jar` + `.json` 的实例。
fn has_valid_version_instance(mc_dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(mc_dir.join("versions")) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let dir = entry.path();
        let Some(name) = dir.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        dir.join(format!("{name}.jar")).is_file() && dir.join(format!("{name}.json")).is_file()
    })
}

enum FirstLaunchGameDirs {
    Resolved {
        paths: Vec<PathBuf>,
        selected: PathBuf,
    },
    NeedsChoice,
}

fn create_game_dir(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("创建游戏目录 {} 失败: {}", path.display(), e))
}

#[cfg(target_os = "windows")]
fn plan_first_launch_game_dirs(
    choice: Option<&str>,
    _custom_path: Option<&str>,
) -> Result<FirstLaunchGameDirs, String> {
    let portable = crate::app_paths::portable_game_minecraft_dir();
    let standard = crate::app_paths::windows_standard_minecraft_dir()
        .filter(|dir| has_valid_version_instance(dir));

    if portable.is_dir() {
        let mut paths = vec![portable.clone()];
        paths.extend(standard);
        return Ok(FirstLaunchGameDirs::Resolved { paths, selected: portable });
    }

    let Some(standard) = standard else {
        create_game_dir(&portable)?;
        return Ok(FirstLaunchGameDirs::Resolved {
            paths: vec![portable.clone()],
            selected: portable,
        });
    };

    match choice {
        Some("standard") => Ok(FirstLaunchGameDirs::Resolved {
            paths: vec![standard.clone()],
            selected: standard,
        }),
        Some("portable") => {
            create_game_dir(&portable)?;
            Ok(FirstLaunchGameDirs::Resolved {
                paths: vec![portable.clone(), standard],
                selected: portable,
            })
        }
        _ => Ok(FirstLaunchGameDirs::NeedsChoice),
    }
}

#[cfg(not(target_os = "windows"))]
fn plan_first_launch_game_dirs(
    choice: Option<&str>,
    custom_path: Option<&str>,
) -> Result<FirstLaunchGameDirs, String> {
    let standard = PathBuf::from(default_minecraft_path());
    if has_valid_version_instance(&standard) {
        return Ok(FirstLaunchGameDirs::Resolved {
            paths: vec![standard.clone()],
            selected: standard,
        });
    }

    match choice {
        Some("standard") => {
            create_game_dir(&standard)?;
            Ok(FirstLaunchGameDirs::Resolved {
                paths: vec![standard.clone()],
                selected: standard,
            })
        }
        Some("custom") => {
            let custom = custom_path
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| "请选择自定义游戏目录".to_string())?;
            create_game_dir(&custom)?;
            Ok(FirstLaunchGameDirs::Resolved {
                paths: vec![custom.clone()],
                selected: custom,
            })
        }
        _ => Ok(FirstLaunchGameDirs::NeedsChoice),
    }
}

/// 首次启动：按平台规则确定游戏目录、自动搜索 Java，写入 `launcher.json`。
///
/// 需要用户选择目录时返回 `needs_choice`，前端带上 `choice`（及 `custom_path`）再次调用。
#[tauri::command]
pub async fn run_portable_first_launch_setup(
    choice: Option<String>,
    custom_path: Option<String>,
) -> Result<PortableFirstLaunchResult, String> {
    crate::app_paths::ensure_portable_dirs();
    let memory = super::system::get_system_memory();

    #[cfg(target_os = "windows")]
    let (choice_kind, standard_minecraft_path) = (
        "standard_or_portable",
        crate::app_paths::windows_standard_minecraft_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
    );
    #[cfg(not(target_os = "windows"))]
    let (choice_kind, standard_minecraft_path) = ("standard_or_custom", default_minecraft_path());
    let portable_minecraft_path = crate::app_paths::portable_game_minecraft_dir()
        .to_string_lossy()
        .into_owned();

    let config_path = launcher_config_path();
    if config_path.exists() {
        let mut cfg = get_launcher_paths_config();
        let check =
            check_selected_game_dir(&mut cfg, choice.as_deref(), custom_path.as_deref())?;
        let missing_minecraft_path = match check {
            StartupGameDirCheck::Present => String::new(),
            StartupGameDirCheck::NeedsChoice { missing } => missing.to_string_lossy().into_owned(),
        };
        let needs_choice = !missing_minecraft_path.is_empty();
        return Ok(PortableFirstLaunchResult {
            executed: false,
            recommended_memory_mb: memory.recommended_mb,
            selected_java_path: cfg.selected_java_path,
            selected_minecraft_path: if needs_choice {
                String::new()
            } else {
                cfg.selected_minecraft_path
            },
            needs_choice,
            choice_kind: if needs_choice { "missing_dir" } else { choice_kind }.to_string(),
            standard_minecraft_path,
            portable_minecraft_path,
            missing_minecraft_path,
        });
    }

    let (paths, selected) =
        match plan_first_launch_game_dirs(choice.as_deref(), custom_path.as_deref())? {
            FirstLaunchGameDirs::Resolved { paths, selected } => (paths, selected),
            FirstLaunchGameDirs::NeedsChoice => {
                return Ok(PortableFirstLaunchResult {
                    executed: false,
                    recommended_memory_mb: memory.recommended_mb,
                    selected_java_path: String::new(),
                    selected_minecraft_path: String::new(),
                    needs_choice: true,
                    choice_kind: choice_kind.to_string(),
                    standard_minecraft_path,
                    portable_minecraft_path,
                    missing_minecraft_path: String::new(),
                });
            }
        };

    let mut cfg = LauncherPathsConfig::default();
    cfg.minecraft_paths = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    cfg.selected_minecraft_path = selected.to_string_lossy().into_owned();
    cfg.default_minecraft_path = default_minecraft_path();

    let installations = super::java_scanner::search_java_installations().await?;
    if let Some(best) = installations.first() {
        let java_path = best.path.clone();
        if !cfg.java_paths.contains(&java_path) {
            cfg.java_paths.push(java_path.clone());
        }
        cfg.selected_java_path = java_path;
        cfg.java_installations.insert(
            best.major_version.to_string(),
            JavaInstallationInfo {
                path: best.path.clone(),
                version: best.version.clone(),
                major_version: best.major_version,
                vendor: best.vendor.clone(),
                architecture: best.architecture.clone(),
                java_type: best.java_type.clone(),
            },
        );
    }

    save_launcher_paths_config(cfg.clone())?;
    record_known_instances(&selected);

    Ok(PortableFirstLaunchResult {
        executed: true,
        recommended_memory_mb: memory.recommended_mb,
        selected_java_path: cfg.selected_java_path,
        selected_minecraft_path: cfg.selected_minecraft_path,
        needs_choice: false,
        choice_kind: choice_kind.to_string(),
        standard_minecraft_path,
        portable_minecraft_path,
        missing_minecraft_path: String::new(),
    })
}

/// launcher.json 根键：上次启动时当前游戏目录中的实例名（用于识别被移动的 .minecraft）。
const KNOWN_INSTANCES_KEY: &str = "game_dir_known_instances";

/// `versions/<name>/<name>.json` 存在的实例目录名。
fn list_instance_names(mc_dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(mc_dir.join("versions")) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let dir = entry.path();
            let name = dir.file_name()?.to_str()?.to_string();
            dir.join(format!("{name}.json")).is_file().then_some(name)
        })
        .collect()
}

fn read_known_instances() -> Vec<String> {
    read_launcher_json_root()
        .get(KNOWN_INSTANCES_KEY)
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn record_known_instances(mc_dir: &Path) {
    let names = list_instance_names(mc_dir);
    let mut root = read_launcher_json_root();
    if let Some(map) = root.as_object_mut() {
        if map.get(KNOWN_INSTANCES_KEY) == Some(&serde_json::json!(names)) {
            return;
        }
        map.insert(KNOWN_INSTANCES_KEY.to_string(), serde_json::json!(names));
        if let Err(e) = write_launcher_json_root(root) {
            log::warn!("记录游戏目录实例列表失败: {}", e);
        }
    }
}

enum StartupGameDirCheck {
    Present,
    NeedsChoice { missing: PathBuf },
}

/// 用 `new_dir` 替换已失效的 `old_dir`（游戏目录列表中的同一位置）并设为当前目录。
fn switch_selected_game_dir(
    cfg: &mut LauncherPathsConfig,
    old_dir: &Path,
    new_dir: &Path,
) -> Result<(), String> {
    let old = old_dir.to_string_lossy().into_owned();
    let new = new_dir.to_string_lossy().into_owned();
    if cfg.minecraft_paths.contains(&new) {
        cfg.minecraft_paths.retain(|p| p != &old);
    } else if let Some(slot) = cfg.minecraft_paths.iter_mut().find(|p| **p == old) {
        *slot = new.clone();
    } else {
        cfg.minecraft_paths.insert(0, new.clone());
    }
    cfg.selected_minecraft_path = new;
    save_launcher_paths_config(cfg.clone())?;
    record_known_instances(new_dir);
    Ok(())
}

/// 每次启动：当前选中的游戏目录不存在时，尝试启动器目录下的 `.minecraft`
/// （与上次记录的实例有重合才自动采用），否则询问用户是删除还是移动。
fn check_selected_game_dir(
    cfg: &mut LauncherPathsConfig,
    choice: Option<&str>,
    custom_path: Option<&str>,
) -> Result<StartupGameDirCheck, String> {
    let selected_str = cfg.selected_minecraft_path.trim().to_string();
    if selected_str.is_empty() {
        return Ok(StartupGameDirCheck::Present);
    }
    let selected = PathBuf::from(&selected_str);
    if selected.is_dir() {
        record_known_instances(&selected);
        return Ok(StartupGameDirCheck::Present);
    }

    let portable = crate::app_paths::portable_game_minecraft_dir();
    if portable.is_dir() && portable != selected {
        let known = read_known_instances();
        let overlaps = list_instance_names(&portable)
            .iter()
            .any(|name| known.contains(name));
        if overlaps {
            switch_selected_game_dir(cfg, &selected, &portable)?;
            return Ok(StartupGameDirCheck::Present);
        }
    }

    match choice {
        Some("recreate") => {
            create_game_dir(&selected)?;
            record_known_instances(&selected);
            Ok(StartupGameDirCheck::Present)
        }
        Some("relocate") => {
            let moved = custom_path
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| "请选择移动后的 .minecraft 文件夹".to_string())?;
            if !moved.is_dir() {
                return Err(format!("文件夹不存在: {}", moved.display()));
            }
            switch_selected_game_dir(cfg, &selected, &moved)?;
            Ok(StartupGameDirCheck::Present)
        }
        _ => Ok(StartupGameDirCheck::NeedsChoice { missing: selected }),
    }
}

#[cfg(test)]
mod first_launch_tests {
    use super::has_valid_version_instance;

    #[test]
    fn valid_instance_requires_matching_jar_and_json() {
        let root = std::env::temp_dir().join(format!("openx-first-launch-{}", std::process::id()));
        let version_dir = root.join("versions").join("1.20.1");
        std::fs::create_dir_all(&version_dir).unwrap();
        assert!(!has_valid_version_instance(&root));

        std::fs::write(version_dir.join("1.20.1.json"), "{}").unwrap();
        assert!(!has_valid_version_instance(&root));

        std::fs::write(version_dir.join("1.20.1.jar"), "").unwrap();
        assert!(has_valid_version_instance(&root));

        let _ = std::fs::remove_dir_all(&root);
    }
}

fn read_launcher_json_root() -> serde_json::Value {
    let path = launcher_config_path();
    if !path.exists() {
        return serde_json::json!({});
    }
    fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}))
}

fn write_launcher_json_root(mut root: serde_json::Value) -> Result<(), String> {
    let path = launcher_config_path();
    if !root.is_object() {
        root = serde_json::json!({});
    }
    let text = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(&path, text).map_err(|e| e.to_string())
}

/// `launcher.json` → `general.use_system_proxy`：是否把 Windows/macOS 系统代理同步到本进程（默认 **false**）。
pub fn network_proxy_preference_enabled() -> bool {
    let root = read_launcher_json_root();
    root.get("general")
        .and_then(|g| g.get("use_system_proxy"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

#[tauri::command]
pub fn get_network_proxy_preference() -> bool {
    network_proxy_preference_enabled()
}

#[tauri::command]
pub fn set_network_proxy_preference(enabled: bool) -> Result<(), String> {
    let mut root = read_launcher_json_root();
    let map = root
        .as_object_mut()
        .ok_or_else(|| "launcher.json 根不是对象".to_string())?;
    if !map.get("general").map(|v| v.is_object()).unwrap_or(false) {
        map.insert("general".to_string(), serde_json::json!({}));
    }
    let general = map
        .get_mut("general")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| "general 字段无效".to_string())?;
    general.insert(
        "use_system_proxy".to_string(),
        serde_json::Value::Bool(enabled),
    );
    write_launcher_json_root(root)?;
    crate::system_proxy::reapply_system_proxy_from_preferences();
    Ok(())
}
