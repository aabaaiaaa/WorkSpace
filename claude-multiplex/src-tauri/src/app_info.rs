//! Plan 11: surfaces app version + build SHA + build date to the frontend
//! for display in the Settings footer.

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct AppInfo {
    pub version: String,
    pub sha: String,
    pub build_date: String,
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        sha: env!("GIT_SHA").to_string(),
        build_date: env!("BUILD_DATE").to_string(),
    }
}

#[tauri::command]
pub fn get_log_dir() -> Result<String, String> {
    crate::paths::log_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| format!("log_dir: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_non_empty_strings() {
        let info = get_app_info();
        assert!(!info.version.is_empty(), "version was empty");
        assert!(!info.sha.is_empty(), "sha was empty");
        assert!(!info.build_date.is_empty(), "build_date was empty");
    }

    #[test]
    fn version_matches_cargo_pkg() {
        let info = get_app_info();
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
    }
}
