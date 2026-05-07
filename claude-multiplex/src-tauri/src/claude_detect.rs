//! Plan 11: setup-wizard step 2 — detect a working `claude` CLI.

use serde::Serialize;
use std::process::Command;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct ClaudeDetection {
    pub found: bool,
    pub version: Option<String>,
    pub path: Option<String>,
}

/// Parses `claude --version` stdout. The CLI prints e.g.
/// "Claude Code v2.1.132" or "claude version 1.0.0". Tolerates either.
pub fn parse_version(stdout: &str) -> Option<String> {
    let line = stdout.lines().next()?.trim();
    // Find a `v?<digits>.<digits>...` token.
    for token in line.split_whitespace() {
        let stripped = token.trim_start_matches('v');
        let mut chars = stripped.chars();
        let first = chars.next()?;
        if first.is_ascii_digit()
            && stripped.chars().all(|c| c.is_ascii_digit() || c == '.')
            && stripped.contains('.')
        {
            return Some(stripped.to_string());
        }
    }
    None
}

#[tauri::command]
pub fn detect_claude_cli() -> ClaudeDetection {
    let output = Command::new("claude").arg("--version").output();
    match output {
        Ok(o) if o.status.success() => {
            let stdout = String::from_utf8_lossy(&o.stdout);
            let version = parse_version(&stdout);
            // Best-effort path resolution via `where claude` on Windows.
            let path = Command::new("where")
                .arg("claude")
                .output()
                .ok()
                .and_then(|o| if o.status.success() { Some(o) } else { None })
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .and_then(|s| s.lines().next().map(|l| l.trim().to_string()));
            ClaudeDetection { found: true, version, path }
        }
        _ => ClaudeDetection { found: false, version: None, path: None },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_code_v_prefix() {
        assert_eq!(parse_version("Claude Code v2.1.132\n"), Some("2.1.132".to_string()));
    }

    #[test]
    fn parses_bare_version() {
        assert_eq!(parse_version("claude version 1.0.0\n"), Some("1.0.0".to_string()));
    }

    #[test]
    fn returns_none_on_garbage() {
        assert_eq!(parse_version("hello world"), None);
        assert_eq!(parse_version(""), None);
    }

    #[test]
    fn ignores_trailing_lines() {
        assert_eq!(
            parse_version("Claude Code v2.1.132\nadditional info\n"),
            Some("2.1.132".to_string()),
        );
    }
}
