//! Integration test: persistence + resume args construction.
//!
//! Drops a JSON record on disk → calls persistence::load_all → asserts the
//! returned record has the expected fields, including claude_session_id
//! that would be appended as `--resume <id>` by the resume_session command.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::persistence::{self, PersistedSession};

mod common;
use common::with_tmp_local_appdata;

#[test]
fn load_all_returns_record_with_claude_session_id_for_resume() {
    with_tmp_local_appdata(|| {
        let r = PersistedSession {
            session_id: "uuid-1".to_string(),
            claude_session_id: Some("claude-uuid-abc".to_string()),
            name: "my-repo".to_string(),
            cwd: "C:\\repo".to_string(),
            cmd: "cmd.exe".to_string(),
            args: vec!["/c".to_string(), "claude".to_string(), "--model".to_string(), "opus".to_string()],
            env: vec![],
            last_event_at_ms: 1714820000000,
            state: "idle".to_string(),
        };
        persistence::write(&r).expect("write");

        let loaded = persistence::load_all().expect("load_all");
        assert_eq!(loaded.len(), 1);
        let p = &loaded[0];
        assert_eq!(p.session_id, "uuid-1");
        assert_eq!(p.claude_session_id.as_deref(), Some("claude-uuid-abc"));

        // Construct resume args as resume_session would.
        let mut resume_args = p.args.clone();
        if let Some(id) = p.claude_session_id.as_ref() {
            resume_args.push("--resume".to_string());
            resume_args.push(id.clone());
        }
        assert_eq!(
            resume_args,
            vec!["/c", "claude", "--model", "opus", "--resume", "claude-uuid-abc"]
        );
    });
}

#[test]
fn no_claude_session_id_skips_resume_flag() {
    with_tmp_local_appdata(|| {
        let r = PersistedSession {
            session_id: "uuid-2".to_string(),
            claude_session_id: None,
            name: "fresh".to_string(),
            cwd: ".".to_string(),
            cmd: "cmd.exe".to_string(),
            args: vec!["/c".to_string(), "claude".to_string()],
            env: vec![],
            last_event_at_ms: 0,
            state: "spawning".to_string(),
        };
        persistence::write(&r).expect("write");

        let loaded = persistence::load_all().expect("load_all");
        let p = &loaded[0];

        // No claude_session_id → resume args = original args verbatim.
        let mut resume_args = p.args.clone();
        if let Some(id) = p.claude_session_id.as_ref() {
            resume_args.push("--resume".to_string());
            resume_args.push(id.clone());
        }
        assert_eq!(resume_args, vec!["/c", "claude"]);
    });
}
