# Claude Multiplex Plan 5 — Session Persistence + Lazy Resume Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make sessions survive app close — every session live at app shutdown reappears in the sidebar as a Resumable row on next launch; user clicks the row body to spawn `claude --resume <id>`, clicks ✕ to forget. Plus four small Plan 4 carryover fixes (two state-machine transition arms, watcher pid-match check, WebView2 LOCK cleanup).

**Architecture:** Per-session JSON files at `%LOCALAPPDATA%/ClaudeMultiplex/sessions/<session_id>.json`, atomic-rename writes on every state transition. New `State::Resumable` + `HookEvent::ResumeClicked`. `SessionRecord` refactored to split persisted fields from live PTY/Job resources via a nested `LiveSession` Option.

**Tech Stack:** Existing — `serde` / `serde_json` for JSON, `tracing` for logs, no new deps. Reuse the `atomic_write` helper from Plan 2's `settings_patcher.rs` (extracted into `paths.rs`).

**Spec:** `docs/superpowers/specs/2026-05-05-claude-multiplex-plan-5-persistence-resume.md`

---

## Task 1: Feature branch + extract atomic_write into paths.rs

**Files:**
- Modify: `claude-multiplex/src-tauri/src/paths.rs`
- Modify: `claude-multiplex/src-tauri/src/settings_patcher.rs`

- [ ] **Step 1: Create feature branch off master**

```bash
git -C C:/Users/jeastaugh/source/repos/Experiments/WorkSpace fetch origin master
git -C C:/Users/jeastaugh/source/repos/Experiments/WorkSpace checkout -b feat/plan-5-persistence-resume origin/master
```

- [ ] **Step 2: Move `atomic_write` from settings_patcher.rs to paths.rs**

Edit `claude-multiplex/src-tauri/src/paths.rs`. Append after `runtime_json_path`:

```rust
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
```

- [ ] **Step 3: Update settings_patcher.rs to use paths::atomic_write**

Edit `claude-multiplex/src-tauri/src/settings_patcher.rs`. Find the existing private `atomic_write` function and delete it. Then update the two call sites (in `install` and `uninstall`) to call `crate::paths::atomic_write`:

```rust
crate::paths::atomic_write(settings_path, serde_json::to_string_pretty(&value)?.as_bytes())?;
```

- [ ] **Step 4: Verify cargo test still passes**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib settings_patcher`

Expected: 6 passed.

If `cargo test` fails on cert/SSL, set `CARGO_HTTP_CHECK_REVOKE=false`.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/paths.rs claude-multiplex/src-tauri/src/settings_patcher.rs
git commit -m "refactor(plan-5): extract atomic_write into paths.rs for shared use"
```

---

## Task 2: persistence.rs module + paths::persistence_dir

**Files:**
- Modify: `claude-multiplex/src-tauri/src/paths.rs`
- Create: `claude-multiplex/src-tauri/src/persistence.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add paths::persistence_dir**

Append to `claude-multiplex/src-tauri/src/paths.rs`:

```rust
/// Returns %LOCALAPPDATA%\ClaudeMultiplex\sessions (creating it if needed).
pub fn persistence_dir() -> Result<PathBuf> {
    let path = local_app_dir()?.join("sessions");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}
```

Append a unit test inside the existing `#[cfg(test)] mod tests` in paths.rs:

```rust
    #[test]
    fn persistence_dir_creates_sessions_subdirectory() {
        let path = persistence_dir().expect("resolves");
        assert!(path.is_dir(), "expected directory: {}", path.display());
        assert!(path.ends_with("sessions"));
    }
```

- [ ] **Step 2: Run paths test to verify it passes**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib paths::tests::persistence_dir_creates_sessions_subdirectory`

Expected: 1 passed.

- [ ] **Step 3: Create persistence.rs with PersistedSession + write/delete/load_all**

Create `claude-multiplex/src-tauri/src/persistence.rs`:

```rust
//! Per-session JSON persistence. One file per session at
//! `%LOCALAPPDATA%/ClaudeMultiplex/sessions/<session_id>.json`. Continuous
//! writes on every state transition (driven by dispatch_event). Files are
//! deleted when a session enters Closed/Error state, and when a Resumable
//! row is closed via the ✕ button. On app start, load_all() reads every
//! file and the caller hydrates the in-memory store with state=Resumable.
//!
//! Atomic-rename via paths::atomic_write to avoid partial-write corruption
//! if the process crashes mid-write.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Wire format on disk. The state field is the last-known state at write
/// time; on load every record is treated as Resumable regardless.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct PersistedSession {
    pub session_id: String,
    pub claude_session_id: Option<String>,
    pub name: String,
    pub cwd: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub last_event_at_ms: i64,
    pub state: String,
}

fn file_path(session_id: &str) -> Result<PathBuf> {
    Ok(crate::paths::persistence_dir()?.join(format!("{session_id}.json")))
}

/// Atomically write a PersistedSession to disk. Caller is responsible for
/// constructing the PersistedSession from a SessionRecord.
pub fn write(record: &PersistedSession) -> Result<()> {
    let path = file_path(&record.session_id)?;
    let json = serde_json::to_string_pretty(record)?;
    crate::paths::atomic_write(&path, json.as_bytes())?;
    Ok(())
}

/// Idempotent delete — removes the JSON file. No error if absent.
pub fn delete(session_id: &str) -> Result<()> {
    let path = file_path(session_id)?;
    match std::fs::remove_file(&path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e).with_context(|| format!("delete {}", path.display())),
    }
}

/// Read every *.json in the persistence dir. Malformed files are logged
/// via tracing::warn and skipped. Returns Err only on unrecoverable
/// filesystem errors (e.g., dir read failed).
pub fn load_all() -> Result<Vec<PersistedSession>> {
    let dir = crate::paths::persistence_dir()?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().map(|e| e != "json").unwrap_or(true) {
            continue;
        }
        match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<PersistedSession>(&bytes) {
                Ok(p) => out.push(p),
                Err(e) => {
                    tracing::warn!(path = %path.display(), error = ?e, "skipping malformed persistence file");
                }
            },
            Err(e) => {
                tracing::warn!(path = %path.display(), error = ?e, "failed to read persistence file");
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample_record(id: &str) -> PersistedSession {
        PersistedSession {
            session_id: id.to_string(),
            claude_session_id: Some("claude-uuid".to_string()),
            name: "test-session".to_string(),
            cwd: "C:\\test".to_string(),
            cmd: "cmd.exe".to_string(),
            args: vec!["/c".to_string(), "claude".to_string()],
            env: vec![("KEY".to_string(), "VALUE".to_string())],
            last_event_at_ms: 1714820000000,
            state: "idle".to_string(),
        }
    }

    fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
        let dir = TempDir::new().expect("tempdir");
        let prev = std::env::var("LOCALAPPDATA").ok();
        std::env::set_var("LOCALAPPDATA", dir.path());
        f();
        match prev {
            Some(v) => std::env::set_var("LOCALAPPDATA", v),
            None => std::env::remove_var("LOCALAPPDATA"),
        }
    }

    #[test]
    fn write_then_load_round_trip() {
        with_tmp_local_appdata(|| {
            let r = sample_record("abc-123");
            write(&r).expect("write");
            let all = load_all().expect("load_all");
            assert_eq!(all.len(), 1);
            assert_eq!(all[0], r);
        });
    }

    #[test]
    fn delete_is_idempotent() {
        with_tmp_local_appdata(|| {
            let r = sample_record("abc-123");
            write(&r).expect("write");
            delete("abc-123").expect("first delete");
            delete("abc-123").expect("second delete (no error)");
            let all = load_all().expect("load_all");
            assert_eq!(all.len(), 0);
        });
    }

    #[test]
    fn load_all_skips_malformed_files() {
        with_tmp_local_appdata(|| {
            let r = sample_record("good");
            write(&r).expect("write");
            // Drop a malformed JSON in the same dir.
            let dir = crate::paths::persistence_dir().unwrap();
            std::fs::write(dir.join("bad.json"), b"{not json").expect("write bad");
            let all = load_all().expect("load_all");
            assert_eq!(all.len(), 1);
            assert_eq!(all[0].session_id, "good");
        });
    }
}
```

- [ ] **Step 4: Wire module into lib.rs**

Edit `claude-multiplex/src-tauri/src/lib.rs`. Add `pub mod persistence;` to the module declarations (alphabetical, after `paths`).

- [ ] **Step 5: Run persistence tests**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib persistence -- --test-threads=1`

(Single-threaded because the tests mutate process-wide LOCALAPPDATA env var.)

Expected: 3 passed.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/persistence.rs claude-multiplex/src-tauri/src/paths.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-5): add persistence module (write/delete/load_all per-session JSON)"
```

---

## Task 3: state_store — State::Resumable + HookEvent::ResumeClicked + new transition arms

**Files:**
- Modify: `claude-multiplex/src-tauri/src/state_store.rs`

- [ ] **Step 1: Add Resumable to State enum**

Edit `claude-multiplex/src-tauri/src/state_store.rs`. Find the `pub enum State { ... }` block and add `Resumable`:

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Spawning,
    Idle,
    Processing,
    Waiting,
    Attention,
    Closed,
    Error,
    Resumable,
}
```

- [ ] **Step 2: Add ResumeClicked to HookEvent enum**

In the same file, find `pub enum HookEvent { ... }` and add:

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HookEvent {
    SessionStart,
    UserPromptSubmit,
    Notification,
    PostToolUse,
    Stop,
    SessionEnd,
    ChildExitNonZero,
    UserInterrupt,
    /// Frontend-driven: user body-clicked a Resumable row to resume the
    /// session via `claude --resume`. Triggers (Resumable, ResumeClicked) -> Spawning.
    ResumeClicked,
}
```

- [ ] **Step 3: Add new transition arms**

Find the `pub fn transition` function. Replace the body:

```rust
#[must_use = "transition() returns the next state; discarding it is a bug"]
pub fn transition(current: State, event: HookEvent) -> State {
    use HookEvent::*;
    use State::*;
    match (current, event) {
        (_, SessionEnd) => Closed,
        (_, ChildExitNonZero) => Error,
        (Spawning, SessionStart) => Idle,
        (Idle | Waiting | Attention, UserPromptSubmit) => Processing,
        (Processing, Notification) => Attention,
        // PostToolUse from Attention transitions to Processing (user approved permission).
        (Attention, PostToolUse) => Processing,
        // PostToolUse from Processing is a no-op (tool calls during a normal
        // turn fire PostToolUse; we're already Processing). Without this arm
        // the transition() warns spuriously per tool call. Plan 5 fix.
        (Processing, PostToolUse) => Processing,
        // Stop fires both on natural turn end (Processing) and after the user
        // resolves a permission prompt (Attention).
        (Processing | Attention, Stop) => Waiting,
        (Processing, UserInterrupt) => Attention,
        (Attention, UserInterrupt) => Waiting,
        // Notification while Waiting (e.g., permission prompt arrives while
        // user is mid-think after a Stop). Plan 5 fix.
        (Waiting, Notification) => Attention,
        // User body-clicked a Resumable row → start the resume spawn.
        (Resumable, ResumeClicked) => Spawning,
        _ => {
            tracing::warn!(?current, ?event, "no transition defined; staying put");
            current
        }
    }
}
```

- [ ] **Step 4: Update transition table tests**

Find the `cases()` helper in the `tests` module and add three new entries:

```rust
    fn cases() -> Vec<(State, HookEvent, State)> {
        use HookEvent::*;
        use State::*;
        vec![
            (Spawning, SessionStart, Idle),
            (Idle, UserPromptSubmit, Processing),
            (Waiting, UserPromptSubmit, Processing),
            (Attention, UserPromptSubmit, Processing),
            (Processing, Notification, Attention),
            (Attention, PostToolUse, Processing),
            (Processing, Stop, Waiting),
            (Attention, Stop, Waiting),
            (Spawning, SessionEnd, Closed),
            (Idle, SessionEnd, Closed),
            (Processing, SessionEnd, Closed),
            (Closed, SessionEnd, Closed),
            (Idle, ChildExitNonZero, Error),
            (Processing, ChildExitNonZero, Error),
            (Processing, UserInterrupt, Attention),
            (Attention, UserInterrupt, Waiting),
            // Plan 5 additions:
            (Processing, PostToolUse, Processing),
            (Waiting, Notification, Attention),
            (Resumable, ResumeClicked, Spawning),
        ]
    }
```

Update `all_undefined_non_terminal_pairs_are_noops` to include the new variants:

```rust
    #[test]
    fn all_undefined_non_terminal_pairs_are_noops() {
        use HookEvent::*;
        use State::*;
        let states = [Spawning, Idle, Processing, Waiting, Attention, Closed, Error, Resumable];
        let events = [SessionStart, UserPromptSubmit, Notification, PostToolUse, Stop, UserInterrupt, ResumeClicked];
        let defined: std::collections::HashSet<(State, HookEvent)> =
            cases().into_iter().map(|(s, e, _)| (s, e)).collect();
        for &s in &states {
            for &e in &events {
                if defined.contains(&(s, e)) { continue; }
                assert_eq!(
                    transition(s, e), s,
                    "expected ({:?}, {:?}) to no-op", s, e
                );
            }
        }
    }
```

- [ ] **Step 5: Run state_store tests**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib state_store::tests`

Expected: 2 passed (defined_transitions_match_table, all_undefined_non_terminal_pairs_are_noops).

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/state_store.rs
git commit -m "feat(plan-5): add State::Resumable + HookEvent::ResumeClicked + 3 transition arms"
```

---

## Task 4: SessionRecord refactor — LiveSession sub-struct + persisted-context fields

**Files:**
- Modify: `claude-multiplex/src-tauri/src/state_store.rs`

- [ ] **Step 1: Define LiveSession + refactor SessionRecord**

Edit `claude-multiplex/src-tauri/src/state_store.rs`. Replace the existing `SessionRecord` struct + imports at the top:

```rust
use crate::job_object::JobHandle;
use crate::pty::PtySession;
use crate::scrollback::ScrollbackBuffer;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

// ... now_ms, State, HookEvent, transition unchanged ...

/// PTY-bound resources held only while a session is actively running. Becomes
/// `None` (dropped) when the session ends — at which point the row in the
/// sidebar transitions to Closed/Error and is removed via lifecycle::schedule_removal.
/// Also `None` for sessions hydrated from disk on app start (state=Resumable).
pub struct LiveSession {
    pub pty: PtySession,
    /// Frontend signals true via mark_session_ready after subscribing to per-session
    /// listeners. The spawn_pty emitter thread spin-waits on this flag before pumping
    /// bytes — without this, early bytes (e.g., ConPTY DSR query) get dropped.
    pub ready: Arc<AtomicBool>,
    pub job: Arc<JobHandle>,
    pub scrollback: Arc<Mutex<ScrollbackBuffer>>,
    /// Captured at spawn for the watcher's pid-match check (suppresses
    /// dispatch when the live session has been replaced or removed).
    pub pid: u32,
}

pub struct SessionRecord {
    pub state: State,
    pub last_event_at_ms: i64,
    pub claude_session_id: Option<String>,
    pub name: String,
    /// Persisted spawn context — needed to resume the session.
    pub cwd: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// `Some` while running; `None` for Resumable rows hydrated from disk.
    pub live: Option<LiveSession>,
}
```

- [ ] **Step 2: Run cargo check (will fail until callers update)**

Run: `cd claude-multiplex && cargo check --package claude-multiplex`

Expected: many errors about `record.pty`, `record.job`, `record.scrollback`, `record.ready` no longer existing as direct fields on SessionRecord, and missing fields in literal constructors.

This is intentional — Task 5 fixes the call sites.

- [ ] **Step 3: Commit (intentionally broken; T5 fixes)**

```bash
git add claude-multiplex/src-tauri/src/state_store.rs
git commit -m "refactor(plan-5): split SessionRecord into top-level + LiveSession sub-struct (WIP — T5 updates callers)"
```

---

## Task 5: Update all SessionRecord call sites + test placeholders for LiveSession

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/dispatch.rs`
- Modify: `claude-multiplex/src-tauri/src/lifecycle.rs`
- Modify: `claude-multiplex/src-tauri/tests/hook_pipeline.rs`
- Modify: `claude-multiplex/src-tauri/tests/lifecycle_pipeline.rs`
- Modify: `claude-multiplex/src-tauri/tests/multi_session_pipeline.rs`

- [ ] **Step 1: Update commands.rs::spawn_pty SessionRecord literal**

Edit `claude-multiplex/src-tauri/src/commands.rs`. In `spawn_pty`, the SessionRecord literal currently has flat `pty`/`ready`/`job`/`scrollback` fields. Replace with the new shape using LiveSession:

```rust
    state
        .sessions
        .lock()
        .map_err(|e| format!("lock failed: {e}"))?
        .insert(session_id.clone(), SessionRecord {
            state: State::Spawning,
            last_event_at_ms: spawn_ts,
            claude_session_id: None,
            name: session_name.clone(),
            cwd: cwd.clone(),
            cmd: cmd.clone(),
            args: args.clone(),
            env: env.clone(),
            live: Some(LiveSession {
                pty: session,
                ready: ready_flag.clone(),
                job,
                scrollback: scrollback.clone(),
                pid: child_pid,
            }),
        });
```

Add the import at the top of commands.rs:

```rust
use crate::state_store::{self, HookEvent, LiveSession, SessionRecord, State, Store};
```

- [ ] **Step 2: Update commands.rs::pty_write to use record.live**

Replace `pty_write` body:

```rust
#[tauri::command]
pub fn pty_write(state: tauri::State<'_, Arc<Store>>, session_id: String, data: Vec<u8>) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let record = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    let live = record.live.as_ref()
        .ok_or_else(|| format!("session {session_id} is resumable; cannot write"))?;
    live.pty.write(&data).map_err(|e| format!("write failed: {e}"))
}
```

- [ ] **Step 3: Update commands.rs::pty_resize to use record.live**

```rust
#[tauri::command]
pub fn pty_resize(
    state: tauri::State<'_, Arc<Store>>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let record = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    let live = record.live.as_ref()
        .ok_or_else(|| format!("session {session_id} is resumable; cannot resize"))?;
    live.pty.resize(cols, rows).map_err(|e| format!("resize failed: {e}"))
}
```

- [ ] **Step 4: Update commands.rs::mark_session_ready to use record.live**

```rust
#[tauri::command]
pub fn mark_session_ready(
    state: tauri::State<'_, Arc<Store>>,
    session_id: String,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let record = sessions.get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    let live = record.live.as_ref()
        .ok_or_else(|| format!("session {session_id} has no live PTY; cannot mark ready"))?;
    live.ready.store(true, Ordering::Release);
    tracing::info!(session = %session_id, "mark_session_ready");
    Ok(())
}
```

- [ ] **Step 5: Update commands.rs::list_sessions to reset ready via record.live**

Replace the iter_mut closure:

```rust
#[tauri::command]
pub fn list_sessions(state: tauri::State<'_, Arc<Store>>) -> Result<Vec<SessionInfo>, String> {
    let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let mut infos: Vec<SessionInfo> = sessions
        .iter_mut()
        .map(|(session_id, record)| {
            // Webview reload — frontend listeners are gone. Reset the ready
            // flag on live records (Resumable rows have no live to reset).
            if let Some(live) = record.live.as_ref() {
                live.ready.store(false, std::sync::atomic::Ordering::Release);
            }
            SessionInfo {
                session_id: session_id.clone(),
                name: record.name.clone(),
                state: record.state,
                claude_session_id: record.claude_session_id.clone(),
                last_event_at_ms: record.last_event_at_ms,
            }
        })
        .collect();
    infos.sort_by(|a, b| b.last_event_at_ms.cmp(&a.last_event_at_ms));
    Ok(infos)
}
```

- [ ] **Step 6: Update commands.rs::get_scrollback to use record.live**

```rust
#[tauri::command]
pub fn get_scrollback(
    state: tauri::State<'_, Arc<Store>>,
    session_id: String,
) -> Result<Vec<u8>, String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let record = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    let Some(live) = record.live.as_ref() else {
        // Resumable rows have no scrollback (we don't persist it to disk).
        return Ok(Vec::new());
    };
    let scrollback = live.scrollback.lock().map_err(|e| format!("scrollback lock: {e}"))?;
    Ok(scrollback.snapshot())
}
```

- [ ] **Step 7: Update commands.rs::pty_kill to use record.live (will be removed in T8 anyway)**

The existing `pty_kill` does `record.job.terminate()`. Update to:

```rust
            let Some(live) = record.live.as_ref() else {
                return Err(format!("session {session_id} is resumable; nothing to kill"));
            };
            live.job
                .terminate()
                .map_err(|e| format!("kill failed: {e}"))?;
```

(Just so the code compiles — Task 8 deletes `pty_kill` entirely.)

- [ ] **Step 8: Update commands.rs::spawn_pty's watcher block to read live.pid**

The watcher already has `child_pid` captured at spawn time. The pid-match check itself comes in Task 11 — for T5, just make sure the watcher block compiles (it doesn't currently access record fields, so likely no change here other than imports already updated).

- [ ] **Step 9: Update dispatch.rs::placeholder_record test helper**

Edit `claude-multiplex/src-tauri/src/dispatch.rs`. Replace the placeholder_record:

```rust
    fn placeholder_record() -> SessionRecord {
        use crate::job_object::JobHandle;
        use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
        let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
        let (pty_session, _rx, job) = pty::spawn(
            "cmd.exe",
            &["/c", "ping", "-n", "30", "-w", "1000", "127.0.0.1"],
            ".",
            &[],
            80,
            24,
            scrollback.clone(),
        )
        .expect("placeholder PTY");
        let pid = pty_session.pid().unwrap_or(0);
        SessionRecord {
            state: State::Idle,
            last_event_at_ms: state_store::now_ms(),
            claude_session_id: None,
            name: "placeholder".to_string(),
            cwd: ".".to_string(),
            cmd: "cmd.exe".to_string(),
            args: vec!["/c".to_string(), "ping".to_string(), "-n".to_string(), "30".to_string(), "-w".to_string(), "1000".to_string(), "127.0.0.1".to_string()],
            env: vec![],
            live: Some(crate::state_store::LiveSession {
                pty: pty_session,
                ready: Arc::new(AtomicBool::new(true)),
                job,
                scrollback,
                pid,
            }),
        }
    }
```

The cleanup block in `dispatch_emits_state_change_on_known_session` needs updating because `record.pty.kill()` is now `record.live.as_ref().pty.kill()`:

```rust
        // Cleanup
        let removed = store.sessions.lock().unwrap().remove("s1");
        if let Some(rec) = removed {
            if let Some(live) = rec.live {
                let _ = live.pty.kill();
            }
        }
```

- [ ] **Step 10: Update lifecycle.rs::removal_timer test placeholder**

Edit `claude-multiplex/src-tauri/src/lifecycle.rs::tests::removal_timer_fires_and_calls_emit`. Update the SessionRecord literal — same pattern as Step 9.

- [ ] **Step 11: Update tests/hook_pipeline.rs SessionRecord literal**

Edit `claude-multiplex/src-tauri/tests/hook_pipeline.rs`. Find the SessionRecord literal and update to the new shape. Imports use `claude_multiplex_lib::state_store::{LiveSession, SessionRecord, State}`.

- [ ] **Step 12: Update tests/lifecycle_pipeline.rs SessionRecord literal**

Same pattern as Step 11, in `lifecycle_pipeline.rs`.

- [ ] **Step 13: Update tests/multi_session_pipeline.rs SessionRecord literal**

Same pattern, in `multi_session_pipeline.rs::insert_placeholder_session`.

- [ ] **Step 14: Verify cargo check + tests pass**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass (current count + 3 new from Task 2 + transition table updates from Task 3 = 32).

If `cargo test` fails on cert/SSL, set `CARGO_HTTP_CHECK_REVOKE=false`.

- [ ] **Step 15: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/dispatch.rs claude-multiplex/src-tauri/src/lifecycle.rs claude-multiplex/src-tauri/tests/
git commit -m "refactor(plan-5): update all SessionRecord call sites for live: Option<LiveSession>"
```

---

## Task 6: dispatch_event writes/deletes via persistence

**Files:**
- Modify: `claude-multiplex/src-tauri/src/dispatch.rs`

- [ ] **Step 1: Add persistence write/delete to dispatch_event**

Edit `claude-multiplex/src-tauri/src/dispatch.rs`. Replace the `dispatch_event` function:

```rust
pub fn dispatch_event(
    store: &Arc<Store>,
    session_id: &str,
    event: HookEvent,
    claude_session_id_override: Option<String>,
    emit: &EmitFn,
    removed_emit: &RemovedEmit,
) -> Option<StateChange> {
    let mut sessions = store.sessions.lock().expect("store mutex");
    let record = sessions.get_mut(session_id)?;
    let new_state = state_store::transition(record.state, event);
    record.state = new_state;
    record.last_event_at_ms = state_store::now_ms();
    if record.claude_session_id.is_none() {
        if let Some(cs) = claude_session_id_override {
            record.claude_session_id = Some(cs);
        }
    }
    let change = StateChange {
        session_id: session_id.to_string(),
        state: new_state,
        claude_session_id: record.claude_session_id.clone(),
    };

    // Persistence: snapshot the record's persisted fields BEFORE dropping the lock.
    let persisted = if matches!(new_state, State::Closed | State::Error) {
        None  // will delete below
    } else {
        Some(crate::persistence::PersistedSession {
            session_id: session_id.to_string(),
            claude_session_id: record.claude_session_id.clone(),
            name: record.name.clone(),
            cwd: record.cwd.clone(),
            cmd: record.cmd.clone(),
            args: record.args.clone(),
            env: record.env.clone(),
            last_event_at_ms: record.last_event_at_ms,
            state: format!("{:?}", new_state).to_lowercase(),
        })
    };

    drop(sessions);
    emit(change.clone());

    if matches!(new_state, State::Closed | State::Error) {
        if let Err(e) = crate::persistence::delete(session_id) {
            tracing::warn!(error = ?e, session = session_id, "persistence::delete failed");
        }
        lifecycle::schedule_removal(store.clone(), removed_emit.clone(), session_id.to_string());
    } else if let Some(p) = persisted {
        if let Err(e) = crate::persistence::write(&p) {
            tracing::warn!(error = ?e, session = session_id, "persistence::write failed");
        }
    }

    Some(change)
}
```

- [ ] **Step 2: Update dispatch.rs unit tests for the new persistence call**

The existing `dispatch_emits_state_change_on_known_session` test mutates LOCALAPPDATA via the `with_tmp_local_appdata` pattern from persistence.rs (Task 2). Wrap the test body. Same for `dispatch_schedules_removal_on_closed`. The unknown-session test is unaffected (no record, no persistence call).

Add at the top of `mod tests`:

```rust
    fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let prev = std::env::var("LOCALAPPDATA").ok();
        std::env::set_var("LOCALAPPDATA", dir.path());
        f();
        match prev {
            Some(v) => std::env::set_var("LOCALAPPDATA", v),
            None => std::env::remove_var("LOCALAPPDATA"),
        }
    }
```

Wrap the existing two tests that insert records:

```rust
    #[test]
    fn dispatch_emits_state_change_on_known_session() {
        with_tmp_local_appdata(|| {
            // ... existing body ...
        });
    }

    #[test]
    fn dispatch_schedules_removal_on_closed() {
        with_tmp_local_appdata(|| {
            // ... existing body ...
        });
    }
```

- [ ] **Step 3: Run dispatch tests**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib dispatch -- --test-threads=1`

Expected: 3 passed.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/dispatch.rs
git commit -m "feat(plan-5): dispatch_event writes/deletes session persistence on every transition"
```

---

## Task 7: spawn_pty writes file after SessionRecord insert

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Add persistence::write after the SessionRecord insert in spawn_pty**

Edit `claude-multiplex/src-tauri/src/commands.rs::spawn_pty`. After the lock+insert block but BEFORE the `session:added` emit, add a persistence write:

```rust
    // Persist immediately so a crash before the first hook still leaves a
    // record on disk that hydrates as Resumable on next launch.
    let persisted = crate::persistence::PersistedSession {
        session_id: session_id.clone(),
        claude_session_id: None,
        name: session_name.clone(),
        cwd: cwd.clone(),
        cmd: cmd.clone(),
        args: args.clone(),
        env: env.clone(),
        last_event_at_ms: spawn_ts,
        state: "spawning".to_string(),
    };
    if let Err(e) = crate::persistence::write(&persisted) {
        tracing::warn!(error = ?e, session = %session_id, "persistence::write at spawn failed");
    }
```

- [ ] **Step 2: Run cargo test --workspace**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs
git commit -m "feat(plan-5): spawn_pty writes persistence record at insert time"
```

---

## Task 8: close_session command (replaces pty_kill)

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add close_session command to commands.rs**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Append after `pty_kill`:

```rust
/// Closes a session — the production replacement for pty_kill. Frontend
/// per-row ✕ button calls this. Branches on whether the session is live:
/// live → terminate the job tree + dispatch SessionEnd (existing flow);
/// resumable → delete the persistence file + remove from store + emit
/// session:removed (no PTY to kill, no fade — the row was never running
/// in this app instance).
#[tauri::command]
pub fn close_session(
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    emit: tauri::State<'_, hook_server::EmitFn>,
    session_id: String,
) -> Result<(), String> {
    let was_live = {
        let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
        match sessions.get(&session_id) {
            Some(r) => Some(r.live.is_some()),
            None => None,
        }
    };
    match was_live {
        Some(true) => {
            // Live: terminate the job tree + dispatch SessionEnd. dispatch_event
            // will handle persistence::delete + schedule_removal.
            {
                let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
                if let Some(live) = sessions.get(&session_id).and_then(|r| r.live.as_ref()) {
                    live.job
                        .terminate()
                        .map_err(|e| format!("terminate: {e}"))?;
                }
            }
            let _ = crate::dispatch::dispatch_event(
                state.inner(),
                &session_id,
                HookEvent::SessionEnd,
                None,
                emit.inner(),
                removed_emit.inner(),
            );
            Ok(())
        }
        Some(false) => {
            // Resumable: delete file + remove from store + emit session:removed.
            // No fade — the row was never running in this app instance.
            if let Err(e) = crate::persistence::delete(&session_id) {
                tracing::warn!(error = ?e, session = %session_id, "persistence::delete on resumable close failed");
            }
            {
                let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
                sessions.remove(&session_id);
            }
            (removed_emit.inner())(&session_id);
            Ok(())
        }
        None => Err(format!("unknown session_id: {session_id}")),
    }
}
```

- [ ] **Step 2: Remove pty_kill function entirely**

Delete the existing `pty_kill` function from commands.rs.

- [ ] **Step 3: Update lib.rs invoke_handler**

Edit `claude-multiplex/src-tauri/src/lib.rs`. Find the `tauri::generate_handler![…]` list and:
- Remove `commands::pty_kill,`
- Add `commands::close_session,`

- [ ] **Step 4: Update frontend's main.ts top-bar Kill button**

Edit `claude-multiplex/src/main.ts`. Find the `killBtn.addEventListener("click", ...)` block and replace `pty_kill` with `close_session`:

```ts
  killBtn.addEventListener("click", async () => {
    const active = getActiveSessionId();
    if (!active) return;
    try {
      await invoke("close_session", { sessionId: active });
    } catch (e) {
      console.warn("close_session failed:", e);
    }
  });
```

- [ ] **Step 5: Run cargo test + tsc**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1 && npx tsc --noEmit`

Expected: all tests pass; tsc clean.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs claude-multiplex/src/main.ts
git commit -m "feat(plan-5): close_session replaces pty_kill (handles both live and resumable rows)"
```

---

## Task 9: resume_session command

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add resume_session command**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Append:

```rust
/// Spawns `<persisted cmd> <persisted args...> --resume <claude_session_id>`
/// against an existing Resumable record (live = None). On success the record
/// is updated with a fresh LiveSession and dispatched ResumeClicked, which
/// transitions Resumable → Spawning. The watcher + emitter threads are
/// spawned identically to spawn_pty's. If claude_session_id is None the
/// retry-style fresh spawn is used (no --resume flag).
#[tauri::command]
pub fn resume_session(
    app: AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    emit: tauri::State<'_, hook_server::EmitFn>,
    session_id: String,
) -> Result<(), String> {
    use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
    use std::sync::atomic::Ordering;

    // Snapshot persisted-context fields. Sanity-check the record exists and
    // is currently Resumable (live = None).
    let (cmd, args, cwd, env, claude_session_id) = {
        let sessions = state.sessions.lock().map_err(|e| format!("lock: {e}"))?;
        let record = sessions
            .get(&session_id)
            .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
        if record.live.is_some() {
            return Err(format!("session {session_id} is already live; cannot resume"));
        }
        (
            record.cmd.clone(),
            record.args.clone(),
            record.cwd.clone(),
            record.env.clone(),
            record.claude_session_id.clone(),
        )
    };

    // Build resume args: original args + --resume <id> if available.
    let mut resume_args = args.clone();
    if let Some(id) = claude_session_id.as_ref() {
        resume_args.push("--resume".to_string());
        resume_args.push(id.clone());
    }
    let mut env_with_id: Vec<(String, String)> = env.clone();
    env_with_id.push(("CLAUDE_MULTIPLEX_SESSION_ID".to_string(), session_id.clone()));

    // Spawn the PTY (and Job Object). Default to 80x24 — frontend's
    // term.onResize → pty_resize will sync the actual dimensions
    // immediately after mount (Plan 4 fix).
    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let resume_args_ref: Vec<&str> = resume_args.iter().map(|s| s.as_str()).collect();
    let (session, rx, job) = pty::spawn(
        &cmd,
        &resume_args_ref,
        &cwd,
        &env_with_id,
        80,
        24,
        scrollback.clone(),
    )
    .map_err(|e| format!("spawn failed: {e}"))?;

    let child_pid = session
        .pid()
        .ok_or_else(|| "could not capture child PID for resume watcher".to_string())?;
    let job_for_watcher = Arc::clone(&job);
    let ready_flag = Arc::new(AtomicBool::new(false));

    // Update the existing record with the fresh LiveSession.
    {
        let mut sessions = state.sessions.lock().map_err(|e| format!("lock: {e}"))?;
        let record = sessions
            .get_mut(&session_id)
            .ok_or_else(|| format!("session_id vanished mid-resume: {session_id}"))?;
        record.live = Some(LiveSession {
            pty: session,
            ready: ready_flag.clone(),
            job,
            scrollback: scrollback.clone(),
            pid: child_pid,
        });
    }

    // Watcher thread (same body as spawn_pty's).
    {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
        };
        let watcher_session_id = session_id.clone();
        let watcher_store: Arc<Store> = state.inner().clone();
        let watcher_removed_emit: RemovedEmit = removed_emit.inner().clone();
        let watcher_emit: hook_server::EmitFn = emit.inner().clone();
        thread::spawn(move || {
            let h = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, child_pid) };
            if h.is_null() {
                tracing::warn!(pid = child_pid, "resume watcher: OpenProcess failed");
                return;
            }
            let result = unsafe { WaitForSingleObject(h, INFINITE) };
            unsafe { CloseHandle(h) };
            if result != WAIT_OBJECT_0 {
                tracing::warn!(pid = child_pid, result, "resume watcher: WaitForSingleObject unexpected result");
                return;
            }
            // Pid-match guard (T11). For now, always dispatch; T11 adds the guard.
            tracing::info!(
                pid = child_pid,
                session = %watcher_session_id,
                "resume watcher: child exited; reaping job + dispatching ChildExitNonZero"
            );
            if let Err(e) = job_for_watcher.terminate() {
                tracing::warn!(pid = child_pid, error = ?e, "resume watcher: job.terminate failed");
            }
            let _ = crate::dispatch::dispatch_event(
                &watcher_store,
                &watcher_session_id,
                HookEvent::ChildExitNonZero,
                None,
                &watcher_emit,
                &watcher_removed_emit,
            );
        });
    }

    // Emitter thread (same body as spawn_pty's).
    let app_clone = app.clone();
    let session_id_for_thread = session_id.clone();
    let store_for_thread: Arc<Store> = state.inner().clone();
    let removed_emit_for_thread: RemovedEmit = removed_emit.inner().clone();
    let emit_for_thread: hook_server::EmitFn = emit.inner().clone();
    let pty_data_topic = format!("pty:data:{}", session_id_for_thread);
    let pty_exit_topic = format!("pty:exit:{}", session_id_for_thread);
    let ready_for_thread = ready_flag.clone();
    thread::spawn(move || {
        tracing::info!(session = %session_id_for_thread, "resume emitter thread start");
        while !ready_for_thread.load(Ordering::Acquire) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        tracing::info!(session = %session_id_for_thread, "resume emitter thread frontend-ready, beginning byte pump");

        let mut total_bytes: usize = 0;
        let mut chunks: usize = 0;
        while let Ok(chunk) = rx.recv() {
            chunks += 1;
            total_bytes += chunk.len();
            let _ = app_clone.emit(&pty_data_topic, &chunk);
        }
        tracing::info!(session = %session_id_for_thread, total_bytes, chunks, "resume emitter thread EOF");
        let _ = app_clone.emit(&pty_exit_topic, ());

        let exit_code = {
            let sessions = match store_for_thread.sessions.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            sessions
                .get(&session_id_for_thread)
                .and_then(|r| r.live.as_ref())
                .and_then(|l| l.pty.wait_exit_code())
        };
        let event = match exit_code {
            Some(0) => HookEvent::SessionEnd,
            _ => HookEvent::ChildExitNonZero,
        };
        let _ = crate::dispatch::dispatch_event(
            &store_for_thread,
            &session_id_for_thread,
            event,
            None,
            &emit_for_thread,
            &removed_emit_for_thread,
        );
    });

    // Drive the state machine: Resumable → Spawning.
    let _ = crate::dispatch::dispatch_event(
        state.inner(),
        &session_id,
        HookEvent::ResumeClicked,
        None,
        emit.inner(),
        removed_emit.inner(),
    );
    Ok(())
}
```

- [ ] **Step 2: Register resume_session in lib.rs**

Edit `claude-multiplex/src-tauri/src/lib.rs`. Add `commands::resume_session,` to the `tauri::generate_handler![…]` list.

- [ ] **Step 3: Run cargo test**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-5): resume_session command spawns claude --resume against persisted record"
```

---

## Task 10: lifecycle::schedule_removal defensive persistence delete

**Files:**
- Modify: `claude-multiplex/src-tauri/src/lifecycle.rs`

- [ ] **Step 1: Add persistence::delete to schedule_removal**

Edit `claude-multiplex/src-tauri/src/lifecycle.rs`. Find the `schedule_removal` function and add a defensive delete call inside the spawned thread (idempotent — dispatch_event already deleted, but a crash window between dispatch and timer fire is covered):

```rust
pub fn schedule_removal(store: Arc<Store>, emit: RemovedEmit, session_id: String) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let _was_present = store
            .sessions
            .lock()
            .map(|mut sessions| sessions.remove(&session_id).is_some())
            .unwrap_or(false);
        // Defensive: dispatch_event already deleted the file when state went
        // Closed/Error, but we could be here from a crash window. Idempotent.
        if let Err(e) = crate::persistence::delete(&session_id) {
            tracing::warn!(error = ?e, session = %session_id, "persistence::delete in schedule_removal failed");
        }
        emit(&session_id);
    });
}
```

- [ ] **Step 2: Run cargo test**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/lifecycle.rs
git commit -m "feat(plan-5): lifecycle::schedule_removal defensively deletes persistence file"
```

---

## Task 11: Watcher pid-match check (replaces user_killed flag)

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Add the pid-match guard to spawn_pty's watcher**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Inside `spawn_pty`, find the watcher's `if result == WAIT_OBJECT_0 { ... }` block and replace it:

```rust
            if result != WAIT_OBJECT_0 {
                tracing::warn!(pid = child_pid, result, "child watcher: WaitForSingleObject unexpected result");
                return;
            }
            // Pid-match guard: only dispatch if the live session is still
            // ours (not user-killed via close_session, not replaced by a
            // resume that produced a different pid). This eliminates the
            // cosmetic Closed→Error flip during user-initiated kills (the
            // close_session path sets live = None before we get here).
            let should_dispatch = {
                let sessions = watcher_store.sessions.lock().expect("store mutex");
                sessions.get(&watcher_session_id)
                    .and_then(|r| r.live.as_ref())
                    .map(|l| l.pid == child_pid)
                    .unwrap_or(false)
            };
            if !should_dispatch {
                tracing::info!(pid = child_pid, session = %watcher_session_id, "child watcher: skipping dispatch (live mismatch)");
                return;
            }
            tracing::info!(
                pid = child_pid,
                session = %watcher_session_id,
                "child watcher: child exited; reaping job + dispatching ChildExitNonZero"
            );
            if let Err(e) = job_for_watcher.terminate() {
                tracing::warn!(pid = child_pid, error = ?e, "child watcher: job.terminate failed");
            }
            let _ = crate::dispatch::dispatch_event(
                &watcher_store,
                &watcher_session_id,
                HookEvent::ChildExitNonZero,
                None,
                &watcher_emit,
                &watcher_removed_emit,
            );
```

- [ ] **Step 2: Apply the same guard to resume_session's watcher**

Edit `claude-multiplex/src-tauri/src/commands.rs::resume_session`. Apply the same pid-match guard around the dispatch (replacing the placeholder "always dispatch" comment from T9).

- [ ] **Step 3: Update close_session to set live = None BEFORE terminating**

For the pid-match guard to work for the user-kill case, `close_session` must set `record.live = None` BEFORE calling `job.terminate()` (otherwise the watcher fires while live is still Some and dispatches anyway).

Edit `commands.rs::close_session`. Restructure the live-branch:

```rust
        Some(true) => {
            // Snapshot the JobHandle and clear `live` BEFORE terminating, so
            // the watcher's pid-match guard sees live=None and skips the
            // dispatch. If we cleared after terminate, the watcher could
            // race in and emit Error before SessionEnd.
            let job_to_terminate = {
                let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
                let record = sessions.get_mut(&session_id)
                    .ok_or_else(|| format!("session_id vanished: {session_id}"))?;
                let live = record.live.take()
                    .ok_or_else(|| format!("expected live session: {session_id}"))?;
                Some(live.job)
            };
            if let Some(job) = job_to_terminate {
                job.terminate().map_err(|e| format!("terminate: {e}"))?;
            }
            let _ = crate::dispatch::dispatch_event(
                state.inner(),
                &session_id,
                HookEvent::SessionEnd,
                None,
                emit.inner(),
                removed_emit.inner(),
            );
            Ok(())
        }
```

- [ ] **Step 4: Run cargo test**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs
git commit -m "fix(plan-5): watcher pid-match guard suppresses dispatch on user-kill / replaced live"
```

---

## Task 12: lib.rs setup hydrates persisted records

**Files:**
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add persistence hydrate to setup callback**

Edit `claude-multiplex/src-tauri/src/lib.rs`. In the `setup` callback, AFTER `app.manage(crate::tracing_init::HeldGuard(guard))` and AFTER the emit/removed_emit closures are built and managed, BEFORE `tauri::async_runtime::spawn(async move { hook_server::start(...) })`:

```rust
            // Hydrate persisted sessions from disk. Each becomes a Resumable
            // row in the sidebar; the user clicks the row body to resume.
            match crate::persistence::load_all() {
                Ok(records) => {
                    let mut sessions = store.inner().sessions.lock().expect("store mutex");
                    let count = records.len();
                    for p in records {
                        let info = commands::SessionInfo {
                            session_id: p.session_id.clone(),
                            name: p.name.clone(),
                            state: state_store::State::Resumable,
                            claude_session_id: p.claude_session_id.clone(),
                            last_event_at_ms: p.last_event_at_ms,
                        };
                        let record = state_store::SessionRecord {
                            state: state_store::State::Resumable,
                            last_event_at_ms: p.last_event_at_ms,
                            claude_session_id: p.claude_session_id,
                            name: p.name,
                            cwd: p.cwd,
                            cmd: p.cmd,
                            args: p.args,
                            env: p.env,
                            live: None,
                        };
                        sessions.insert(p.session_id.clone(), record);
                        if let Err(e) = app_handle.emit("session:added", &info) {
                            tracing::warn!(error = ?e, "session:added (hydrate) emit failed");
                        }
                    }
                    tracing::info!(count, "hydrated persisted sessions");
                }
                Err(e) => tracing::warn!(error = ?e, "persistence::load_all failed"),
            }
```

`commands::SessionInfo` will need to be made `pub` if it isn't already — verify in commands.rs.

- [ ] **Step 2: Verify SessionInfo is pub**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Check the `SessionInfo` struct has `pub`:

```rust
#[derive(Serialize, Clone, Debug)]
pub struct SessionInfo {
    pub session_id: String,
    pub name: String,
    pub state: State,
    pub claude_session_id: Option<String>,
    pub last_event_at_ms: i64,
}
```

- [ ] **Step 3: Run cargo test + tsc**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1 && npx tsc --noEmit`

Expected: all tests pass; tsc clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/lib.rs claude-multiplex/src-tauri/src/commands.rs
git commit -m "feat(plan-5): lib.rs setup hydrates persisted sessions as Resumable rows"
```

---

## Task 13: Frontend — sidebar.ts close button + Resumable visual + body-click branching

**Files:**
- Modify: `claude-multiplex/src/sidebar.ts`
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Update STATE_TITLES with resumable entry**

Edit `claude-multiplex/src/sidebar.ts`. Add to the STATE_TITLES dictionary:

```ts
const STATE_TITLES: Record<string, string> = {
  spawning: "starting",
  idle: "idle",
  processing: "processing",
  waiting: "waiting",
  attention: "needs input",
  closed: "closed",
  error: "exited with error",
  resumable: "click to resume",
};
```

- [ ] **Step 2: Update buildRow with body-click branching + close button**

In the same file, replace `buildRow`:

```ts
function buildRow(session: SessionEntry): HTMLElement {
  const row = document.createElement("div");
  row.className = "session-row";
  row.dataset.sessionId = session.sessionId;
  row.dataset.uniq = crypto.randomUUID();
  row.addEventListener("click", () => {
    if (session.lastState === "resumable") {
      // Resumable rows resume on body click. The actual mount + invoke is
      // handled by sessions.ts (which has the panes container + listener
      // setup). We dispatch a custom event so sidebar.ts stays UI-only.
      window.dispatchEvent(
        new CustomEvent("cmx:resume-row-clicked", { detail: { sessionId: session.sessionId } })
      );
    } else {
      setActiveSession(session.sessionId);
    }
  });

  const line1 = document.createElement("div");
  line1.className = "row-line-1";

  const dot = document.createElement("span");
  dot.className = `row-dot state-${session.lastState}`;
  line1.appendChild(dot);

  const name = document.createElement("span");
  name.className = "row-name";
  name.textContent = session.name;
  line1.appendChild(name);

  const time = document.createElement("span");
  time.className = "row-time";
  time.textContent = formatTimeSince(Date.now() - session.lastEventAtMs);
  line1.appendChild(time);

  const close = document.createElement("span");
  close.className = "row-close";
  close.textContent = "×";
  close.title = "Close session";
  close.addEventListener("click", e => {
    e.stopPropagation();
    invoke("close_session", { sessionId: session.sessionId }).catch(err =>
      console.warn("close_session failed:", err)
    );
  });
  line1.appendChild(close);

  row.appendChild(line1);

  const statusText = document.createElement("div");
  statusText.className = "row-status-text";
  statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;
  row.appendChild(statusText);

  return row;
}
```

Add the imports at the top of sidebar.ts:

```ts
import { invoke } from "@tauri-apps/api/core";
```

- [ ] **Step 3: Update applyState to toggle .resumable class**

In the same file, update `applyState` to toggle the `.resumable` class on the row:

```ts
function applyState(row: HTMLElement, session: SessionEntry, active: string | null) {
  const dot = row.querySelector(".row-dot")!;
  dot.className = `row-dot state-${session.lastState}`;

  const statusText = row.querySelector(".row-status-text")!;
  statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;

  const time = row.querySelector(".row-time")!;
  time.textContent = formatTimeSince(Date.now() - session.lastEventAtMs);

  if (session.sessionId === active) row.classList.add("active");
  else row.classList.remove("active");

  if (session.lastState === "resumable") row.classList.add("resumable");
  else row.classList.remove("resumable");

  if (session.lastState === "closed" || session.lastState === "error") {
    requestAnimationFrame(() => row.classList.add("fading"));
  }
}
```

- [ ] **Step 4: Update styles.css**

Edit `claude-multiplex/src/styles.css`. Append:

```css
.session-row.resumable { opacity: 0.65; }
.session-row.resumable .row-status-text {
  font-style: italic;
  color: #888;
}

.row-dot.state-resumable {
  background: transparent;
  border: 1.5px solid #888;
  box-sizing: border-box;
}

.row-close {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #777;
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  border-radius: 3px;
  flex: 0 0 auto;
  margin-left: 4px;
  user-select: none;
}
.row-close:hover {
  background: #3a2222;
  color: #d77;
}
```

- [ ] **Step 5: Run tsc**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: zero errors.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src/sidebar.ts claude-multiplex/src/styles.css
git commit -m "feat(plan-5): sidebar — close button + body-click branching + Resumable visual"
```

---

## Task 14: Frontend — sessions.ts addSession differentiation + mountLiveSession + mountAndResumeSession

**Files:**
- Modify: `claude-multiplex/src/sessions.ts`

- [ ] **Step 1: Extract mountLiveSession from current addSession body**

Edit `claude-multiplex/src/sessions.ts`. Refactor: extract the existing addSession's BODY (everything that mounts the xterm, sets up listeners, hydrates scrollback, calls mark_session_ready, etc.) into a new helper `mountLiveSession(payload, panesContainer)`. The new addSession just dispatches based on payload.state:

```ts
export async function addSession(
  payload: SessionAddedPayload,
  panesContainer: HTMLElement,
): Promise<void> {
  if (sessions.has(payload.session_id)) return;

  if (payload.state === "resumable") {
    // Lightweight: register entry without xterm or listeners. Resources are
    // mounted on demand when the user body-clicks the row (mountAndResumeSession).
    const entry: SessionEntry = {
      sessionId: payload.session_id,
      name: payload.name,
      paneEl: null as unknown as HTMLDivElement,
      termHandle: null as unknown as TerminalHandle,
      lastState: payload.state,
      claudeSessionId: payload.claude_session_id,
      addedAtMs: Date.now(),
      lastEventAtMs: payload.last_event_at_ms,
      unlistens: { data: () => {}, exit: () => {}, state: () => {} },
    };
    sessions.set(payload.session_id, entry);
    addSessionRow(entry);
    return;
  }

  await mountLiveSession(payload, panesContainer);
}

async function mountLiveSession(
  payload: SessionAddedPayload,
  panesContainer: HTMLElement,
): Promise<void> {
  // ... move the entire current addSession body here, unchanged ...
}
```

The exact body is the existing addSession code from `const paneEl = document.createElement(...)` through `setActiveSession(payload.session_id);` — copy it verbatim into mountLiveSession.

- [ ] **Step 2: Add mountAndResumeSession helper**

Append in sessions.ts (after mountLiveSession):

```ts
export async function mountAndResumeSession(
  sessionId: string,
  panesContainer: HTMLElement,
): Promise<void> {
  const entry = sessions.get(sessionId);
  if (!entry || entry.paneEl) {
    // No record OR already mounted — nothing to do.
    return;
  }

  // Mount xterm + pane and subscribe listeners (mirrors mountLiveSession's
  // setup, just without re-creating the SessionEntry — we update the
  // existing one in place).
  const paneEl = document.createElement("div");
  paneEl.className = "pane";
  paneEl.dataset.sessionId = sessionId;
  paneEl.style.display = "none";
  panesContainer.appendChild(paneEl);

  const termHandle = mountTerminal(paneEl);

  // Clipboard wiring (Ctrl+V/Ctrl+C) — same as mountLiveSession.
  termHandle.term.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    if (event.type !== "keydown") return true;
    if (event.key === "Escape" && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      const e = sessions.get(sessionId);
      if (e && (e.lastState === "processing" || e.lastState === "attention")) {
        invoke("mark_interrupt", { sessionId }).catch(err =>
          console.warn("mark_interrupt failed:", err),
        );
      }
      return true;
    }
    if (!event.ctrlKey || event.shiftKey || event.altKey) return true;
    if (event.key === "v" || event.key === "V") {
      (async () => {
        try {
          const text = await readText();
          if (text) {
            const bytes = Array.from(new TextEncoder().encode(text));
            await invoke("pty_write", { sessionId, data: bytes });
          }
        } catch (e) {
          console.warn("clipboard paste failed:", e);
        }
      })();
      return false;
    }
    if (event.key === "c" || event.key === "C") {
      const term = termHandle.term;
      if (term.hasSelection()) {
        (async () => {
          try {
            await writeText(term.getSelection());
            term.clearSelection();
          } catch (e) {
            console.warn("clipboard copy failed:", e);
          }
        })();
        return false;
      }
      return true;
    }
    return true;
  });

  termHandle.term.onData(async data => {
    const bytes = Array.from(new TextEncoder().encode(data));
    try {
      await invoke("pty_write", { sessionId, data: bytes });
    } catch (e) {
      console.warn("pty_write failed:", e);
    }
  });

  termHandle.term.onResize(({ cols, rows }) => {
    invoke("pty_resize", { sessionId, cols, rows }).catch(e =>
      console.warn("pty_resize failed:", e),
    );
  });

  // Subscribe per-session listeners.
  const unlistenData = await listen<number[]>(`pty:data:${sessionId}`, e => {
    termHandle.term.write(new Uint8Array(e.payload));
  });
  const unlistenExit = await listen(`pty:exit:${sessionId}`, () => {
    termHandle.term.writeln("\r\n[process exited]");
    termHandle.term.options.cursorBlink = false;
    termHandle.term.write("\x1b[?25l");
  });
  const unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${sessionId}`,
    e => {
      const updated = sessions.get(sessionId);
      if (!updated) return;
      updated.lastState = e.payload.state;
      updated.claudeSessionId = e.payload.claude_session_id;
      updated.lastEventAtMs = Date.now();
      updateSessionRow(updated);
    },
  );

  // Mutate the existing entry in place.
  entry.paneEl = paneEl;
  entry.termHandle = termHandle;
  entry.unlistens = { data: unlistenData, exit: unlistenExit, state: unlistenState };

  // Trigger backend resume — backend spawns PTY, dispatches ResumeClicked.
  try {
    await invoke("resume_session", { sessionId });
  } catch (e) {
    console.warn("resume_session failed:", e);
  }

  // Mark session ready so backend's emitter thread starts pumping.
  try {
    await invoke("mark_session_ready", { sessionId });
  } catch (e) {
    console.warn("mark_session_ready failed:", e);
  }

  setActiveSession(sessionId);
}
```

- [ ] **Step 3: Wire the cmx:resume-row-clicked event listener in main.ts**

This step happens in Task 15 (main.ts changes). For now just verify tsc clean:

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: zero errors.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/sessions.ts
git commit -m "feat(plan-5): sessions.ts addSession differentiates live vs resumable; mountAndResumeSession helper"
```

---

## Task 15: Frontend — main.ts resume listener + setActiveSession(null) post-hydrate

**Files:**
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Wire cmx:resume-row-clicked handler**

Edit `claude-multiplex/src/main.ts`. After the `await hydrateFromBackend(panes);` call, add:

```ts
  // Resumable rows dispatch this event when body-clicked. mountAndResumeSession
  // creates the xterm/pane/listeners and invokes the backend resume_session.
  window.addEventListener("cmx:resume-row-clicked", (e: Event) => {
    const detail = (e as CustomEvent<{ sessionId: string }>).detail;
    mountAndResumeSession(detail.sessionId, panes).catch(err =>
      console.warn("mountAndResumeSession failed:", err)
    );
  });

  // After hydrate, no row is auto-active (Plan 5 spec — user must explicitly
  // click a Resumable row to mount + resume). Live sessions from the previous
  // app instance won't exist; only Resumable rows from disk.
  setActiveSession(null);
```

Add the import:

```ts
import { mountAndResumeSession, setActiveSession } from "./sessions";
```

- [ ] **Step 2: Run tsc**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: zero errors.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/main.ts
git commit -m "feat(plan-5): main.ts wires cmx:resume-row-clicked + setActiveSession(null) post-hydrate"
```

---

## Task 16: e2e/wdio.conf.ts WebView2 LOCK cleanup

**Files:**
- Modify: `claude-multiplex/e2e/wdio.conf.ts`

- [ ] **Step 1: Add LOCK file cleanup to onPrepare**

Edit `claude-multiplex/e2e/wdio.conf.ts`. Find the `onPrepare` hook. After the existing `taskkill` step (which kills stale claude-multiplex.exe), add:

```ts
  // WebView2 leaves a Default/LOCK file when killed mid-run. The file
  // blocks WebView2 startup on subsequent runs, hanging the suite.
  // Per-database LOCKs under Default/<dbname>/LOCK are normal LevelDB
  // locks and must NOT be touched.
  const fs = await import("node:fs");
  const path = await import("node:path");
  const lockPath = path.join(
    process.env.LOCALAPPDATA ?? "",
    "com.claudemultiplex.app",
    "EBWebView",
    "Default",
    "LOCK",
  );
  try {
    fs.unlinkSync(lockPath);
    console.log(`[wdio.onPrepare] removed stale WebView2 LOCK: ${lockPath}`);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[wdio.onPrepare] LOCK cleanup failed:`, e);
    }
  }
```

- [ ] **Step 2: Run tsc on the e2e package**

Run: `cd claude-multiplex/e2e && npx tsc --noEmit`

Expected: zero errors.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/wdio.conf.ts
git commit -m "fix(plan-5): wdio.conf.ts onPrepare clears stale WebView2 Default/LOCK"
```

---

## Task 17: Integration test — persistence_pipeline.rs

**Files:**
- Create: `claude-multiplex/src-tauri/tests/persistence_pipeline.rs`

- [ ] **Step 1: Write the test**

Create `claude-multiplex/src-tauri/tests/persistence_pipeline.rs`:

```rust
//! Integration test: write → load → delete round trip via the persistence module.
//! Verifies the on-disk format survives unmodified (timestamp, args, env, etc.).

#![cfg(target_os = "windows")]

use claude_multiplex_lib::persistence::{self, PersistedSession};
use tempfile::TempDir;

fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
    let dir = TempDir::new().expect("tempdir");
    let prev = std::env::var("LOCALAPPDATA").ok();
    std::env::set_var("LOCALAPPDATA", dir.path());
    f();
    match prev {
        Some(v) => std::env::set_var("LOCALAPPDATA", v),
        None => std::env::remove_var("LOCALAPPDATA"),
    }
}

fn sample(id: &str) -> PersistedSession {
    PersistedSession {
        session_id: id.to_string(),
        claude_session_id: Some("abc-123".to_string()),
        name: "test".to_string(),
        cwd: "C:\\test".to_string(),
        cmd: "cmd.exe".to_string(),
        args: vec!["/c".to_string(), "claude".to_string()],
        env: vec![("KEY".to_string(), "value".to_string())],
        last_event_at_ms: 1714820000000,
        state: "idle".to_string(),
    }
}

#[test]
fn round_trip_preserves_all_fields() {
    with_tmp_local_appdata(|| {
        let r = sample("session-A");
        persistence::write(&r).expect("write");
        let loaded = persistence::load_all().expect("load_all");
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0], r);
    });
}

#[test]
fn delete_removes_file() {
    with_tmp_local_appdata(|| {
        let r = sample("session-A");
        persistence::write(&r).expect("write");
        persistence::delete("session-A").expect("delete");
        let loaded = persistence::load_all().expect("load_all");
        assert!(loaded.is_empty(), "expected no records after delete");
    });
}

#[test]
fn load_all_returns_multiple_records_in_arbitrary_order() {
    with_tmp_local_appdata(|| {
        for id in &["a", "b", "c"] {
            persistence::write(&sample(id)).expect("write");
        }
        let mut loaded = persistence::load_all().expect("load_all");
        loaded.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        let ids: Vec<&str> = loaded.iter().map(|p| p.session_id.as_str()).collect();
        assert_eq!(ids, vec!["a", "b", "c"]);
    });
}
```

- [ ] **Step 2: Run the test**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --test persistence_pipeline -- --test-threads=1`

Expected: 3 passed.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/tests/persistence_pipeline.rs
git commit -m "test(plan-5): integration test for persistence write/load/delete round trip"
```

---

## Task 18: Integration test — resume_pipeline.rs

**Files:**
- Create: `claude-multiplex/src-tauri/tests/resume_pipeline.rs`

- [ ] **Step 1: Write the test**

Create `claude-multiplex/src-tauri/tests/resume_pipeline.rs`:

```rust
//! Integration test: persistence + resume args construction.
//!
//! Drops a JSON record on disk → calls persistence::load_all → asserts the
//! returned record has the expected fields, including claude_session_id
//! that would be appended as `--resume <id>` by the resume_session command.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::persistence::{self, PersistedSession};
use tempfile::TempDir;

#[test]
fn load_all_returns_record_with_claude_session_id_for_resume() {
    let dir = TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", dir.path());

    let r = PersistedSession {
        session_id: "uuid-1".to_string(),
        claude_session_id: Some("claude-uuid-abc".to_string()),
        name: "my-repo".to_string(),
        cwd: "C:\\repo".to_string(),
        cmd: "cmd.exe".to_string(),
        args: vec!["/c".to_string(), "claude".to_string(), "--model".to_string(), "opus".to_string()],
        env: vec![],
        last_event_at_ms: 1714820000000,
        state: "idle".to_string(),
    };
    persistence::write(&r).expect("write");

    let loaded = persistence::load_all().expect("load_all");
    assert_eq!(loaded.len(), 1);
    let p = &loaded[0];
    assert_eq!(p.session_id, "uuid-1");
    assert_eq!(p.claude_session_id.as_deref(), Some("claude-uuid-abc"));

    // Construct resume args as resume_session would.
    let mut resume_args = p.args.clone();
    if let Some(id) = p.claude_session_id.as_ref() {
        resume_args.push("--resume".to_string());
        resume_args.push(id.clone());
    }
    assert_eq!(
        resume_args,
        vec!["/c", "claude", "--model", "opus", "--resume", "claude-uuid-abc"]
    );
}

#[test]
fn no_claude_session_id_skips_resume_flag() {
    let dir = TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", dir.path());

    let r = PersistedSession {
        session_id: "uuid-2".to_string(),
        claude_session_id: None,
        name: "fresh".to_string(),
        cwd: ".".to_string(),
        cmd: "cmd.exe".to_string(),
        args: vec!["/c".to_string(), "claude".to_string()],
        env: vec![],
        last_event_at_ms: 0,
        state: "spawning".to_string(),
    };
    persistence::write(&r).expect("write");

    let loaded = persistence::load_all().expect("load_all");
    let p = &loaded[0];

    // No claude_session_id → resume args = original args verbatim.
    let mut resume_args = p.args.clone();
    if let Some(id) = p.claude_session_id.as_ref() {
        resume_args.push("--resume".to_string());
        resume_args.push(id.clone());
    }
    assert_eq!(resume_args, vec!["/c", "claude"]);
}
```

- [ ] **Step 2: Run the test**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --test resume_pipeline -- --test-threads=1`

Expected: 2 passed.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/tests/resume_pipeline.rs
git commit -m "test(plan-5): integration test for resume args construction with/without claude_session_id"
```

---

## Task 19: E2E spec — persistence-write.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/persistence-write.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/persistence-write.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

function persistenceDir(): string {
  return path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "sessions",
  );
}

describe("persistence — write JSON file on spawn", () => {
  it("creates a session_id.json file with the expected fields", async () => {
    await wait(1500);
    await $("#spawn").waitForExist({ timeout: 30000 });

    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");
    expect(sessionId).to.be.a("string");

    // Wait for the file to land on disk.
    const filePath = path.join(persistenceDir(), `${sessionId}.json`);
    await browser.waitUntil(() => Promise.resolve(fs.existsSync(filePath)), {
      timeout: 5000,
      timeoutMsg: `expected ${filePath} to exist`,
    });

    const json = JSON.parse(fs.readFileSync(filePath, "utf8"));
    expect(json.session_id).to.equal(sessionId);
    expect(json.cwd).to.equal("C:\\Windows");
    expect(json.cmd).to.equal("cmd.exe");
    expect(json.args).to.deep.equal(["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"]);
  });
});
```

- [ ] **Step 2: Run the spec**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/persistence-write.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/persistence-write.e2e.ts
git commit -m "test(plan-5): e2e — persistence file written on spawn"
```

---

## Task 20: E2E spec — persistence-delete-on-close.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/persistence-delete-on-close.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/persistence-delete-on-close.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

function persistenceDir(): string {
  return path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "sessions",
  );
}

describe("persistence — delete file when session closes", () => {
  it("removes session_id.json after ✕ button click on a live row", async () => {
    await wait(1500);
    await $("#spawn").waitForExist({ timeout: 30000 });

    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");
    const filePath = path.join(persistenceDir(), `${sessionId}.json`);

    // File exists.
    await browser.waitUntil(() => Promise.resolve(fs.existsSync(filePath)), {
      timeout: 5000,
      timeoutMsg: `expected ${filePath} to exist before close`,
    });

    // Click the row's ✕ button.
    const closeBtn = await row.$(".row-close");
    await closeBtn.click();

    // File is gone within ~5s (dispatch_event delete + 3s removal timer).
    await browser.waitUntil(() => Promise.resolve(!fs.existsSync(filePath)), {
      timeout: 8000,
      timeoutMsg: `expected ${filePath} to be deleted after close`,
    });
  });
});
```

- [ ] **Step 2: Run the spec**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/persistence-delete-on-close.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/persistence-delete-on-close.e2e.ts
git commit -m "test(plan-5): e2e — persistence file deleted on session close"
```

---

## Task 21: E2E spec — close-session.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/close-session.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/close-session.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("close_session — per-row ✕ closes only the targeted session", () => {
  it("clicking ✕ on row A removes A from the sidebar; B stays", async () => {
    await wait(1500);
    await $("#spawn").waitForExist({ timeout: 30000 });

    // Spawn two sessions in different cwds.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();
    await wait(500);

    await $("#cwd").setValue("C:\\Windows\\System32");
    await $("#spawn").click();
    await wait(500);

    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2);
    const idA = (await rows[0].getAttribute("data-session-id")) ?? "";
    const idB = (await rows[1].getAttribute("data-session-id")) ?? "";

    // Click A's ✕.
    const closeA = await rows[0].$(".row-close");
    await closeA.click();

    // Row A removed within ~5s; B remains.
    await browser.waitUntil(
      async () => {
        const a = await $(`.session-row[data-session-id="${idA}"]`);
        return !(await a.isExisting());
      },
      { timeout: 8000, timeoutMsg: "expected row A to be removed" },
    );
    const b = await $(`.session-row[data-session-id="${idB}"]`);
    expect(await b.isExisting()).to.equal(true, "expected row B to still exist");
  });
});
```

- [ ] **Step 2: Run the spec**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/close-session.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/close-session.e2e.ts
git commit -m "test(plan-5): e2e — per-row ✕ button only closes the targeted session"
```

---

## Task 22: E2E spec — transition-arms.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/transition-arms.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/transition-arms.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

interface RuntimeJson { port: number; token: string; }

function readRuntimeJson(): RuntimeJson {
  const p = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "runtime.json",
  );
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

describe("state-machine transition arms (Plan 5 fixes)", () => {
  it("(Waiting, Notification) -> Attention", async () => {
    await wait(1500);
    await $("#spawn").waitForExist({ timeout: 30000 });

    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 120 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");

    const rt = readRuntimeJson();
    const url = `http://127.0.0.1:${rt.port}/hook`;
    const headers = {
      authorization: `Bearer ${rt.token}`,
      "content-type": "application/json",
    };

    // Drive Spawning → Idle → Processing → Waiting.
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) {
      const r = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ session_id: sessionId, event }),
      });
      expect(r.status).to.equal(200);
    }

    // Now Waiting. Fire Notification — should transition to Attention.
    const r = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ session_id: sessionId, event: "Notification" }),
    });
    expect(r.status).to.equal(200);

    await browser.waitUntil(
      async () => {
        const dot = await $(`.session-row[data-session-id="${sessionId}"] .row-dot`);
        const cls = (await dot.getAttribute("class")) ?? "";
        return cls.includes("state-attention");
      },
      { timeout: 5000, timeoutMsg: "expected dot to transition to state-attention" },
    );
  });
});
```

- [ ] **Step 2: Run the spec**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/transition-arms.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/transition-arms.e2e.ts
git commit -m "test(plan-5): e2e — (Waiting, Notification) transition arm"
```

---

## Task 23: Pre-flight verification

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace (parallel)**

Run: `cd claude-multiplex && cargo test --workspace`

Expected: all tests pass with default thread count (no --test-threads=1 needed for the unit tests; the persistence + dispatch tests use the with_tmp_local_appdata pattern which mutates env vars, so they may transiently flake — re-run if so). The integration tests (persistence_pipeline, resume_pipeline, hook_pipeline, lifecycle_pipeline, multi_session_pipeline, scrollback_hydrate, job_object_pipeline) each run as separate processes with their own LOCALAPPDATA, so they're inherently isolated.

If `cargo test` fails on cert/SSL, set `CARGO_HTTP_CHECK_REVOKE=false`.

- [ ] **Step 2: TypeScript clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: zero errors.

- [ ] **Step 3: Build self-contained debug binary**

Run: `cd claude-multiplex && npm run tauri build -- --debug --no-bundle`

Expected: builds `claude-multiplex/target/debug/claude-multiplex.exe`.

- [ ] **Step 4: Run full E2E suite**

Run: `cd claude-multiplex/e2e && npm run e2e`

Expected: 11 specs pass (Plan 4's 7 + Plan 5's 4 new).

- [ ] **Step 5: Verify zero `eprintln!` in production code**

Run:
```bash
grep -rn "eprintln!" claude-multiplex/src-tauri/src/
```

Expected: only the intentional fallback in `lib.rs` (when tracing init fails) — same as Plan 4.

- [ ] **Step 6: Commit if any verification work introduced fixes**

If any flake-fixes or last-minute corrections, commit them. If clean, skip.

---

## Task 24: Manual smoke + spike-results doc

**Files:**
- Create: `docs/superpowers/spike-results/<date>-plan-5-smoke.md` (use today's date)

- [ ] **Step 1: Launch dev server + walk smoke checklist**

Run: `cd claude-multiplex && npm run tauri dev`

Walk through these steps in the running app:

1. Spawn 2 sessions with different cwds. Confirm both rows appear with the right names.
2. Close the app gracefully (Alt+F4 or window-close button). Reopen via `npm run tauri dev`.
3. Confirm both rows reappear in the sidebar as Resumable: dimmed (opacity 0.65), outlined-circle dot, "click to resume" status text. No active session.
4. Click row A's body. Confirm transitions Resumable → Spawning → Idle (real claude required) OR Resumable → Spawning → Error (if claude fails, expected: row fades + removed). For the smoke test, real claude resume is the goal.
5. Click row B's ✕. Confirm row removes immediately (no fade — Resumable rows have no live to terminate).
6. Confirm tracing log file at `%LOCALAPPDATA%\ClaudeMultiplex\logs\` shows hydrate count + lifecycle events.
7. Test the (Processing, PostToolUse) silenced warning — drive a real claude session through tool calls, check log for absence of `WARN: no transition defined` lines.
8. Test the (Waiting, Notification) arm — already covered by `transition-arms.e2e.ts`, but visual verification: drive claude to Waiting, trigger a permission prompt; confirm dot goes to Attention.

- [ ] **Step 2: Write the spike-results doc**

Create `docs/superpowers/spike-results/<date>-plan-5-smoke.md` mirroring Plan 4's structure (`2026-05-02-plan-4-smoke.md`):

```markdown
# Plan 5 Smoke Verification — <date>

**Spec:** `docs/superpowers/specs/2026-05-05-claude-multiplex-plan-5-persistence-resume.md`
**Plan:** `docs/superpowers/plans/2026-05-05-claude-multiplex-plan-5-persistence-resume.md`
**Tester:** jeastaugh
**Branch / HEAD:** `feat/plan-5-persistence-resume` / `<commit>`

## Summary

PASS | PARTIAL | FAIL — fill in.

## Pre-flight (T23)

- [ ] cargo test --workspace passes
- [ ] tsc --noEmit clean
- [ ] e2e suite (11 specs) passes
- [ ] tauri build --debug --no-bundle succeeds
- [ ] zero unintentional eprintln!

## Step 1: Persistence write on spawn

[fill in observations]

## Step 2: Close app, reopen, hydrate as Resumable

[fill in observations]

## Step 3: Body-click resume

[fill in observations]

## Step 4: ✕ on Resumable row removes immediately

[fill in observations]

## Step 5: ✕ on live row triggers existing fade-and-remove

[fill in observations]

## Step 6: (Processing, PostToolUse) — no warning spam

[fill in observations]

## Step 7: (Waiting, Notification) → Attention

[fill in observations]

## Plan 6 follow-ups

- "New claude session" button + cwd prompt + settings-driven args
- Sidecar bundling for release
- Disk-based scrollback persistence (if desired)
- Multi-pane grid + layout modes
- Auto-prune Resumable rows by age
- Right-click context menu on rows (delete, duplicate, etc.)

## Residual debt
```

- [ ] **Step 3: Commit smoke doc**

```bash
git add docs/superpowers/spike-results/<date>-plan-5-smoke.md
git commit -m "docs(plan-5): smoke verification — <PASS|PARTIAL|FAIL>"
```

- [ ] **Step 4: Push branch + open PR (or merge directly per user preference)**

```bash
git push -u origin feat/plan-5-persistence-resume
```

If merging directly per user preference (Plan 4 pattern):

```bash
git checkout master
git merge --no-ff feat/plan-5-persistence-resume -m "Merge plan 5: session persistence + lazy resume

Per-session JSON files at %LOCALAPPDATA%/ClaudeMultiplex/sessions.
New State::Resumable + HookEvent::ResumeClicked. SessionRecord
refactored with live: Option<LiveSession>. Per-row ✕ replaces top-bar
Kill (kept dev-only). Body-click on Resumable spawns claude --resume
against the persisted session. Plus 4 small Plan 4 carryovers:
(Processing, PostToolUse) and (Waiting, Notification) transition arms,
watcher pid-match check (replaces user_killed flag), WebView2 LOCK
cleanup in e2e onPrepare."
```

---

## Plan complete

All Plan 5 work shipped:
1. Per-session JSON persistence (continuous writes, atomic-rename)
2. New State::Resumable + HookEvent::ResumeClicked + 3 transition arms
3. SessionRecord refactor — LiveSession sub-struct
4. close_session command (replaces pty_kill); resume_session command (new)
5. lib.rs setup hydrates persisted records as Resumable rows
6. Per-row ✕ button + Resumable visual + body-click branching
7. Watcher pid-match check (replaces user_killed flag plan)
8. WebView2 LOCK cleanup in e2e

Plan 6 picks up: "new claude session" button + cwd prompt + settings-driven args, multi-pane grid + layout modes, sidecar bundling for release builds.
