//! Per-session JSON persistence. One file per session at
//! `%LOCALAPPDATA%/ClaudeMultiplex/sessions/<session_id>.json`. Continuous
//! writes on every state transition (driven by dispatch_event). Files are
//! deleted when a session enters Closed/Error state, and when a Resumable
//! row is closed via the ✕ button. On app start, load_all() reads every
//! file and the caller hydrates the in-memory store with state=Resumable.
//!
//! Atomic-rename via paths::atomic_write to avoid partial-write corruption
//! if the process crashes mid-write.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Wire format on disk. The state field is the last-known state at write
/// time; on load every record is treated as Resumable regardless.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct PersistedSession {
    pub session_id: String,
    pub claude_session_id: Option<String>,
    pub name: String,
    pub cwd: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub last_event_at_ms: i64,
    pub state: String,
}

fn file_path(session_id: &str) -> Result<PathBuf> {
    Ok(crate::paths::persistence_dir()?.join(format!("{session_id}.json")))
}

/// Atomically write a PersistedSession to disk. Caller is responsible for
/// constructing the PersistedSession from a SessionRecord.
pub fn write(record: &PersistedSession) -> Result<()> {
    let path = file_path(&record.session_id)?;
    let json = serde_json::to_string_pretty(record)?;
    crate::paths::atomic_write(&path, json.as_bytes())?;
    Ok(())
}

/// Idempotent delete — removes the JSON file. No error if absent.
pub fn delete(session_id: &str) -> Result<()> {
    let path = file_path(session_id)?;
    match std::fs::remove_file(&path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e).with_context(|| format!("delete {}", path.display())),
    }
}

/// Read every *.json in the persistence dir. Malformed files are logged
/// via tracing::warn and skipped. Returns Err only on unrecoverable
/// filesystem errors (e.g., dir read failed).
pub fn load_all() -> Result<Vec<PersistedSession>> {
    let dir = crate::paths::persistence_dir()?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().map(|e| e != "json").unwrap_or(true) {
            continue;
        }
        match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<PersistedSession>(&bytes) {
                Ok(p) => out.push(p),
                Err(e) => {
                    tracing::warn!(path = %path.display(), error = ?e, "skipping malformed persistence file");
                }
            },
            Err(e) => {
                tracing::warn!(path = %path.display(), error = ?e, "failed to read persistence file");
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample_record(id: &str) -> PersistedSession {
        PersistedSession {
            session_id: id.to_string(),
            claude_session_id: Some("claude-uuid".to_string()),
            name: "test-session".to_string(),
            cwd: "C:\\test".to_string(),
            cmd: "cmd.exe".to_string(),
            args: vec!["/c".to_string(), "claude".to_string()],
            env: vec![("KEY".to_string(), "VALUE".to_string())],
            last_event_at_ms: 1714820000000,
            state: "idle".to_string(),
        }
    }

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
    fn write_then_load_round_trip() {
        with_tmp_local_appdata(|| {
            let r = sample_record("abc-123");
            write(&r).expect("write");
            let all = load_all().expect("load_all");
            assert_eq!(all.len(), 1);
            assert_eq!(all[0], r);
        });
    }

    #[test]
    fn delete_is_idempotent() {
        with_tmp_local_appdata(|| {
            let r = sample_record("abc-123");
            write(&r).expect("write");
            delete("abc-123").expect("first delete");
            delete("abc-123").expect("second delete (no error)");
            let all = load_all().expect("load_all");
            assert_eq!(all.len(), 0);
        });
    }

    #[test]
    fn load_all_skips_malformed_files() {
        with_tmp_local_appdata(|| {
            let r = sample_record("good");
            write(&r).expect("write");
            // Drop a malformed JSON in the same dir.
            let dir = crate::paths::persistence_dir().unwrap();
            std::fs::write(dir.join("bad.json"), b"{not json").expect("write bad");
            let all = load_all().expect("load_all");
            assert_eq!(all.len(), 1);
            assert_eq!(all[0].session_id, "good");
        });
    }
}
