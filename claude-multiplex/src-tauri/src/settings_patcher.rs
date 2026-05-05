use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::path::Path;

pub const HOOK_EVENTS: &[&str] = &[
    "Stop",
    "UserPromptSubmit",
    "Notification",
    "PostToolUse",
    "SessionStart",
    "SessionEnd",
];

#[derive(Debug, PartialEq, Eq)]
pub enum HookHealth {
    Healthy,
    Missing,
    Drifted { details: Vec<String> },
}

fn expected_command(helper_path: &Path, event: &str) -> String {
    // Strip Windows extended-length prefix (`\\?\`) and convert backslashes to forward
    // slashes. Quote the path so spaces are tolerated. This matches the form used by
    // other tools (e.g., GitKrakenCLI) and survives invocation through bash, cmd, and
    // PowerShell — claude.exe routes hook commands through bash, which strips
    // unescaped backslashes as undefined escape sequences.
    let raw = helper_path.display().to_string();
    let no_prefix = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let forward = no_prefix.replace('\\', "/");
    format!("\"{}\" {}", forward, event)
}

fn ensure_within_home(target: &Path, home: &Path) -> Result<()> {
    let canonical = std::fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let home_canon = std::fs::canonicalize(home)?;
    if !canonical.starts_with(&home_canon) {
        return Err(anyhow!(
            "settings target {} is outside home ({})",
            canonical.display(),
            home_canon.display()
        ));
    }
    Ok(())
}

fn read_json(path: &Path) -> Result<Value> {
    let bytes = std::fs::read(path).with_context(|| format!("read {}", path.display()))?;
    let v: Value = serde_json::from_slice(&bytes)
        .with_context(|| format!("parse {} as JSON", path.display()))?;
    Ok(v)
}

fn atomic_write(path: &Path, contents: &str) -> Result<()> {
    let parent = path.parent().ok_or_else(|| anyhow!("no parent dir"))?;
    let tmp = parent.join(format!(".{}.tmp", path.file_name().unwrap().to_string_lossy()));
    std::fs::write(&tmp, contents)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

pub fn install(settings_path: &Path, helper_path: &Path, home_dir: &Path) -> Result<()> {
    ensure_within_home(settings_path, home_dir)?;
    let mut value = if settings_path.exists() {
        read_json(settings_path)?
    } else {
        json!({})
    };

    // Ensure /hooks exists as an object.
    if !value.is_object() {
        return Err(anyhow!("settings.json root is not an object"));
    }
    if value.get("hooks").is_none() {
        value
            .as_object_mut()
            .unwrap()
            .insert("hooks".to_string(), json!({}));
    }
    if !value
        .pointer("/hooks")
        .map(|v| v.is_object())
        .unwrap_or(false)
    {
        return Err(anyhow!("settings.json /hooks is not an object"));
    }

    for event in HOOK_EVENTS {
        let cmd = expected_command(helper_path, event);
        let our_entry = json!({ "matcher": "", "hooks": [{ "type": "command", "command": cmd }] });

        let event_pointer = format!("/hooks/{event}");
        if value.pointer(&event_pointer).is_none() {
            // Create empty array under /hooks/<event>.
            value
                .pointer_mut("/hooks")
                .and_then(|h| h.as_object_mut())
                .unwrap()
                .insert((*event).to_string(), json!([]));
        }
        let arr = value
            .pointer_mut(&event_pointer)
            .and_then(|v| v.as_array_mut())
            .ok_or_else(|| anyhow!("settings.json /hooks/{event} is not an array"))?;
        arr.retain(|e| !is_ours(e));
        arr.push(our_entry);
    }

    atomic_write(settings_path, &serde_json::to_string_pretty(&value)?)?;
    Ok(())
}

pub fn uninstall(settings_path: &Path, home_dir: &Path) -> Result<()> {
    ensure_within_home(settings_path, home_dir)?;
    if !settings_path.exists() {
        return Ok(());
    }
    let mut value = read_json(settings_path)?;
    let Some(hooks) = value
        .as_object_mut()
        .and_then(|o| o.get_mut("hooks"))
        .and_then(|h| h.as_object_mut())
    else {
        return Ok(());
    };

    for event in HOOK_EVENTS {
        if let Some(arr) = hooks.get_mut(*event).and_then(|v| v.as_array_mut()) {
            arr.retain(|entry| !is_ours(entry));
            if arr.is_empty() {
                hooks.remove(*event);
            }
        }
    }
    atomic_write(settings_path, &serde_json::to_string_pretty(&value)?)?;
    Ok(())
}

pub fn verify(settings_path: &Path, helper_path: &Path) -> Result<HookHealth> {
    if !settings_path.exists() {
        return Ok(HookHealth::Missing);
    }
    let value = read_json(settings_path)?;
    let Some(hooks) = value.get("hooks").and_then(|h| h.as_object()) else {
        return Ok(HookHealth::Missing);
    };

    let mut missing = Vec::new();
    let mut drifted = Vec::new();
    for event in HOOK_EVENTS {
        let expected_cmd = expected_command(helper_path, event);
        match hooks.get(*event).and_then(|v| v.as_array()) {
            Some(arr) => {
                let any_ours = arr.iter().any(is_ours);
                let any_correct = arr.iter().any(|entry| matches_command(entry, &expected_cmd));
                if !any_ours {
                    missing.push((*event).to_string());
                } else if !any_correct {
                    drifted.push((*event).to_string());
                }
            }
            None => missing.push((*event).to_string()),
        }
    }

    if !missing.is_empty() && drifted.is_empty() && missing.len() == HOOK_EVENTS.len() {
        Ok(HookHealth::Missing)
    } else if drifted.is_empty() && missing.is_empty() {
        Ok(HookHealth::Healthy)
    } else {
        let mut details = Vec::new();
        for e in missing { details.push(format!("missing: {e}")); }
        for e in drifted { details.push(format!("drifted: {e}")); }
        Ok(HookHealth::Drifted { details })
    }
}

fn is_ours(entry: &Value) -> bool {
    let Some(hooks) = entry.get("hooks").and_then(|h| h.as_array()) else { return false; };
    hooks.iter().any(|h| {
        h.get("command")
            .and_then(|c| c.as_str())
            .map(|s| s.contains("claude-multiplex-hook"))
            .unwrap_or(false)
    })
}

fn matches_command(entry: &Value, expected: &str) -> bool {
    let Some(hooks) = entry.get("hooks").and_then(|h| h.as_array()) else { return false; };
    hooks.iter().any(|h| h.get("command").and_then(|c| c.as_str()) == Some(expected))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tempfile::TempDir;

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("fixtures")
            .join("settings")
            .join(name)
    }

    fn copy_fixture_to_tmp(name: &str) -> (TempDir, PathBuf, PathBuf) {
        let dir = TempDir::new().expect("tempdir");
        let home = dir.path().to_path_buf();
        let dest = home.join("settings.json");
        std::fs::copy(fixture(name), &dest).expect("copy fixture");
        (dir, dest, home)
    }

    fn write_to_tmp(contents: &str) -> (TempDir, PathBuf, PathBuf) {
        let dir = TempDir::new().expect("tempdir");
        let home = dir.path().to_path_buf();
        let dest = home.join("settings.json");
        std::fs::write(&dest, contents).expect("write");
        (dir, dest, home)
    }

    fn helper_path() -> PathBuf { PathBuf::from("C:\\Tools\\claude-multiplex-hook") }

    #[test]
    fn empty_install_uninstall_round_trip() {
        let (_dir, path, home) = copy_fixture_to_tmp("empty.json");
        install(&path, &helper_path(), &home).expect("install");
        assert_eq!(verify(&path, &helper_path()).unwrap(), HookHealth::Healthy);
        uninstall(&path, &home).expect("uninstall");
        let v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let hooks = v.get("hooks").and_then(|h| h.as_object());
        assert!(hooks.map(|m| m.is_empty()).unwrap_or(true), "hooks should be empty after uninstall");
    }

    #[test]
    fn unrelated_hooks_left_alone() {
        let (_dir, path, home) = copy_fixture_to_tmp("unrelated_hooks.json");
        install(&path, &helper_path(), &home).expect("install");
        let after_install: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let pre = after_install.pointer("/hooks/PreCompact").expect("PreCompact still present");
        assert_eq!(pre.as_array().unwrap().len(), 1);
        uninstall(&path, &home).expect("uninstall");
        let after_uninstall: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(after_uninstall.pointer("/hooks/PreCompact").is_some(), "PreCompact survived uninstall");
        assert!(after_uninstall.pointer("/hooks/Stop").is_none(), "Stop removed");
    }

    #[test]
    fn ours_present_install_is_idempotent() {
        let (_dir, path, home) = copy_fixture_to_tmp("ours_present.json");
        let pre = std::fs::read_to_string(&path).unwrap();
        install(&path, &helper_path(), &home).expect("install");
        assert_eq!(verify(&path, &helper_path()).unwrap(), HookHealth::Healthy);
        // Second install should not duplicate
        install(&path, &helper_path(), &home).expect("install");
        let v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let stop_arr = v.pointer("/hooks/Stop").and_then(|s| s.as_array()).unwrap();
        assert_eq!(stop_arr.len(), 1, "Stop entry not duplicated");
        let _ = pre;
    }

    #[test]
    fn drifted_is_detected_and_repaired() {
        let (_dir, path, home) = copy_fixture_to_tmp("ours_drifted.json");
        match verify(&path, &helper_path()).unwrap() {
            HookHealth::Drifted { details } => assert!(!details.is_empty()),
            other => panic!("expected Drifted, got {other:?}"),
        }
        install(&path, &helper_path(), &home).expect("install");
        assert_eq!(verify(&path, &helper_path()).unwrap(), HookHealth::Healthy);
    }

    #[test]
    fn malformed_json_returns_err() {
        let (_dir, path, home) = copy_fixture_to_tmp("malformed.json");
        let result = install(&path, &helper_path(), &home);
        assert!(result.is_err(), "install should fail on malformed JSON");
        let result = verify(&path, &helper_path());
        assert!(result.is_err(), "verify should fail on malformed JSON");
    }

    #[test]
    fn target_outside_home_is_refused() {
        let (_dir, path, _home) = write_to_tmp("{}");
        let other = TempDir::new().unwrap();
        let other_home = other.path().to_path_buf();
        let result = install(&path, &helper_path(), &other_home);
        assert!(result.is_err(), "install should refuse path outside home");
    }
}
