//! Persistent custom-homepage variables (`{variable:…}`), SQLite under config dir.

use serde::Serialize;
use sqlite::{Connection, State};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomepageVariable {
    pub name: String,
    pub value: String,
    pub updated_at: i64,
}

fn db_path() -> PathBuf {
    crate::app_paths::ensure_portable_dirs();
    crate::app_paths::portable_config_dir().join("HomepageValue.db")
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn open_db() -> Result<Connection, String> {
    let path = db_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建 HomepageValue 目录失败: {e}"))?;
    }
    let conn = sqlite::open(&path).map_err(|e| format!("打开 HomepageValue.db 失败: {e}"))?;
    conn.execute(
        "CREATE TABLE IF NOT EXISTS variables (
            name TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        )",
    )
    .map_err(|e| format!("初始化 HomepageValue 表失败: {e}"))?;
    Ok(conn)
}

fn normalize_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("变量名不能为空".to_string());
    }
    Ok(trimmed.to_string())
}

/// Get one homepage variable value by name. Returns `None` when missing.
#[tauri::command]
pub fn homepage_value_get(name: String) -> Result<Option<String>, String> {
    let name = normalize_name(&name)?;
    let conn = open_db()?;
    let mut stmt = conn
        .prepare("SELECT value FROM variables WHERE name = ? LIMIT 1")
        .map_err(|e| format!("准备查询 HomepageValue 失败: {e}"))?;
    stmt.bind((1, name.as_str()))
        .map_err(|e| format!("绑定变量名失败: {e}"))?;
    match stmt.next().map_err(|e| format!("查询 HomepageValue 失败: {e}"))? {
        State::Row => {
            let value = stmt
                .read::<String, _>(0)
                .map_err(|e| format!("读取 HomepageValue 失败: {e}"))?;
            Ok(Some(value))
        }
        State::Done => Ok(None),
    }
}

/// List all persisted homepage variables.
#[tauri::command]
pub fn homepage_value_get_all() -> Result<Vec<HomepageVariable>, String> {
    let conn = open_db()?;
    let mut stmt = conn
        .prepare("SELECT name, value, updated_at FROM variables ORDER BY name ASC")
        .map_err(|e| format!("准备列举 HomepageValue 失败: {e}"))?;
    let mut out = Vec::new();
    while let Ok(State::Row) = stmt.next() {
        let name = stmt
            .read::<String, _>(0)
            .map_err(|e| format!("读取变量名失败: {e}"))?;
        let value = stmt
            .read::<String, _>(1)
            .map_err(|e| format!("读取变量值失败: {e}"))?;
        let updated_at = stmt
            .read::<i64, _>(2)
            .map_err(|e| format!("读取 updated_at 失败: {e}"))?;
        out.push(HomepageVariable {
            name,
            value,
            updated_at,
        });
    }
    Ok(out)
}

/// Insert or replace a homepage variable.
#[tauri::command]
pub fn homepage_value_set(name: String, value: String) -> Result<(), String> {
    let name = normalize_name(&name)?;
    let conn = open_db()?;
    let mut stmt = conn
        .prepare(
            "INSERT OR REPLACE INTO variables (name, value, updated_at) VALUES (?, ?, ?)",
        )
        .map_err(|e| format!("准备写入 HomepageValue 失败: {e}"))?;
    stmt.bind((1, name.as_str()))
        .map_err(|e| format!("绑定变量名失败: {e}"))?;
    stmt.bind((2, value.as_str()))
        .map_err(|e| format!("绑定变量值失败: {e}"))?;
    stmt.bind((3, now_unix()))
        .map_err(|e| format!("绑定 updated_at 失败: {e}"))?;
    stmt.next()
        .map_err(|e| format!("写入 HomepageValue 失败: {e}"))?;
    Ok(())
}

/// Delete a homepage variable. Returns whether a row was removed.
#[tauri::command]
pub fn homepage_value_delete(name: String) -> Result<bool, String> {
    let name = normalize_name(&name)?;
    let conn = open_db()?;
    // Check existence first so we can report whether anything was deleted.
    let existed = {
        let mut stmt = conn
            .prepare("SELECT 1 FROM variables WHERE name = ? LIMIT 1")
            .map_err(|e| format!("准备查询 HomepageValue 失败: {e}"))?;
        stmt.bind((1, name.as_str()))
            .map_err(|e| format!("绑定变量名失败: {e}"))?;
        matches!(
            stmt.next().map_err(|e| format!("查询 HomepageValue 失败: {e}"))?,
            State::Row
        )
    };
    if !existed {
        return Ok(false);
    }
    let mut stmt = conn
        .prepare("DELETE FROM variables WHERE name = ?")
        .map_err(|e| format!("准备删除 HomepageValue 失败: {e}"))?;
    stmt.bind((1, name.as_str()))
        .map_err(|e| format!("绑定变量名失败: {e}"))?;
    stmt.next()
        .map_err(|e| format!("删除 HomepageValue 失败: {e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // Serialize DB tests: they share the real portable config path.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn unique_name(suffix: &str) -> String {
        format!(
            "__oxl_test_{}_{}",
            suffix,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        )
    }

    #[test]
    fn set_get_delete_roundtrip() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let name = unique_name("roundtrip");
        homepage_value_set(name.clone(), "hello".into()).expect("set");
        assert_eq!(
            homepage_value_get(name.clone()).expect("get"),
            Some("hello".into())
        );
        let all = homepage_value_get_all().expect("get_all");
        assert!(all.iter().any(|v| v.name == name && v.value == "hello"));
        assert!(homepage_value_delete(name.clone()).expect("delete"));
        assert_eq!(homepage_value_get(name).expect("get after delete"), None);
    }

    #[test]
    fn get_missing_returns_none() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let name = unique_name("missing");
        let _ = homepage_value_delete(name.clone());
        assert_eq!(homepage_value_get(name).expect("get"), None);
    }

    #[test]
    fn empty_name_rejected() {
        assert!(homepage_value_get("  ".into()).is_err());
        assert!(homepage_value_set("".into(), "x".into()).is_err());
        assert!(homepage_value_delete("\t".into()).is_err());
    }
}
