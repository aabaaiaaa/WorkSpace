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

/// Test-only override state: `None` = no override, `Some(false)` = force not-found,
/// `Some(true)` = force found. Set via `_force_claude_detection_for_test`.
#[cfg(feature = "test-utils")]
static TEST_OVERRIDE: std::sync::atomic::AtomicI8 = std::sync::atomic::AtomicI8::new(-1);

/// Set the detection override used by tests. Pass `None` to clear the override.
/// Only compiled with the `test-utils` feature.
#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _force_claude_detection_for_test(found: Option<bool>) {
    use std::sync::atomic::Ordering;
    match found {
        None => TEST_OVERRIDE.store(-1, Ordering::SeqCst),
        Some(true) => TEST_OVERRIDE.store(1, Ordering::SeqCst),
        Some(false) => TEST_OVERRIDE.store(0, Ordering::SeqCst),
    }
}

#[tauri::command]
pub fn detect_claude_cli() -> ClaudeDetection {
    #[cfg(feature = "test-utils")]
    {
        use std::sync::atomic::Ordering;
        match TEST_OVERRIDE.load(Ordering::SeqCst) {
            0 => return ClaudeDetection { found: false, version: None, path: None },
            1 => return ClaudeDetection { found: true, version: Some("test".to_string()), path: None },
            _ => {} // -1: no override, fall through to real detection
        }
        // Env-var fallback (for when tests set the env directly on the process).
        if std::env::var("CMX_TEST_FORCE_CLAUDE_NOT_FOUND").is_ok() {
            return ClaudeDetection { found: false, version: None, path: None };
        }
    }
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
