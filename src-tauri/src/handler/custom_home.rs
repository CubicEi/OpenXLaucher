//! Custom homepage loaders: local/remote Custom.xaml (PCL protocol) + Mojang news.

use crate::app_paths::portable_data_dir;
use crate::http_client::{get_with_retry, shared_client, RetryConfig};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Mimicked PCL `VersionStandard` in User-Agent (`PCL2/<VersionStandard> …`).
/// Kept as a constant so community homepage filters stay compatible if PCL bumps.
const PCL_VERSION_STANDARD: &str = "2.10.9";

/// Mimicked PCL `VersionCode` for Referer host `http://<VersionCode>.pcl2.server/`.
const PCL_VERSION_CODE: &str = "2109";

const NEWS_URL: &str = "https://launchercontent.mojang.com/v2/news.json";
const NEWS_IMAGE_BASE: &str = "https://launchercontent.mojang.com";

const CACHE_DIR_NAME: &str = "custom-home";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomHomeRemoteResult {
    pub xaml: String,
    /// Trimmed version body when a version file was available.
    pub version: Option<String>,
    pub from_cache: bool,
    pub version_url: String,
    pub homepage_url: String,
    /// True when the version endpoint returned 404 / missing (XAML fetched every time).
    pub version_missing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MinecraftNewsEntry {
    pub title: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    pub read_more_link: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MojangNewsFile {
    entries: Vec<MojangNewsRaw>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MojangNewsRaw {
    title: Option<String>,
    text: Option<String>,
    read_more_link: Option<String>,
    date: Option<String>,
    category: Option<String>,
    play_page_image: Option<MojangNewsImage>,
    news_page_image: Option<MojangNewsImage>,
}

#[derive(Debug, Deserialize)]
struct MojangNewsImage {
    url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheMeta {
    remote_url: String,
    version: Option<String>,
}

fn pcl_user_agent() -> String {
    // Fixed PCL-compatible VersionStandard (community homepage filters).
    format!(
        "PCL2/{PCL_VERSION_STANDARD} Mozilla/5.0 AppleWebKit/537.36 Chrome/63.0.3239.132 Safari/537.36"
    )
}

fn pcl_referer() -> String {
    format!("http://{PCL_VERSION_CODE}.pcl2.server/")
}

/// Derive the PCL version-check URL from a homepage URL.
pub fn derive_version_url(homepage_url: &str) -> String {
    let trimmed = homepage_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".xaml") {
        format!("{trimmed}.ini")
    } else {
        let without_slash = trimmed.trim_end_matches('/');
        format!("{without_slash}/version")
    }
}

fn custom_home_cache_root() -> PathBuf {
    portable_data_dir().join(CACHE_DIR_NAME)
}

fn url_cache_key(url: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(url.trim().as_bytes());
    hex::encode(hasher.finalize())
}

fn cache_entry_dir(homepage_url: &str) -> PathBuf {
    custom_home_cache_root().join(url_cache_key(homepage_url))
}

fn ensure_cache_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("创建自定义主页缓存目录失败: {e}"))
}

fn read_cache(homepage_url: &str) -> Option<(CacheMeta, String)> {
    let dir = cache_entry_dir(homepage_url);
    let meta_path = dir.join("meta.json");
    let xaml_path = dir.join("Custom.xaml");
    let meta_raw = fs::read_to_string(&meta_path).ok()?;
    let meta: CacheMeta = serde_json::from_str(&meta_raw).ok()?;
    let xaml = fs::read_to_string(&xaml_path).ok()?;
    if xaml.is_empty() {
        return None;
    }
    Some((meta, xaml))
}

fn write_cache(homepage_url: &str, version: Option<&str>, xaml: &str) -> Result<(), String> {
    let dir = cache_entry_dir(homepage_url);
    ensure_cache_dir(&dir)?;
    let meta = CacheMeta {
        remote_url: homepage_url.trim().to_string(),
        version: version.map(|v| v.to_string()),
    };
    let meta_json =
        serde_json::to_string_pretty(&meta).map_err(|e| format!("序列化缓存元数据失败: {e}"))?;
    fs::write(dir.join("meta.json"), meta_json)
        .map_err(|e| format!("写入自定义主页缓存元数据失败: {e}"))?;
    fs::write(dir.join("Custom.xaml"), xaml)
        .map_err(|e| format!("写入自定义主页 XAML 缓存失败: {e}"))?;
    if let Some(v) = version {
        let _ = fs::write(dir.join("version.txt"), v);
    }
    Ok(())
}

/// GET with PCL UA/Referer; returns (status, body). Retries on network / 5xx.
async fn pcl_get(url: &str) -> Result<(reqwest::StatusCode, String), String> {
    let client = shared_client().await;
    let cfg = RetryConfig {
        max_retries: 2,
        initial_delay_ms: 400,
        max_delay_ms: 2500,
    };
    let ua = pcl_user_agent();
    let referer = pcl_referer();
    let mut last_error: Option<String> = None;

    for attempt in 0..=cfg.max_retries {
        let request = client
            .get(url)
            .header(reqwest::header::USER_AGENT, &ua)
            .header(reqwest::header::REFERER, &referer)
            .timeout(Duration::from_secs(30));

        match request.send().await {
            Ok(response) => {
                let status = response.status();
                if status.is_server_error() {
                    last_error = Some(format!("HTTP {status}"));
                } else {
                    let body = response
                        .text()
                        .await
                        .map_err(|e| format!("读取响应失败: {e}"))?;
                    return Ok((status, body));
                }
            }
            Err(e) => {
                last_error = Some(e.to_string());
            }
        }

        if attempt >= cfg.max_retries {
            break;
        }
        let delay_ms = std::cmp::min(
            cfg.initial_delay_ms.saturating_mul(1u64 << attempt),
            cfg.max_delay_ms,
        );
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }

    Err(last_error.unwrap_or_else(|| "请求失败".to_string()))
}

fn absolute_news_image(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with('/') {
        format!("{NEWS_IMAGE_BASE}{trimmed}")
    } else {
        format!("{NEWS_IMAGE_BASE}/{trimmed}")
    }
}

/// Strip a leading `OpenX/` / `OpenX\` (or `./OpenX/`) so relative paths join cleanly
/// under [`portable_data_dir`], which already ends with `OpenX`.
fn strip_openx_prefix(path: &str) -> &str {
    let normalized = path.replace('\\', "/");
    let lower = normalized.to_ascii_lowercase();
    let rest_len = if let Some(rest) = lower.strip_prefix("./openx/") {
        rest.len()
    } else if let Some(rest) = lower.strip_prefix("openx/") {
        rest.len()
    } else {
        return path;
    };
    // `\`→`/` keeps length, so suffix length matches the original path.
    let prefix_len = path.len().saturating_sub(rest_len);
    path.get(prefix_len..)
        .unwrap_or(path)
        .trim_start_matches(['/', '\\'])
}

/// Resolve a local homepage path: absolute paths stay as-is; relative paths
/// (e.g. `Custom.xaml` or `OpenX/Custom.xaml`) resolve under [`portable_data_dir`].
pub fn resolve_local_homepage_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("本地自定义主页路径不能为空".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    if candidate.is_absolute() {
        return Ok(candidate);
    }

    let relative = strip_openx_prefix(trimmed).trim_start_matches(['/', '\\']);
    if relative.is_empty() {
        return Err("本地自定义主页路径不能为空".to_string());
    }
    Ok(portable_data_dir().join(relative))
}

/// Read a local Custom.xaml (or any homepage XAML) file as text.
#[tauri::command]
pub fn custom_home_read_local(path: String) -> Result<String, String> {
    let target = resolve_local_homepage_path(&path)?;
    if !target.is_file() {
        return Err(format!("自定义主页文件不存在: {}", target.display()));
    }
    fs::read_to_string(&target).map_err(|e| format!("读取自定义主页失败: {e}"))
}

/// Default suggested local Custom.xaml path under the portable data root.
#[tauri::command]
pub fn custom_home_default_local_path() -> String {
    portable_data_dir()
        .join("Custom.xaml")
        .to_string_lossy()
        .to_string()
}

/// Fetch a remote Custom homepage with PCL-compatible UA/Referer + version cache.
#[tauri::command]
pub async fn custom_home_fetch_remote(
    url: String,
    force_refresh: Option<bool>,
) -> Result<CustomHomeRemoteResult, String> {
    let homepage_url = url.trim().to_string();
    if homepage_url.is_empty() {
        return Err("联网自定义主页 URL 不能为空".to_string());
    }
    let parsed = url::Url::parse(&homepage_url)
        .map_err(|e| format!("无效的自定义主页 URL: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("自定义主页仅支持 http/https".to_string());
    }

    let force = force_refresh.unwrap_or(false);
    let version_url = derive_version_url(&homepage_url);
    let cached = read_cache(&homepage_url);

    let mut version_missing = false;
    let mut remote_version: Option<String> = None;

    // Always probe version unless we are only serving an immediate force path —
    // force still checks version so cache meta stays accurate after refresh.
    match pcl_get(&version_url).await {
        Ok((status, _)) if status.as_u16() == 404 => {
            version_missing = true;
            log::info!(
                "[custom-home] version missing (404) for {} — will fetch XAML each time",
                version_url
            );
        }
        Ok((status, body)) if status.is_success() => {
            let trimmed = body.trim().to_string();
            remote_version = Some(trimmed.clone());

            if !force {
                if let Some((meta, xaml)) = cached.as_ref() {
                    let cached_ver = meta.version.as_deref().unwrap_or("").trim();
                    if !trimmed.is_empty() && cached_ver == trimmed.as_str() && !xaml.is_empty() {
                        log::info!(
                            "[custom-home] version unchanged ({}) — using cache for {}",
                            trimmed,
                            homepage_url
                        );
                        return Ok(CustomHomeRemoteResult {
                            xaml: xaml.clone(),
                            version: Some(trimmed),
                            from_cache: true,
                            version_url,
                            homepage_url,
                            version_missing: false,
                        });
                    }
                }
            }
        }
        Ok((status, _)) => {
            log::warn!(
                "[custom-home] unexpected version status {} for {}",
                status,
                version_url
            );
            // Treat unexpected statuses like missing version: allow XAML fetch.
            version_missing = true;
        }
        Err(e) => {
            log::warn!(
                "[custom-home] version fetch failed for {}: {} — falling back",
                version_url,
                e
            );
            // Network failure on version: if we have cache and not forcing, prefer cache.
            if !force {
                if let Some((meta, xaml)) = cached.as_ref() {
                    if !xaml.is_empty() {
                        return Ok(CustomHomeRemoteResult {
                            xaml: xaml.clone(),
                            version: meta.version.clone(),
                            from_cache: true,
                            version_url,
                            homepage_url,
                            version_missing: meta.version.is_none(),
                        });
                    }
                }
            }
            version_missing = true;
        }
    }

    // Version 404 / missing: never treat as cache-hit by version; always re-download XAML.
    // (force_refresh also lands here.)
    let (status, xaml_body) = pcl_get(&homepage_url)
        .await
        .map_err(|e| format!("拉取自定义主页失败: {e}"))?;
    if !status.is_success() {
        // Last resort: return cache if present.
        if let Some((meta, xaml)) = cached {
            if !xaml.is_empty() {
                log::warn!(
                    "[custom-home] XAML HTTP {} — returning stale cache for {}",
                    status,
                    homepage_url
                );
                return Ok(CustomHomeRemoteResult {
                    xaml,
                    version: meta.version,
                    from_cache: true,
                    version_url,
                    homepage_url,
                    version_missing,
                });
            }
        }
        return Err(format!("拉取自定义主页失败: HTTP {status}"));
    }
    if xaml_body.trim().is_empty() {
        return Err("自定义主页内容为空".to_string());
    }

    let version_for_cache = if version_missing {
        None
    } else {
        remote_version.clone()
    };
    if let Err(e) = write_cache(&homepage_url, version_for_cache.as_deref(), &xaml_body) {
        log::warn!("[custom-home] failed to write cache: {e}");
    } else {
        log::info!(
            "[custom-home] cached homepage {} (version={:?})",
            homepage_url,
            version_for_cache
        );
    }

    Ok(CustomHomeRemoteResult {
        xaml: xaml_body,
        version: remote_version,
        from_cache: false,
        version_url,
        homepage_url,
        version_missing,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomHomeHelpResult {
    pub title: String,
    pub xaml: String,
    /// Remote XAML URL or local XAML absolute path (for relative image resolve).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HelpMetaJson {
    #[serde(default, alias = "Title")]
    title: Option<String>,
}

fn help_title_from_json(body: &str) -> Option<String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str::<HelpMetaJson>(trimmed)
        .ok()
        .and_then(|meta| meta.title)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Swap `.json` → `.xaml` while preserving query/hash (PCL help entry pair).
fn json_url_to_xaml_url(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url).map_err(|e| format!("无效的帮助 URL: {e}"))?;
    let mut path = parsed.path().to_string();
    let lower = path.to_ascii_lowercase();
    if let Some(idx) = lower.rfind(".json") {
        path.replace_range(idx..idx + 5, ".xaml");
    } else if !lower.ends_with(".xaml") {
        // Bare path: treat as JSON entry without extension → append .xaml for content.
        if path.ends_with('/') {
            return Err("帮助条目路径无效".to_string());
        }
        path.push_str(".xaml");
    }
    let mut out = parsed;
    out.set_path(&path);
    Ok(out.into())
}

fn json_path_to_xaml_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let lower = file_name.to_ascii_lowercase();
    let xaml_name = if let Some(stripped) = lower.strip_suffix(".json") {
        // Preserve original casing of the stem as much as practical.
        let stem_len = stripped.len();
        format!("{}.xaml", &file_name[..stem_len])
    } else if lower.ends_with(".xaml") {
        file_name
    } else {
        format!("{file_name}.xaml")
    };
    path.with_file_name(xaml_name)
}

/// Open a PCL-style help / independent page: JSON metadata + sibling XAML body.
#[tauri::command]
pub async fn custom_home_fetch_help(path_or_url: String) -> Result<CustomHomeHelpResult, String> {
    let raw = path_or_url.trim();
    if raw.is_empty() {
        return Err("帮助条目路径不能为空".to_string());
    }

    if raw.starts_with("http://") || raw.starts_with("https://") {
        let lower = raw.to_ascii_lowercase();
        let is_direct_xaml = {
            let path_lower = url::Url::parse(raw)
                .map(|u| u.path().to_ascii_lowercase())
                .unwrap_or_else(|_| lower.clone());
            path_lower.ends_with(".xaml")
        };

        let (mut title, xaml_url) = if is_direct_xaml {
            (String::new(), raw.to_string())
        } else {
            let json_url = raw.to_string();
            let title = match pcl_get(&json_url).await {
                Ok((status, body)) if status.is_success() => {
                    help_title_from_json(&body).unwrap_or_default()
                }
                Ok((status, _)) => {
                    log::warn!("[custom-home] help JSON HTTP {status} for {json_url}");
                    String::new()
                }
                Err(e) => {
                    log::warn!("[custom-home] help JSON fetch failed for {json_url}: {e}");
                    String::new()
                }
            };
            (title, json_url_to_xaml_url(&json_url)?)
        };

        let (status, xaml_body) = pcl_get(&xaml_url)
            .await
            .map_err(|e| format!("拉取帮助页面失败: {e}"))?;
        if !status.is_success() {
            return Err(format!("拉取帮助页面失败: HTTP {status}"));
        }
        if xaml_body.trim().is_empty() {
            return Err("帮助页面内容为空".to_string());
        }

        if title.is_empty() {
            title = "帮助".to_string();
        }

        return Ok(CustomHomeHelpResult {
            title,
            xaml: xaml_body,
            source: Some(xaml_url),
        });
    }

    // Local path: resolve under portable data dir; JSON + sibling XAML.
    let meta_path = resolve_local_homepage_path(raw)?;
    let xaml_path = if meta_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("xaml"))
        .unwrap_or(false)
    {
        meta_path.clone()
    } else {
        json_path_to_xaml_path(&meta_path)
    };

    let mut title = String::new();
    if meta_path.is_file()
        && meta_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("json"))
            .unwrap_or(false)
    {
        if let Ok(body) = fs::read_to_string(&meta_path) {
            title = help_title_from_json(&body).unwrap_or_default();
        }
    }

    if !xaml_path.is_file() {
        return Err(format!("帮助页面不存在: {}", xaml_path.display()));
    }
    let xaml = fs::read_to_string(&xaml_path).map_err(|e| format!("读取帮助页面失败: {e}"))?;
    if xaml.trim().is_empty() {
        return Err("帮助页面内容为空".to_string());
    }
    if title.is_empty() {
        title = xaml_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("帮助")
            .to_string();
    }

    Ok(CustomHomeHelpResult {
        title,
        xaml,
        source: Some(xaml_path.to_string_lossy().to_string()),
    })
}

/// Fetch Mojang launcher news JSON and return trimmed entries for the homepage fallback.
#[tauri::command]
pub async fn minecraft_news_fetch(limit: Option<u32>) -> Result<Vec<MinecraftNewsEntry>, String> {
    let client = shared_client().await;
    let response = get_with_retry(
        &client,
        NEWS_URL,
        Some(RetryConfig {
            max_retries: 2,
            initial_delay_ms: 400,
            max_delay_ms: 2500,
        }),
    )
    .await
    .map_err(|e| format!("拉取 Minecraft 新闻失败: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "拉取 Minecraft 新闻失败: HTTP {}",
            response.status()
        ));
    }

    let payload: MojangNewsFile = response
        .json()
        .await
        .map_err(|e| format!("解析 Minecraft 新闻失败: {e}"))?;

    let max = limit.unwrap_or(20).clamp(1, 50) as usize;
    let mut out = Vec::with_capacity(max.min(payload.entries.len()));

    for raw in payload.entries {
        let title = raw.title.unwrap_or_default().trim().to_string();
        let text = raw.text.unwrap_or_default().trim().to_string();
        let link = raw
            .read_more_link
            .unwrap_or_default()
            .trim()
            .to_string();
        if title.is_empty() || link.is_empty() {
            continue;
        }
        let image = raw
            .news_page_image
            .as_ref()
            .or(raw.play_page_image.as_ref())
            .and_then(|img| img.url.as_deref())
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(absolute_news_image);

        out.push(MinecraftNewsEntry {
            title,
            text,
            image,
            read_more_link: link,
            date: raw.date.filter(|d| !d.trim().is_empty()),
            category: raw.category.filter(|c| !c.trim().is_empty()),
        });
        if out.len() >= max {
            break;
        }
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_url_from_xaml() {
        assert_eq!(
            derive_version_url("https://example.com/Custom.xaml"),
            "https://example.com/Custom.xaml.ini"
        );
        assert_eq!(
            derive_version_url("https://example.com/home.XAML"),
            "https://example.com/home.XAML.ini"
        );
    }

    #[test]
    fn version_url_from_non_xaml() {
        assert_eq!(
            derive_version_url("http://example.com/home"),
            "http://example.com/home/version"
        );
        assert_eq!(
            derive_version_url("http://example.com/home/"),
            "http://example.com/home/version"
        );
    }

    #[test]
    fn pcl_headers_shape() {
        let ua = pcl_user_agent();
        assert!(ua.starts_with("PCL2/"));
        assert!(ua.contains("Chrome/63.0.3239.132"));
        assert_eq!(pcl_referer(), format!("http://{PCL_VERSION_CODE}.pcl2.server/"));
    }

    #[test]
    fn strip_openx_prefix_variants() {
        assert_eq!(strip_openx_prefix("Custom.xaml"), "Custom.xaml");
        assert_eq!(strip_openx_prefix("OpenX/Custom.xaml"), "Custom.xaml");
        assert_eq!(strip_openx_prefix("openx\\Custom.xaml"), "Custom.xaml");
        assert_eq!(strip_openx_prefix("./OpenX/foo/bar.xaml"), "foo/bar.xaml");
        assert_eq!(strip_openx_prefix("OpenXExtra/x.xaml"), "OpenXExtra/x.xaml");
    }

    #[test]
    fn resolve_relative_under_portable_data_dir() {
        let a = resolve_local_homepage_path("Custom.xaml").unwrap();
        let b = resolve_local_homepage_path("OpenX/Custom.xaml").unwrap();
        let c = resolve_local_homepage_path("OpenX\\Custom.xaml").unwrap();
        assert_eq!(a, portable_data_dir().join("Custom.xaml"));
        assert_eq!(a, b);
        assert_eq!(a, c);
    }

    #[test]
    fn json_url_swaps_extension_keeps_query() {
        let out = json_url_to_xaml_url("https://mcnews.meloong.com/VersionDetail.json?ver=26.3")
            .unwrap();
        assert_eq!(
            out,
            "https://mcnews.meloong.com/VersionDetail.xaml?ver=26.3"
        );
    }

    #[test]
    fn resolve_absolute_unchanged() {
        #[cfg(windows)]
        {
            let p = resolve_local_homepage_path(r"D:\data\Custom.xaml").unwrap();
            assert_eq!(p, PathBuf::from(r"D:\data\Custom.xaml"));
        }
        #[cfg(not(windows))]
        {
            let p = resolve_local_homepage_path("/tmp/Custom.xaml").unwrap();
            assert_eq!(p, PathBuf::from("/tmp/Custom.xaml"));
        }
    }
}
