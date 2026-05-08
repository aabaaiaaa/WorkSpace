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
    pub default_effort: String,
    #[serde(default)]
    pub default_args: Vec<String>,
    #[serde(default)]
    pub default_cwd: Option<String>,
    #[serde(default = "default_auto_grid_value")]
    pub default_auto_grid: String,
    #[serde(default = "default_notify_mode")]
    pub notify_mode: String,
    #[serde(default = "default_terminal_cmd")]
    pub terminal_cmd: String,
    #[serde(default = "default_terminal_args")]
    pub terminal_args: Vec<String>,
    #[serde(default)]
    pub wizard_completed: bool,
    #[serde(default)]
    pub tutorial_completed: bool,
}

fn default_cmd_value() -> String { "claude".to_string() }
fn default_auto_grid_value() -> String { "3x3".to_string() }
fn default_notify_mode() -> String { "unfocused".to_string() }

fn default_terminal_cmd() -> String { detect_terminal().0 }
fn default_terminal_args() -> Vec<String> { detect_terminal().1 }

/// Probe PATH for the best terminal in priority order:
/// Windows Terminal (wt.exe) → PowerShell 7+ (pwsh.exe) → Windows PowerShell
/// (powershell.exe) → cmd.exe. Returns (cmd, args) so wt opens at the
/// configured cwd via `-d .`.
fn detect_terminal() -> (String, Vec<String>) {
    fn on_path(name: &str) -> bool {
        std::process::Command::new("where")
            .arg(name)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    if on_path("wt.exe") {
        return ("wt.exe".to_string(), vec!["-d".to_string(), ".".to_string()]);
    }
    if on_path("pwsh.exe") {
        return ("pwsh.exe".to_string(), Vec::new());
    }
    if on_path("powershell.exe") {
        return ("powershell.exe".to_string(), Vec::new());
    }
    ("cmd.exe".to_string(), Vec::new())
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            default_cmd: default_cmd_value(),
            default_model: String::new(),
            default_effort: String::new(),
            default_args: Vec::new(),
            default_cwd: None,
            default_auto_grid: default_auto_grid_value(),
            notify_mode: default_notify_mode(),
            terminal_cmd: default_terminal_cmd(),
            terminal_args: default_terminal_args(),
            wizard_completed: false,
            tutorial_completed: false,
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
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert_eq!(s, Settings::default());
            assert_eq!(s.default_cmd, "claude");
            assert_eq!(s.default_auto_grid, "3x3");
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = Settings {
                default_cmd: "cmd.exe".to_string(),
                default_model: "opus".to_string(),
                default_effort: "high".to_string(),
                default_args: vec!["--no-color".to_string()],
                default_cwd: Some("C:\\test".to_string()),
                default_auto_grid: "2x2".to_string(),
                notify_mode: "always".to_string(),
                terminal_cmd: "wt.exe".to_string(),
                terminal_args: vec!["-d".to_string(), ".".to_string()],
                wizard_completed: true,
                tutorial_completed: true,
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }

    #[test]
    fn notify_mode_round_trips() {
        with_tmp_local_appdata(|| {
            let mut s = Settings::default();
            s.notify_mode = "always".to_string();
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.notify_mode, "always");
        });
    }

    #[test]
    fn pre_plan_10_settings_default_to_unfocused() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let json = r#"{"default_cmd":"claude","default_model":"","default_args":[],"default_cwd":null,"default_auto_grid":"3x3"}"#;
            std::fs::write(&p, json).unwrap();
            let loaded = load().expect("load");
            assert_eq!(loaded.notify_mode, "unfocused");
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

    #[test]
    fn pre_plan_11_settings_default_new_fields() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let json = r#"{"default_cmd":"claude","default_model":"","default_args":[],"default_cwd":null,"default_auto_grid":"3x3","notify_mode":"unfocused"}"#;
            std::fs::write(&p, json).unwrap();
            let loaded = load().expect("load");
            // terminal_cmd default is environment-dependent (auto-detect probes
            // wt.exe → pwsh.exe → powershell.exe → cmd.exe). Just verify the
            // detection picked SOMETHING reasonable.
            let known: &[&str] = &["wt.exe", "pwsh.exe", "powershell.exe", "cmd.exe"];
            assert!(known.contains(&loaded.terminal_cmd.as_str()), "got {}", loaded.terminal_cmd);
            assert_eq!(loaded.wizard_completed, false);
        });
    }

    #[test]
    fn tutorial_completed_round_trips() {
        with_tmp_local_appdata(|| {
            let mut s = Settings::default();
            assert_eq!(s.tutorial_completed, false);
            s.tutorial_completed = true;
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.tutorial_completed, true);
        });
    }

    #[test]
    fn pre_plan_26_settings_default_tutorial_completed() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            // JSON without tutorial_completed — should default to false.
            let json = r#"{"default_cmd":"claude","default_model":"","default_args":[],"default_cwd":null,"default_auto_grid":"3x3","notify_mode":"unfocused","terminal_cmd":"cmd.exe","terminal_args":[],"wizard_completed":true}"#;
            std::fs::write(&p, json).unwrap();
            let loaded = load().expect("load");
            assert_eq!(loaded.tutorial_completed, false);
        });
    }
}
