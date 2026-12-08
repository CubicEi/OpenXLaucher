use std::path::PathBuf;

#[cfg(target_os = "linux")]
use std::path::Path;

#[cfg(target_os = "linux")]
const APP_DIRECTORY_NAME: &str = "OpenXLauncher";

const PORTABLE_DATA_DIR_NAME: &str = "OpenX";

#[cfg(target_os = "linux")]
struct LinuxXdgDirs<'a> {
    config: Option<&'a Path>,
    data: Option<&'a Path>,
    cache: Option<&'a Path>,
}

#[cfg(target_os = "linux")]
fn linux_writable_paths(xdg: Option<LinuxXdgDirs<'_>>, home: Option<&Path>) -> [PathBuf; 4] {
    let fallback_root = std::env::temp_dir().join(APP_DIRECTORY_NAME);
    let home = home.filter(|path| path.is_absolute());
    let config = xdg
        .as_ref()
        .and_then(|dirs| dirs.config)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(APP_DIRECTORY_NAME))
        .or_else(|| home.map(|path| path.join(".config").join(APP_DIRECTORY_NAME)))
        .unwrap_or_else(|| fallback_root.join("config"));
    let java = xdg
        .as_ref()
        .and_then(|dirs| dirs.data)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(APP_DIRECTORY_NAME).join("java"))
        .or_else(|| {
            home.map(|path| {
                path.join(".local")
                    .join("share")
                    .join(APP_DIRECTORY_NAME)
                    .join("java")
            })
        })
        .unwrap_or_else(|| fallback_root.join("data").join("java"));
    let cache = xdg
        .as_ref()
        .and_then(|dirs| dirs.cache)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(APP_DIRECTORY_NAME))
        .or_else(|| home.map(|path| path.join(".cache").join(APP_DIRECTORY_NAME)))
        .unwrap_or_else(|| fallback_root.join("cache"));
    let minecraft = home
        .map(|path| path.join(".minecraft"))
        .unwrap_or_else(|| fallback_root.join("minecraft"));

    [config, java, cache, minecraft]
}

#[cfg(target_os = "linux")]
fn linux_paths_from_environment() -> [PathBuf; 4] {
    let config = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from);
    let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);
    let cache = std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from);
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let xdg = LinuxXdgDirs {
        config: config.as_deref(),
        data: data.as_deref(),
        cache: cache.as_deref(),
    };

    linux_writable_paths(Some(xdg), home.as_deref())
}

#[cfg(target_os = "linux")]
pub fn linux_config_dir() -> PathBuf {
    linux_paths_from_environment()[0].clone()
}

#[cfg(target_os = "linux")]
pub fn linux_data_dir() -> PathBuf {
    linux_paths_from_environment()[1]
        .parent()
        .expect("Linux Java 目录始终位于应用数据目录下")
        .to_path_buf()
}

#[cfg(target_os = "linux")]
pub fn linux_java_dir() -> PathBuf {
    linux_paths_from_environment()[1].clone()
}

#[cfg(target_os = "linux")]
pub fn linux_cache_dir() -> PathBuf {
    linux_paths_from_environment()[2].clone()
}

#[cfg(target_os = "linux")]
pub fn linux_minecraft_dir() -> PathBuf {
    linux_paths_from_environment()[3].clone()
}

pub fn launcher_exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Portable data root: `<launcher_exe_dir>/OpenX` on Windows, `./OpenX` elsewhere.
pub fn portable_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        return launcher_exe_dir().join(PORTABLE_DATA_DIR_NAME);
    }
    #[cfg(not(target_os = "windows"))]
    {
        PathBuf::from(PORTABLE_DATA_DIR_NAME)
    }
}

/// Launcher-side cache/data root under OpenX (NOT the game `.minecraft` directory).
pub fn portable_minecraft_data_dir() -> PathBuf {
    portable_data_dir().join("minecraft")
}

pub fn portable_config_dir() -> PathBuf {
    portable_data_dir().join("config")
}

pub fn portable_java_dir() -> PathBuf {
    portable_data_dir().join("java")
}

pub fn portable_logs_dir() -> PathBuf {
    portable_data_dir().join("logs")
}

/// Per-session game launch ZIP archives: `<exe>/OpenX/logs/game-launches/`.
pub fn portable_game_launch_logs_dir() -> PathBuf {
    portable_logs_dir().join("game-launches")
}

/// JVM 崩溃时默认在进程工作目录写 `hs_err_pid*.log`；重定向到 OpenX/logs，避免污染启动器 exe 目录。
pub fn jvm_hs_err_file_arg() -> String {
    let dir = portable_logs_dir();
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("hs_err_%p.log");
    let s = path.to_string_lossy();
    if s.contains(' ') {
        format!(r#"-XX:ErrorFile="{}""#, s)
    } else {
        format!("-XX:ErrorFile={s}")
    }
}

pub fn portable_bridge_dir() -> PathBuf {
    portable_data_dir().join("bridge")
}

pub fn portable_themes_dir() -> PathBuf {
    portable_data_dir().join("themes")
}

pub fn portable_mod_file_registry_path() -> PathBuf {
    portable_data_dir().join("mod-file-registry.db")
}

/// Preferred portable game directory next to the launcher executable.
pub fn portable_game_minecraft_dir() -> PathBuf {
    launcher_exe_dir().join(".minecraft")
}

/// Windows 官方启动器的标准游戏目录：`%APPDATA%\.minecraft`。
#[cfg(target_os = "windows")]
pub fn windows_standard_minecraft_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(".minecraft"))
}

/// macOS 标准游戏目录：`~/Library/Application Support/minecraft`（与官方启动器一致）。
#[cfg(target_os = "macos")]
pub fn macos_standard_minecraft_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
        .map(|home| {
            home.join("Library")
                .join("Application Support")
                .join("minecraft")
        })
        .unwrap_or_else(|| PathBuf::from("./Library/Application Support/minecraft"))
}

/// 旧版 macOS 默认（exe 旁 `.minecraft` 或 `OpenXLauncher/version`），不再迁移数据。
#[cfg(target_os = "macos")]
pub fn is_macos_legacy_game_minecraft_path(path: &std::path::Path) -> bool {
    if path == portable_game_minecraft_dir() {
        return true;
    }
    let lossy = path.to_string_lossy();
    lossy.contains("/OpenXLauncher/version")
        || lossy.ends_with("/OpenXLauncher/version")
        || lossy.contains("\\OpenXLauncher\\version")
}

pub fn ensure_portable_dirs() {
    let _ = std::fs::create_dir_all(portable_config_dir());
    let _ = std::fs::create_dir_all(portable_java_dir());
    let _ = std::fs::create_dir_all(portable_logs_dir());
    let _ = std::fs::create_dir_all(portable_game_launch_logs_dir());
    let _ = std::fs::create_dir_all(portable_minecraft_data_dir());
    let _ = std::fs::create_dir_all(portable_bridge_dir());
    let _ = std::fs::create_dir_all(portable_themes_dir());
}
