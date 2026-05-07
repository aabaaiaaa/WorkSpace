//! Panel resize state at `%LOCALAPPDATA%/ClaudeMultiplex/panel_state.json`.
//! Stores sidebar width (px) and the vertical split between Repos and Sessions
//! panels (0..1 ratio). Written debounced (250 ms) on every drag end.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PanelState {
    #[serde(rename = "sidebarWidthPx", default = "default_sidebar_width")]
    pub sidebar_width_px: u32,
    #[serde(rename = "repoPanelRatio", default = "default_repo_panel_ratio")]
    pub repo_panel_ratio: f64,
}

fn default_sidebar_width() -> u32 { 250 }
fn default_repo_panel_ratio() -> f64 { 0.6 }

impl Default for PanelState {
    fn default() -> Self {
        Self {
            sidebar_width_px: default_sidebar_width(),
            repo_panel_ratio: default_repo_panel_ratio(),
        }
    }
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("panel_state.json"))
}

pub fn load() -> Result<PanelState> {
    let p = path()?;
    if !p.exists() {
        return Ok(PanelState::default());
    }
    let bytes = std::fs::read(&p)?;
    match serde_json::from_slice::<PanelState>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "panel_state.json malformed; using defaults");
            Ok(PanelState::default())
        }
    }
}

pub fn save(state: &PanelState) -> Result<()> {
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
            assert_eq!(s.sidebar_width_px, 250);
            assert!((s.repo_panel_ratio - 0.6).abs() < 1e-9);
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = PanelState { sidebar_width_px: 320, repo_panel_ratio: 0.45 };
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
            std::fs::write(&p, b"{nope").unwrap();
            let s = load().expect("load");
            assert_eq!(s, PanelState::default());
        });
    }
}
