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
}

impl Default for LayoutState {
    fn default() -> Self {
        Self { mode: LayoutMode::Auto, assignments: Vec::new() }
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
            assert_eq!(s.mode, LayoutMode::Auto);
            assert!(s.assignments.is_empty());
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
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"fixed_2x2\""),
            "expected fixed_2x2 in JSON (must match frontend LayoutMode literal): {}", json);
    }
}
