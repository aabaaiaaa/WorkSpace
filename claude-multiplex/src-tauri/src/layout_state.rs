//! Layout state persistence at `%LOCALAPPDATA%/ClaudeMultiplex/layout.json`.
//! Stores the current layout mode (Auto / Fixed1x2 / Fixed2x2 / Fixed3x3)
//! and per-slot session assignments for Fixed modes. Auto mode ignores
//! assignments at runtime but the field still serializes (for round-trip
//! when the user toggles back to Fixed).
//!
//! Written debounced (250ms) on every change from the frontend. Atomic-rename
//! via paths::atomic_write.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
pub enum LayoutMode {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "fixed_1x2")]
    Fixed1x2,
    #[serde(rename = "fixed_2x2")]
    Fixed2x2,
    #[serde(rename = "fixed_3x3")]
    Fixed3x3,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct LayoutState {
    pub mode: LayoutMode,
    #[serde(default)]
    pub assignments: Vec<Option<String>>,
    #[serde(rename = "currentPage", default)]
    pub current_page: u32,
    #[serde(rename = "hiddenSessions", default)]
    pub hidden_sessions: Vec<String>,
    #[serde(rename = "sidebarCollapsed", default)]
    pub sidebar_collapsed: bool,
}

impl Default for LayoutState {
    fn default() -> Self {
        Self {
            mode: LayoutMode::Auto,
            assignments: Vec::new(),
            current_page: 0,
            hidden_sessions: Vec::new(),
            sidebar_collapsed: false,
        }
    }
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("layout.json"))
}

pub fn load() -> Result<LayoutState> {
    let p = path()?;
    if !p.exists() {
        return Ok(LayoutState::default());
    }
    let bytes = std::fs::read(&p)?;
    match serde_json::from_slice::<LayoutState>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "layout.json malformed; using defaults");
            Ok(LayoutState::default())
        }
    }
}

pub fn save(state: &LayoutState) -> Result<()> {
    let p = path()?;
    let json = serde_json::to_string_pretty(state)?;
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
            assert_eq!(s.mode, LayoutMode::Auto);
            assert!(s.assignments.is_empty());
            assert_eq!(s.current_page, 0);
        });
    }

    #[test]
    fn save_then_load_round_trips_fixed_with_assignments() {
        with_tmp_local_appdata(|| {
            let s = LayoutState {
                mode: LayoutMode::Fixed2x2,
                assignments: vec![
                    Some("session-a".to_string()),
                    None,
                    Some("session-c".to_string()),
                    None,
                ],
                current_page: 2,
                hidden_sessions: vec![],
                sidebar_collapsed: false,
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
            assert_eq!(s, LayoutState::default());
        });
    }

    #[test]
    fn layout_mode_serializes_underscore_form() {
        let s = LayoutState {
            mode: LayoutMode::Fixed2x2,
            assignments: vec![],
            current_page: 0,
            hidden_sessions: vec![],
            sidebar_collapsed: false,
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"fixed_2x2\""),
            "expected fixed_2x2 in JSON (must match frontend LayoutMode literal): {}", json);
    }

    #[test]
    fn hidden_sessions_round_trips() {
        with_tmp_local_appdata(|| {
            let s = LayoutState {
                mode: LayoutMode::Auto,
                assignments: vec![Some("a".to_string())],
                current_page: 0,
                hidden_sessions: vec!["a".to_string(), "b".to_string()],
                sidebar_collapsed: false,
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.hidden_sessions, vec!["a".to_string(), "b".to_string()]);
        });
    }

    #[test]
    fn pre_plan_10_layout_loads_with_empty_hidden_sessions() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let pre_plan_10 = r#"{"mode":"auto","assignments":[],"currentPage":0}"#;
            std::fs::write(&p, pre_plan_10).unwrap();
            let s = load().expect("load");
            assert!(s.hidden_sessions.is_empty());
        });
    }

    #[test]
    fn sidebar_collapsed_round_trips() {
        with_tmp_local_appdata(|| {
            let mut s = LayoutState::default();
            s.sidebar_collapsed = true;
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.sidebar_collapsed, true);
        });
    }

    #[test]
    fn pre_plan_11_layout_defaults_sidebar_expanded() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let json = r#"{"mode":"auto","assignments":[],"currentPage":0,"hiddenSessions":[]}"#;
            std::fs::write(&p, json).unwrap();
            let loaded = load().expect("load");
            assert_eq!(loaded.sidebar_collapsed, false);
        });
    }
}
