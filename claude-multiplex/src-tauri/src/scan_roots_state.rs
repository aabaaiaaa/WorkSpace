//! Scan-root persistence at `%LOCALAPPDATA%/ClaudeMultiplex/scan_roots.json`.
//! Each ScanRoot is a folder the user has scanned for git repos at least once.
//! Recorded so the Settings UI can show them and offer a Refresh-all action.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScanRoot {
    pub id: String,
    pub path: String,
    #[serde(rename = "lastScannedAtMs")]
    pub last_scanned_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ScanRootsFile {
    #[serde(default)]
    pub roots: Vec<ScanRoot>,
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("scan_roots.json"))
}

pub fn load() -> Result<ScanRootsFile> {
    let p = path()?;
    if !p.exists() {
        return Ok(ScanRootsFile::default());
    }
    let bytes = std::fs::read(&p)?;
    match serde_json::from_slice::<ScanRootsFile>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "scan_roots.json malformed; using empty list");
            Ok(ScanRootsFile::default())
        }
    }
}

pub fn save(state: &ScanRootsFile) -> Result<()> {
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
            assert!(s.roots.is_empty());
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = ScanRootsFile {
                roots: vec![ScanRoot {
                    id: "r-uuid".to_string(),
                    path: "C:\\source".to_string(),
                    last_scanned_at_ms: 1700000000000,
                }],
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }
}
