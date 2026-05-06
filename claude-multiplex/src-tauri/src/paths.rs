use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Returns %LOCALAPPDATA%\ClaudeMultiplex (creating it if needed).
///
/// Prefers the `LOCALAPPDATA` environment variable so tests can override it
/// with a tempdir without touching the user's real app-data directory.
pub fn local_app_dir() -> Result<PathBuf> {
    let base = if let Ok(val) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(val)
    } else {
        dirs::data_local_dir()
            .ok_or_else(|| anyhow!("could not resolve %LOCALAPPDATA%"))?
    };
    let path = base.join("ClaudeMultiplex");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RuntimeJson {
    pub port: u16,
    pub token: String,
}

pub fn runtime_json_path() -> Result<PathBuf> {
    Ok(local_app_dir()?.join("runtime.json"))
}

/// Atomic file write via temp-file + rename. Avoids partial-write corruption
/// if the process crashes mid-write. Used by both settings_patcher and
/// persistence (Plan 5) to update files that are read by other processes
/// (claude.exe reads ~/.claude/settings.json; we read sessions/*.json on
/// startup).
pub fn atomic_write(path: &Path, contents: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or_else(|| anyhow::anyhow!("no parent dir"))?;
    let tmp = parent.join(format!(".{}.tmp", path.file_name().unwrap().to_string_lossy()));
    std::fs::write(&tmp, contents)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Returns %LOCALAPPDATA%\ClaudeMultiplex\logs (creating it if needed).
pub fn log_dir() -> Result<PathBuf> {
    let path = local_app_dir()?.join("logs");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

/// Returns %LOCALAPPDATA%\ClaudeMultiplex\sessions (creating it if needed).
pub fn persistence_dir() -> Result<PathBuf> {
    let path = local_app_dir()?.join("sessions");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

pub fn write_runtime_json(rt: &RuntimeJson) -> Result<()> {
    let path = runtime_json_path()?;
    let json = serde_json::to_string(rt)?;
    std::fs::write(&path, json)?;
    Ok(())
}

pub fn read_runtime_json() -> Result<RuntimeJson> {
    let path = runtime_json_path()?;
    let bytes = std::fs::read(&path)?;
    Ok(serde_json::from_slice(&bytes)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn local_app_dir_creates_directory() {
        with_tmp_local_appdata(|| {
            let path = local_app_dir().expect("resolves");
            assert!(path.is_dir(), "expected directory: {}", path.display());
            assert!(path.ends_with("ClaudeMultiplex"));
        });
    }

    #[test]
    fn runtime_json_round_trips() {
        with_tmp_local_appdata(|| {
            let rt = RuntimeJson { port: 51234, token: "abc123".into() };
            write_runtime_json(&rt).expect("write");
            let read = read_runtime_json().expect("read");
            assert_eq!(read.port, 51234);
            assert_eq!(read.token, "abc123");
        });
    }

    #[test]
    fn log_dir_creates_logs_subdirectory() {
        with_tmp_local_appdata(|| {
            let path = log_dir().expect("resolves");
            assert!(path.is_dir(), "expected directory: {}", path.display());
            assert!(path.ends_with("logs"));
        });
    }

    #[test]
    fn persistence_dir_creates_sessions_subdirectory() {
        with_tmp_local_appdata(|| {
            let path = persistence_dir().expect("resolves");
            assert!(path.is_dir(), "expected directory: {}", path.display());
            assert!(path.ends_with("sessions"));
        });
    }
}
