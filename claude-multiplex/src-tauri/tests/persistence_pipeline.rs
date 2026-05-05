//! Integration test: write → load → delete round trip via the persistence module.
//! Verifies the on-disk format survives unmodified (timestamp, args, env, etc.).

#![cfg(target_os = "windows")]

use claude_multiplex_lib::persistence::{self, PersistedSession};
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

fn sample(id: &str) -> PersistedSession {
    PersistedSession {
        session_id: id.to_string(),
        claude_session_id: Some("abc-123".to_string()),
        name: "test".to_string(),
        cwd: "C:\\test".to_string(),
        cmd: "cmd.exe".to_string(),
        args: vec!["/c".to_string(), "claude".to_string()],
        env: vec![("KEY".to_string(), "value".to_string())],
        last_event_at_ms: 1714820000000,
        state: "idle".to_string(),
    }
}

#[test]
fn round_trip_preserves_all_fields() {
    with_tmp_local_appdata(|| {
        let r = sample("session-A");
        persistence::write(&r).expect("write");
        let loaded = persistence::load_all().expect("load_all");
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0], r);
    });
}

#[test]
fn delete_removes_file() {
    with_tmp_local_appdata(|| {
        let r = sample("session-A");
        persistence::write(&r).expect("write");
        persistence::delete("session-A").expect("delete");
        let loaded = persistence::load_all().expect("load_all");
        assert!(loaded.is_empty(), "expected no records after delete");
    });
}

#[test]
fn load_all_returns_multiple_records_in_arbitrary_order() {
    with_tmp_local_appdata(|| {
        for id in &["a", "b", "c"] {
            persistence::write(&sample(id)).expect("write");
        }
        let mut loaded = persistence::load_all().expect("load_all");
        loaded.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        let ids: Vec<&str> = loaded.iter().map(|p| p.session_id.as_str()).collect();
        assert_eq!(ids, vec!["a", "b", "c"]);
    });
}
