//! Repo entry persistence at `%LOCALAPPDATA%/ClaudeMultiplex/repos.json`.
//! Stores the unified list of folders the user has either scan-discovered or
//! manually added. Each entry is independent of the scan_roots that produced
//! it — manually-added entries are never touched by re-scans.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RepoKind {
    Git,
    Folder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum RepoSource {
    Manual,
    Scan { root_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoEntry {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: RepoKind,
    #[serde(rename = "addedAtMs")]
    pub added_at_ms: i64,
    pub source: RepoSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ReposFile {
    #[serde(default)]
    pub entries: Vec<RepoEntry>,
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("repos.json"))
}

pub fn load() -> Result<ReposFile> {
    let p = path()?;
    if !p.exists() {
        return Ok(ReposFile::default());
    }
    let bytes = std::fs::read(&p)?;
    let mut state: ReposFile = match serde_json::from_slice::<ReposFile>(&bytes) {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "repos.json malformed; using empty list");
            return Ok(ReposFile::default());
        }
    };
    // Plan 10: one-pass `\\?\` prefix migration. Drive-letter extended-length
    // paths are stripped so cmd.exe can use them as cwd. UNC paths are left.
    let mut dirty = false;
    for entry in state.entries.iter_mut() {
        let stripped = crate::repos::strip_extended_prefix(std::path::Path::new(&entry.path));
        let stripped_str = stripped.to_string_lossy().to_string();
        if stripped_str != entry.path {
            entry.path = stripped_str;
            dirty = true;
        }
    }
    if dirty {
        save(&state)?;
    }
    Ok(state)
}

pub fn save(state: &ReposFile) -> Result<()> {
    let p = path()?;
    let json = serde_json::to_string_pretty(state)?;
    crate::paths::atomic_write(&p, json.as_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    fn sample_entry() -> RepoEntry {
        RepoEntry {
            id: "a-uuid".to_string(),
            path: "C:\\source\\repos\\foo".to_string(),
            name: "foo".to_string(),
            kind: RepoKind::Git,
            added_at_ms: 1700000000000,
            source: RepoSource::Manual,
        }
    }

    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert!(s.entries.is_empty());
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = ReposFile { entries: vec![sample_entry()] };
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
            assert_eq!(s, ReposFile::default());
        });
    }

    #[test]
    fn scan_source_round_trips_with_root_id() {
        with_tmp_local_appdata(|| {
            let mut e = sample_entry();
            e.source = RepoSource::Scan { root_id: "root-uuid".to_string() };
            let s = ReposFile { entries: vec![e.clone()] };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.entries[0].source, RepoSource::Scan { root_id: "root-uuid".to_string() });
        });
    }

    #[test]
    fn load_strips_extended_prefix_and_writes_back() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let dirty_json = r#"{"entries":[{"id":"u","path":"\\\\?\\C:\\foo","name":"foo","kind":"git","addedAtMs":0,"source":{"type":"manual"}}]}"#;
            std::fs::write(&p, dirty_json).unwrap();

            let s = load().expect("load");
            assert_eq!(s.entries[0].path, "C:\\foo");

            let after = std::fs::read_to_string(&p).unwrap();
            assert!(!after.contains(r"\\?\"), "expected disk to be rewritten without \\\\?\\, got: {}", after);

            let mtime1 = std::fs::metadata(&p).unwrap().modified().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
            let _ = load().expect("load again");
            let mtime2 = std::fs::metadata(&p).unwrap().modified().unwrap();
            assert_eq!(mtime1, mtime2, "second load should not rewrite the file");
        });
    }

    #[test]
    fn load_keeps_unc_extended_prefix() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let json = r#"{"entries":[{"id":"u","path":"\\\\?\\UNC\\server\\share\\foo","name":"foo","kind":"folder","addedAtMs":0,"source":{"type":"manual"}}]}"#;
            std::fs::write(&p, json).unwrap();

            let s = load().expect("load");
            assert_eq!(s.entries[0].path, r"\\?\UNC\server\share\foo");
        });
    }
}
