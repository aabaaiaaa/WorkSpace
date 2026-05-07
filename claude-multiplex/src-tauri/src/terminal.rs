//! Plan 11: per-repo "Open terminal here" command.

use std::process::Command;

#[cfg(feature = "test-utils")]
use std::sync::Mutex;

#[cfg(feature = "test-utils")]
static LAST_SPAWN: Mutex<Option<TerminalSpawn>> = Mutex::new(None);

#[cfg(feature = "test-utils")]
#[derive(Debug, Clone, serde::Serialize)]
pub struct TerminalSpawn {
    pub cmd: String,
    pub args: Vec<String>,
    pub cwd: String,
}

#[tauri::command]
pub fn open_terminal(path: String) -> Result<(), String> {
    if !std::path::Path::new(&path).exists() {
        return Err(format!("path does not exist: {path}"));
    }
    let s = crate::settings::load().map_err(|e| format!("load settings: {e}"))?;

    #[cfg(feature = "test-utils")]
    {
        *LAST_SPAWN.lock().unwrap() = Some(TerminalSpawn {
            cmd: s.terminal_cmd.clone(),
            args: s.terminal_args.clone(),
            cwd: path.clone(),
        });
        // Don't actually spawn in test builds — flake risk.
        return Ok(());
    }

    #[cfg(not(feature = "test-utils"))]
    {
        let mut cmd = Command::new(&s.terminal_cmd);
        cmd.args(&s.terminal_args).current_dir(&path);
        cmd.spawn().map_err(|e| format!("spawn failed: {e}"))?;
        Ok(())
    }
}

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_terminal_spawn_for_test() -> Option<TerminalSpawn> {
    LAST_SPAWN.lock().unwrap().clone()
}
