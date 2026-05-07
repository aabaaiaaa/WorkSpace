//! Integration test: write LayoutState → load → assert preserved.
//! Verifies the snake_case enum serialization stays stable.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::layout_state::{self, LayoutMode, LayoutState};

mod common;
use common::with_tmp_local_appdata;

#[test]
fn fixed_with_assignments_round_trips() {
    with_tmp_local_appdata(|| {
        let s = LayoutState {
            mode: LayoutMode::Fixed2x2,
            assignments: vec![
                Some("session-a".to_string()),
                Some("session-b".to_string()),
                None,
                Some("session-d".to_string()),
            ],
            current_page: 1,
            hidden_sessions: vec![],
            sidebar_collapsed: false,
        };
        layout_state::save(&s).expect("save");
        let loaded = layout_state::load().expect("load");
        assert_eq!(loaded, s);
    });
}

#[test]
fn auto_mode_default() {
    with_tmp_local_appdata(|| {
        let loaded = layout_state::load().expect("load");
        assert_eq!(loaded.mode, LayoutMode::Auto);
        assert!(loaded.assignments.is_empty());
    });
}

#[test]
fn malformed_json_falls_back_to_default() {
    with_tmp_local_appdata(|| {
        let dir = std::env::var("LOCALAPPDATA").unwrap();
        let path = std::path::PathBuf::from(dir).join("ClaudeMultiplex").join("layout.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"garbage").unwrap();

        let loaded = layout_state::load().expect("load");
        assert_eq!(loaded, LayoutState::default());
    });
}
