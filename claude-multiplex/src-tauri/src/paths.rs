use anyhow::{anyhow, Result};
use std::path::PathBuf;

/// Returns %LOCALAPPDATA%\ClaudeMultiplex (creating it if needed).
pub fn local_app_dir() -> Result<PathBuf> {
    let base = dirs::data_local_dir()
        .ok_or_else(|| anyhow!("could not resolve %LOCALAPPDATA%"))?;
    let path = base.join("ClaudeMultiplex");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_app_dir_creates_directory() {
        let path = local_app_dir().expect("resolves");
        assert!(path.is_dir(), "expected directory: {}", path.display());
        assert!(path.ends_with("ClaudeMultiplex"));
    }
}
