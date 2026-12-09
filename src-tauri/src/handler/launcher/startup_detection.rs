//! Minecraft 历代客户端「启动就绪」日志判定。
//!
//! | 时期 | 版本示例 | 典型输出形态 | 就绪信号（原版，进主菜单前后） |
//! |------|----------|--------------|------------------------------|
//! | 预经典 / Indev / Infdev / α / β | `c0.30`, `b1.8` | 无 log4j，多为 stdout 纯文本 | `OpenAL initialized`（1.0–1.5 亦常见） |
//! | 正式版早期 | `1.0` – `1.5.2` | 纯文本：`N achievements`、`LWJGL Version` | `OpenAL initialized`、音频失败时的 `(Silent Mode)` |
//! | Launchwrapper + Log4j | `1.6` – `1.12.2` | `[时:分:秒] [线程/级别]: 消息` | `Sound engine started`、`Created: NxN textures-atlas` |
//! | 扁平化 / 现代 | `1.13`+ | 同上 + 部分版本 Narrator | `Sound engine started`、`Narrator library`、`Backend library: LWJGL` |
//! | Forge / Fabric 等 | 各版本 | 在上述基础上追加 | 模组加载完成类行，见 `line_indicates_client_ready` |

use regex::Regex;
use std::sync::OnceLock;

fn legacy_id_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(?:[abc]\d[\w.\-]*|rd-\d+|inf-[\w.\-]+|in-\d+|c\d[\w.\-]*)$")
            .expect("legacy id regex")
    })
}

/// 解析版本字符串开头的 `major.minor`（忽略后缀如 `-forge`）。
pub fn parse_release_version_major_minor(version: &str) -> Option<(u32, u32)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^(\d+)\.(\d+)").expect("release version regex"));
    let caps = re.captures(version.trim())?;
    let major: u32 = caps.get(1)?.as_str().parse().ok()?;
    let minor: u32 = caps.get(2)?.as_str().parse().ok()?;
    Some((major, minor))
}

/// Classic / α / β / infdev 等官方目录名 ID。
pub fn is_legacy_mojang_version_id(version: &str) -> bool {
    let trimmed = version.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "infdev" | "indev" | "classic" | "alpha" | "beta" | "pre-classic" | "preclassic"
    ) {
        return true;
    }
    legacy_id_pattern().is_match(trimmed)
}

/// 1.0 – 1.5.x：无标准 log4j 控制台，日志多为纯文本。
pub fn is_pre_log4j_release_version(version: &str) -> bool {
    let Some((major, minor)) = parse_release_version_major_minor(version) else {
        return false;
    };
    major == 1 && minor < 6
}

/// 早期 / 1.0–1.5：stdout 不可靠时启用超时回退，并轮询 `logs/latest.log`。
pub fn needs_startup_complete_fallback(version: &str) -> bool {
    is_legacy_mojang_version_id(version) || is_pre_log4j_release_version(version)
}

/// 单行日志是否表示客户端已就绪（不等待进世界/主菜单点击）。
pub fn line_indicates_client_ready(line: &str) -> bool {
    let lower = line.to_lowercase();

    // --- 加载器：模组阶段完成 ---
    if lower.contains("forge mod loader has successfully loaded") {
        return true;
    }
    if lower.contains("successfully loaded") && lower.contains("mods") {
        return true;
    }
    if lower.contains("mods loaded") {
        return true;
    }
    if lower.contains("loading complete") && lower.contains("mod") {
        return true;
    }
    if lower.contains("mod loading complete") || lower.contains("early mod loading complete") {
        return true;
    }

    // --- 1.6+ 原版 / 部分 Fabric 回退 ---
    if lower.contains("sound engine started") {
        return true;
    }
    if lower.contains("narrator library") {
        return true;
    }
    if lower.contains("backend library:") && lower.contains("lwjgl") {
        return true;
    }
    if lower.contains("minecraft client started")
        || lower.contains("minecraft client has started")
        || lower.contains("minecraft initialized")
    {
        return true;
    }

    // --- 1.0 – 1.5 纯文本 / Launchwrapper 早期线程 dump ---
    if lower.contains("openal initialized") {
        return true;
    }
    if lower.contains("switching to no sound") || lower.contains("(silent mode)") {
        return true;
    }
    if lower.contains("created:") && lower.contains("textures-atlas") {
        return true;
    }
    if lower.contains("textures-atlas") && lower.contains("created") {
        return true;
    }

    // --- 更老的单次文本（少用 Setting user / LWJGL 作为就绪：过早） ---
    if lower.contains("client started")
        || lower.contains("minecraft has started")
        || lower.contains("started minecraft")
        || lower.contains("display created")
        || lower.contains("created display")
    {
        return true;
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pre_log4j_releases() {
        assert!(is_pre_log4j_release_version("1.0"));
        assert!(is_pre_log4j_release_version("1.2.5"));
        assert!(is_pre_log4j_release_version("1.5.2"));
        assert!(!is_pre_log4j_release_version("1.6.4"));
        assert!(!is_pre_log4j_release_version("1.21.1"));
    }

    #[test]
    fn ready_lines_by_era() {
        assert!(line_indicates_client_ready("OpenAL initialized."));
        assert!(line_indicates_client_ready(
            "[12:53:07] [Sound Library Loader/INFO]: Sound engine started"
        ));
        assert!(line_indicates_client_ready(
            "[19:02:01] [Client thread/INFO]: Created: 512x512 textures-atlas"
        ));
        assert!(!line_indicates_client_ready(
            "[12:53:04] [Client thread/INFO]: Setting user: Steve"
        ));
        assert!(!line_indicates_client_ready(
            "27 achievements\n182 recipes"
        ));
    }

    #[test]
    fn fallback_versions() {
        assert!(needs_startup_complete_fallback("1.0"));
        assert!(needs_startup_complete_fallback("b1.8"));
        assert!(!needs_startup_complete_fallback("1.8.9"));
    }
}