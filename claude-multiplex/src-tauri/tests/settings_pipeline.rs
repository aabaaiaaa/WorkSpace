//! Integration test: write Settings → load → assert all fields preserved.
//! Verifies serde defaults apply when JSON omits a field.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::settings::{self, Settings};

mod common;
use common::with_tmp_local_appdata;

#[test]
fn round_trip_preserves_all_fields() {
    with_tmp_local_appdata(|| {
        let s = Settings {
            default_cmd: "fake-claude.exe".to_string(),
            default_model: "sonnet".to_string(),
            default_effort: "medium".to_string(),
            default_args: vec!["--verbose".to_string(), "--no-color".to_string()],
            default_cwd: Some("C:\\Users\\test\\repos".to_string()),
            default_auto_grid: "2x2".to_string(),
            notify_mode: "always".to_string(),
            terminal_cmd: "cmd.exe".to_string(),
            terminal_args: vec![],
            wizard_completed: false,
            tutorial_completed: false,
        };
        settings::save(&s).expect("save");
        let loaded = settings::load().expect("load");
        assert_eq!(loaded, s);
    });
}

#[test]
fn missing_default_cmd_falls_back_to_claude() {
    with_tmp_local_appdata(|| {
        // Write a JSON that omits default_cmd entirely.
        let dir = std::env::var("LOCALAPPDATA").unwrap();
        let path = std::path::PathBuf::from(dir).join("ClaudeMultiplex").join("settings.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"default_model": "opus"}"#).unwrap();

        let loaded = settings::load().expect("load");
        assert_eq!(loaded.default_cmd, "claude");
        assert_eq!(loaded.default_model, "opus");
        assert_eq!(loaded.default_args, Vec::<String>::new());
        assert_eq!(loaded.default_cwd, None);
        assert_eq!(loaded.default_auto_grid, "3x3");
    });
}
