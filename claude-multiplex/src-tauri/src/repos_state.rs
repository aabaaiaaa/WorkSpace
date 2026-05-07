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
    match serde_json::from_slice::<ReposFile>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "repos.json malformed; using empty list");
            Ok(ReposFile::default())
        }
    }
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
}
