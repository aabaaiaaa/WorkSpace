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

/// Substitute literal `.` and `{cwd}` tokens in `args` with `cwd`. Lets
/// users configure wt.exe with `-d .` or `-d {cwd}` and have Windows Terminal
/// open at the right path even though wt.exe forwards via IPC and ignores
/// its own process working directory.
fn substitute_cwd(args: &[String], cwd: &str) -> Vec<String> {
    args.iter()
        .map(|a| {
            if a == "." || a == "{cwd}" {
                cwd.to_string()
            } else {
                a.replace("{cwd}", cwd)
            }
        })
        .collect()
}

#[tauri::command]
pub fn open_terminal(path: String) -> Result<(), String> {
    if !std::path::Path::new(&path).exists() {
        return Err(format!("path does not exist: {path}"));
    }
    let s = crate::settings::load().map_err(|e| format!("load settings: {e}"))?;
    let resolved_args = substitute_cwd(&s.terminal_args, &path);

    #[cfg(feature = "test-utils")]
    {
        *LAST_SPAWN.lock().unwrap() = Some(TerminalSpawn {
            cmd: s.terminal_cmd.clone(),
            args: resolved_args.clone(),
            cwd: path.clone(),
        });
        // Don't actually spawn in test builds — flake risk.
        return Ok(());
    }

    #[cfg(not(feature = "test-utils"))]
    {
        let mut cmd = Command::new(&s.terminal_cmd);
        cmd.args(&resolved_args).current_dir(&path);
        cmd.spawn().map_err(|e| format!("spawn failed: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn substitute_dot_with_cwd() {
        let args = vec!["-d".to_string(), ".".to_string()];
        assert_eq!(substitute_cwd(&args, "C:\\foo"), vec!["-d", "C:\\foo"]);
    }
    #[test]
    fn substitute_token_with_cwd() {
        let args = vec!["--cwd".to_string(), "{cwd}/sub".to_string()];
        assert_eq!(substitute_cwd(&args, "C:\\foo"), vec!["--cwd", "C:\\foo/sub"]);
    }
    #[test]
    fn passthrough_unrelated_args() {
        let args = vec!["--no-color".to_string()];
        assert_eq!(substitute_cwd(&args, "C:\\foo"), vec!["--no-color"]);
    }
}

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_terminal_spawn_for_test() -> Option<TerminalSpawn> {
    LAST_SPAWN.lock().unwrap().clone()
}
