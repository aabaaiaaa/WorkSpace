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

/// Returns true if `cmd` looks like Windows Terminal (`wt.exe`, with or
/// without an absolute path prefix; case-insensitive).
fn is_windows_terminal(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    lower == "wt.exe" || lower == "wt" || lower.ends_with("\\wt.exe") || lower.ends_with("/wt.exe")
}

/// If the cmd is Windows Terminal, ensure `-d <cwd>` is in the args list.
/// wt.exe forwards via IPC and doesn't respect its own process working
/// directory, so without explicit `-d` it opens the profile's
/// startingDirectory (typically the user home).
fn ensure_wt_starting_dir(cmd: &str, args: Vec<String>, cwd: &str) -> Vec<String> {
    if !is_windows_terminal(cmd) {
        return args;
    }
    if args.iter().any(|a| a == "-d" || a == "--startingDirectory") {
        return args;
    }
    let mut next = Vec::with_capacity(args.len() + 2);
    next.push("-d".to_string());
    next.push(cwd.to_string());
    next.extend(args);
    next
}

#[tauri::command]
pub fn open_terminal(path: String) -> Result<(), String> {
    if !std::path::Path::new(&path).exists() {
        return Err(format!("path does not exist: {path}"));
    }
    let s = crate::settings::load().map_err(|e| format!("load settings: {e}"))?;
    let resolved_args = substitute_cwd(&s.terminal_args, &path);
    let resolved_args = ensure_wt_starting_dir(&s.terminal_cmd, resolved_args, &path);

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
    #[test]
    fn wt_gets_dash_d_prepended_when_missing() {
        let args = vec![];
        let out = ensure_wt_starting_dir("wt.exe", args, "C:\\foo");
        assert_eq!(out, vec!["-d", "C:\\foo"]);
    }
    #[test]
    fn wt_keeps_existing_dash_d() {
        let args = vec!["-d".to_string(), "D:\\bar".to_string()];
        let out = ensure_wt_starting_dir("wt.exe", args.clone(), "C:\\foo");
        assert_eq!(out, args);
    }
    #[test]
    fn cmd_exe_does_not_get_dash_d() {
        let args = vec![];
        let out = ensure_wt_starting_dir("cmd.exe", args, "C:\\foo");
        assert_eq!(out, Vec::<String>::new());
    }
    #[test]
    fn pwsh_does_not_get_dash_d() {
        let args = vec![];
        let out = ensure_wt_starting_dir("pwsh.exe", args, "C:\\foo");
        assert_eq!(out, Vec::<String>::new());
    }
    #[test]
    fn detects_wt_with_absolute_path() {
        assert!(is_windows_terminal("C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_x.y\\wt.exe"));
        assert!(!is_windows_terminal("C:\\Program Files\\PowerShell\\7\\pwsh.exe"));
    }
}

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_terminal_spawn_for_test() -> Option<TerminalSpawn> {
    LAST_SPAWN.lock().unwrap().clone()
}
