//! Integration test for the repos persistence pipeline. Mirrors `layout_pipeline.rs`.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::repos_state::{self, RepoEntry, RepoKind, RepoSource, ReposFile};

mod common;
use common::with_tmp_local_appdata;

#[test]
fn repos_round_trip_preserves_entries() {
    with_tmp_local_appdata(|| {
        let entry = RepoEntry {
            id: "u".to_string(),
            path: "C:\\x\\y".to_string(),
            name: "y".to_string(),
            kind: RepoKind::Git,
            added_at_ms: 1,
            source: RepoSource::Scan { root_id: "r".to_string() },
        };
        let f = ReposFile { entries: vec![entry.clone()] };
        repos_state::save(&f).expect("save");
        let loaded = repos_state::load().expect("load");
        assert_eq!(loaded.entries[0], entry);
    });
}

#[test]
fn repos_default_when_missing() {
    with_tmp_local_appdata(|| {
        let f = repos_state::load().expect("load");
        assert!(f.entries.is_empty());
    });
}
