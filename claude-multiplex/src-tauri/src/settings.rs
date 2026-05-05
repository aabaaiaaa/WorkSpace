//! User settings persistence at `%LOCALAPPDATA%/ClaudeMultiplex/settings.json`.
//! Loaded on app start + each Settings modal open. Atomic-rename via
//! paths::atomic_write to avoid partial-write corruption.
//!
//! `default_cmd` is the testing escape hatch — production users always have
//! `"claude"` (Settings UI exposes the field, but typical users won't change
//! it). Tests can edit settings.json directly to point at fake-claude.exe.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct Settings {
    #[serde(default = "default_cmd_value")]
    pub default_cmd: String,
    #[serde(default)]
    pub default_model: String,
    #[serde(default)]
    pub default_args: Vec<String>,
    #[serde(default)]
    pub default_cwd: Option<String>,
}

fn default_cmd_value() -> String { "claude".to_string() }

impl Default for Settings {
    fn default() -> Self {
        Self {
            default_cmd: default_cmd_value(),
            default_model: String::new(),
            default_args: Vec::new(),
            default_cwd: None,
        }
    }
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("settings.json"))
}

/// Load settings from disk. Returns Settings::default() if file is absent
/// or cannot be parsed (malformed JSON, etc.) — logs a warn in the parse-fail case.
pub fn load() -> Result<Settings> {
    let p = path()?;
    if !p.exists() {
        return Ok(Settings::default());
    }
    let bytes = std::fs::read(&p)?;
    match serde_json::from_slice::<Settings>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "settings.json malformed; using defaults");
            Ok(Settings::default())
        }
    }
}

/// Atomically write settings to disk.
pub fn save(settings: &Settings) -> Result<()> {
    let p = path()?;
    let json = serde_json::to_string_pretty(settings)?;
    crate::paths::atomic_write(&p, json.as_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
        let dir = TempDir::new().expect("tempdir");
        let prev = std::env::var("LOCALAPPDATA").ok();
        std::env::set_var("LOCALAPPDATA", dir.path());
        f();
        match prev {
            Some(v) => std::env::set_var("LOCALAPPDATA", v),
            None => std::env::remove_var("LOCALAPPDATA"),
        }
    }

    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert_eq!(s, Settings::default());
            assert_eq!(s.default_cmd, "claude");
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = Settings {
                default_cmd: "cmd.exe".to_string(),
                default_model: "opus".to_string(),
                default_args: vec!["--no-color".to_string()],
                default_cwd: Some("C:\\test".to_string()),
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }

    #[test]
    fn malformed_json_falls_back_to_default() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"{not json").unwrap();
            let s = load().expect("load");
            assert_eq!(s, Settings::default());
        });
    }
}
