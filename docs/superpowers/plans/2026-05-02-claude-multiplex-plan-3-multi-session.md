# Claude Multiplex Plan 3 — Multi-Session Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable multiple concurrent Claude sessions in one app window with a sidebar listing active sessions; clicking a row makes that session the visible pane.

**Architecture:** Backend gets `lifecycle.rs` (a 3-second deferred-removal timer for closed/error sessions) plus PTY-exit-code detection in spawn_pty's emitter thread plus `session:added` / `session:removed` event channels plus a `list_sessions` command for app-startup hydration. Frontend pluralizes its session-state model: a `Map<sessionId, SessionEntry>` in a new `sessions.ts` module, sidebar rendering split into `sidebar.ts`, and `main.ts` reduced to wiring + global listeners. Layout switches from single-pane to sidebar-plus-stacked-panes (`display:none` on inactive). End-to-end tests via `tauri-driver` + WebdriverIO at `claude-multiplex/e2e/` cover spawn-multi / lifecycle / list-sessions-rehydrate.

**Tech Stack:** Rust 1.82+ · Tauri 2 · `portable-pty` · `tokio` · `axum` · `tracing` · TypeScript 5 · Vite 5 · `@xterm/xterm` 5 · `@tauri-apps/api` 2.11 · `tauri-driver` · WebdriverIO 9 · `@wdio/cli` · `@wdio/local-runner` · `@wdio/mocha-framework` · `chai`

**Spec reference:** `docs/superpowers/specs/2026-05-02-claude-multiplex-plan-3-multi-session.md`
**Parent design:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`

---

## File Structure

After Plan 3 completes:

```
claude-multiplex/
├── Cargo.toml                                 unchanged
├── package.json                               unchanged
├── e2e/                                       NEW — separate npm workspace for E2E
│   ├── package.json
│   ├── tsconfig.json
│   ├── wdio.conf.ts
│   └── specs/
│       ├── spawn-multi.e2e.ts
│       ├── lifecycle.e2e.ts
│       └── list-sessions-rehydrate.e2e.ts
├── src-tauri/
│   ├── Cargo.toml                             unchanged
│   ├── src/
│   │   ├── main.rs                            unchanged
│   │   ├── lib.rs                             modified — wire RemovedEmit; register list_sessions
│   │   ├── commands.rs                        modified — session:added emit, exit-code-aware emitter, schedule_removal calls, list_sessions
│   │   ├── pty.rs                             modified — wait_exit_code()
│   │   ├── paths.rs                           unchanged
│   │   ├── state_store.rs                     modified — last_event_at_ms (i64) replaces Instant; now_ms() helper
│   │   ├── hook_server.rs                     modified — schedule_removal on Closed/Error
│   │   ├── settings_patcher.rs                unchanged
│   │   └── lifecycle.rs                       NEW — schedule_removal + RemovedEmit
│   └── tests/
│       ├── hook_pipeline.rs                   modified — last_event_at_ms migration
│       ├── multi_session_pipeline.rs          NEW
│       └── lifecycle_pipeline.rs              NEW
├── src/                                       Frontend
│   ├── main.ts                                rewritten — wiring + global listeners (~80 lines)
│   ├── sessions.ts                            NEW — Map<sessionId, SessionEntry>
│   ├── sidebar.ts                             NEW — renderSidebar + click handlers
│   ├── terminal.ts                            unchanged
│   └── styles.css                             modified — sidebar + panes layout
├── index.html                                 modified — #layout / #sidebar / #panes structure
└── docs/superpowers/spike-results/
    └── 2026-05-02-plan-3-smoke.md             NEW — manual visual checklist results
```

**Responsibilities:**

- `state_store.rs` continues to own session truth. New helper `now_ms()` for Unix-ms timestamps. `SessionRecord.last_event_at` becomes `last_event_at_ms: i64`.
- `lifecycle.rs` owns deferred-removal: `schedule_removal(store, emit, session_id)` spawns a 3-second timer; idempotent removal; calls a caller-supplied emit closure on completion.
- `commands.rs` (already large after Plan 2) gains: `session:added` emit on spawn; an exit-code-aware emitter thread that dispatches `SessionEnd`/`ChildExitNonZero` after PTY EOF; `schedule_removal` calls in `pty_kill`; new `list_sessions` command + `SessionInfo` struct.
- `hook_server.rs` gains a single line: call `schedule_removal` whenever a transition lands on `Closed` or `Error`.
- Frontend split: `sessions.ts` owns the session map and per-session listener lifecycle; `sidebar.ts` owns DOM rendering + click handling; `main.ts` is glue (DOMContentLoaded, bar handlers, global `session:added` / `session:removed` listeners, app-startup hydration via `list_sessions`).
- `e2e/` is a separate npm workspace (own `package.json`) so its devDependencies don't pollute the main app's tree. Driven by `tauri-driver` + WebdriverIO; not wired into CI.

---

## Task 1: `lifecycle.rs` module + `last_event_at_ms` migration

**Files:**
- Create: `claude-multiplex/src-tauri/src/lifecycle.rs`
- Modify: `claude-multiplex/src-tauri/src/state_store.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/hook_server.rs`
- Modify: `claude-multiplex/src-tauri/tests/hook_pipeline.rs`

This task does two intertwined changes that must land together: introduce the `lifecycle::schedule_removal` helper, and migrate `SessionRecord.last_event_at` from `Instant` (monotonic, can't serialize) to `last_event_at_ms: i64` (Unix ms, serializable, used by sidebar "12s ago" display).

- [ ] **Step 1: Add `now_ms()` helper to `state_store.rs`**

Open `claude-multiplex/src-tauri/src/state_store.rs`. Add at the top of the file (after the existing `use` statements):

```rust
/// Wall-clock Unix milliseconds. Used everywhere we need a serializable timestamp
/// (sidebar's "12s ago", session:added/state event payloads, list_sessions output).
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
```

- [ ] **Step 2: Change `SessionRecord.last_event_at` to `last_event_at_ms`**

In the same file, find the existing `SessionRecord` struct (it has `state`, `last_event_at`, `claude_session_id`, `pty`). Change `last_event_at: Instant` to `last_event_at_ms: i64`. Remove the `use std::time::Instant;` import if it's now unused (check for other usages first).

The struct should now look like:

```rust
pub struct SessionRecord {
    pub state: State,
    pub last_event_at_ms: i64,
    pub claude_session_id: Option<String>,
    pub pty: PtySession,
}
```

- [ ] **Step 3: Update every site that wrote to `last_event_at`**

Search the workspace for `last_event_at` references:

```bash
cd claude-multiplex && grep -rn "last_event_at" --include="*.rs" src-tauri/
```

Update each site to use the new field name + `now_ms()`:

In `commands.rs`'s `spawn_pty`, find:
```rust
sessions.insert(session_id.clone(), SessionRecord {
    state: State::Spawning,
    last_event_at: Instant::now(),
    claude_session_id: None,
    pty: session,
});
```
Change to:
```rust
sessions.insert(session_id.clone(), SessionRecord {
    state: State::Spawning,
    last_event_at_ms: state_store::now_ms(),
    claude_session_id: None,
    pty: session,
});
```

In `commands.rs`'s `pty_kill`, find `record.last_event_at = Instant::now();` → change to `record.last_event_at_ms = state_store::now_ms();`. Same for `mark_interrupt`.

Remove the `use std::time::Instant;` line at the top of `commands.rs` if no other uses remain.

In `hook_server.rs`'s `handle_hook`, find `record.last_event_at = Instant::now();` → change to `record.last_event_at_ms = state_store::now_ms();`. Remove the `Instant` import if unused.

In `tests/hook_pipeline.rs`, find the SessionRecord literal:
```rust
SessionRecord {
    state: State::Spawning,
    last_event_at: Instant::now(),
    ...
}
```
Change to `last_event_at_ms: claude_multiplex_lib::state_store::now_ms()`. Remove the `Instant` import if unused.

- [ ] **Step 4: Create `claude-multiplex/src-tauri/src/lifecycle.rs`**

```rust
use crate::state_store::Store;
use std::sync::Arc;
use std::time::Duration;

/// Callback invoked after a session is removed from the store. Production wiring
/// passes a closure that emits a Tauri `session:removed` event; tests pass a
/// recording closure that pushes session_ids into a `Vec`.
pub type RemovedEmit = Arc<dyn Fn(&str) + Send + Sync>;

/// Schedule a session record for removal 3 seconds from now. Idempotent: if the
/// record is already gone (e.g., concurrent `pty_kill` already removed it), the
/// emit callback still fires once (with the session_id) so the frontend's
/// `session:removed` listener consistently runs.
///
/// The 3-second delay matches the spec's "Row fades out and is removed from the
/// sidebar after ~3s" behavior — backend keeps the record around long enough
/// for the frontend to play its fade animation.
pub fn schedule_removal(store: Arc<Store>, emit: RemovedEmit, session_id: String) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let _was_present = store
            .sessions
            .lock()
            .map(|mut sessions| sessions.remove(&session_id).is_some())
            .unwrap_or(false);
        emit(&session_id);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state_store::{SessionRecord, State, Store};
    use std::sync::Mutex;

    #[tokio::test]
    async fn removal_timer_fires_and_calls_emit() {
        // Spawn a real (cheap) PTY so SessionRecord has a valid pty field.
        let (pty_session, _rx) = crate::pty::spawn(
            "cmd.exe",
            &["/c", "timeout", "30"],
            ".",
            &[],
            80,
            24,
        )
        .expect("spawn placeholder PTY");

        let store = Arc::new(Store::new());
        let session_id = "test-removal".to_string();
        store.sessions.lock().unwrap().insert(
            session_id.clone(),
            SessionRecord {
                state: State::Closed,
                last_event_at_ms: crate::state_store::now_ms(),
                claude_session_id: None,
                pty: pty_session,
            },
        );

        let recorded: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let recorded_clone = recorded.clone();
        let emit: RemovedEmit = Arc::new(move |id| {
            recorded_clone.lock().unwrap().push(id.to_string());
        });

        schedule_removal(store.clone(), emit, session_id.clone());

        // Wait long enough for the 3-second timer to fire plus a margin.
        tokio::time::sleep(Duration::from_millis(3500)).await;

        // Cleanup: kill the PTY in case it's still in the store (it shouldn't be).
        if let Some(record) = store.sessions.lock().unwrap().remove(&session_id) {
            let _ = record.pty.kill();
        }

        assert_eq!(*recorded.lock().unwrap(), vec![session_id.clone()]);
        assert!(store.sessions.lock().unwrap().get(&session_id).is_none());
    }

    #[tokio::test]
    async fn removal_emit_fires_even_if_already_removed() {
        let store = Arc::new(Store::new());
        let session_id = "phantom".to_string();
        // Don't insert anything — we simulate a record that was already removed
        // by a concurrent `pty_kill`. emit should still fire once.

        let recorded: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let recorded_clone = recorded.clone();
        let emit: RemovedEmit = Arc::new(move |id| {
            recorded_clone.lock().unwrap().push(id.to_string());
        });

        schedule_removal(store, emit, session_id.clone());
        tokio::time::sleep(Duration::from_millis(3500)).await;

        assert_eq!(*recorded.lock().unwrap(), vec![session_id]);
    }
}
```

- [ ] **Step 5: Wire `lifecycle` module + `RemovedEmit` production closure into `lib.rs`**

Open `claude-multiplex/src-tauri/src/lib.rs`. Add `pub mod lifecycle;` next to the other module declarations. Inside the `setup` closure, after the existing `EmitFn` is built, build the production `RemovedEmit` and `.manage()` it:

Find the existing block:
```rust
let emit_handle = app_handle.clone();
let emit: hook_server::EmitFn = Arc::new(move |change| {
    let event_name = format!("session:state:{}", change.session_id);
    if let Err(e) = emit_handle.emit(&event_name, &change) {
        tracing::warn!(error = ?e, event = %event_name, "emit failed");
    }
});
```

Add immediately after:
```rust
let removed_emit_handle = app_handle.clone();
let removed_emit: lifecycle::RemovedEmit = Arc::new(move |session_id: &str| {
    let payload = serde_json::json!({ "session_id": session_id });
    if let Err(e) = removed_emit_handle.emit("session:removed", &payload) {
        tracing::warn!(error = ?e, session_id = %session_id, "session:removed emit failed");
    }
});
app.manage(removed_emit);
```

(`.manage()` is method on `App`. The setup closure receives `&mut App`. Confirm by reading existing `setup` signature; if it takes `app: &mut App`, the call is `app.manage(...)`.)

- [ ] **Step 6: Run the new tests**

```bash
cd claude-multiplex && cargo test --workspace -p claude-multiplex --lib lifecycle:: -- --test-threads=1
```

Expected: 2 tests pass — `lifecycle::tests::removal_timer_fires_and_calls_emit` and `lifecycle::tests::removal_emit_fires_even_if_already_removed`. Each takes ~3.5s.

- [ ] **Step 7: Run full backend test suite to confirm migration didn't break anything**

```bash
cd claude-multiplex && cargo test --workspace -- --test-threads=1
```

Expected: 13 tests pass total (11 from Plan 2 + 2 new lifecycle tests). All pre-existing tests should still pass after the `last_event_at_ms` migration.

- [ ] **Step 8: Verify TypeScript still compiles**

```bash
cd claude-multiplex && npx tsc --noEmit
```

Expected: clean. (Frontend doesn't reference `last_event_at` yet, so this is a trivial sanity check.)

- [ ] **Step 9: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(lifecycle): schedule_removal helper + migrate last_event_at to i64 ms"
```

---

## Task 2: `PtySession::wait_exit_code()`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/pty.rs`

The PTY emitter thread (Task 3) needs to capture the child's exit code after the read loop ends. Adding the helper now keeps Task 3 focused on emitter changes.

- [ ] **Step 1: Add `wait_exit_code` method on `PtySession`**

Open `claude-multiplex/src-tauri/src/pty.rs`. Find the existing `impl PtySession` block (it has `write`, `resize`, `kill`). Add a new method:

```rust
    /// Block until the child process exits, returning its exit code (0 for clean
    /// exit, non-zero for crash/kill). Returns `None` if the underlying mutex is
    /// poisoned or the child handle is gone — callers treat that as "unknown,
    /// assume non-zero".
    pub fn wait_exit_code(&self) -> Option<i32> {
        let mut child = self.child.lock().ok()?;
        let status = child.wait().ok()?;
        Some(status.exit_code() as i32)
    }
```

- [ ] **Step 2: Add a unit test**

Append to the existing `#[cfg(test)] mod tests` block in `pty.rs`:

```rust
    #[test]
    #[cfg(windows)]
    fn child_exit_code_captured() {
        // Spawn a process that exits with a known non-zero code.
        let (session, rx) = spawn(
            "cmd.exe",
            &["/c", "exit 7"],
            ".",
            &[],
            80,
            24,
        )
        .expect("spawn cmd /c exit 7");

        // Drain stdout until EOF so the child has actually exited.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while std::time::Instant::now() < deadline {
            if rx.recv_timeout(std::time::Duration::from_millis(200)).is_err() {
                break;
            }
        }

        let code = session.wait_exit_code();
        assert_eq!(code, Some(7), "expected exit code 7, got {code:?}");
    }
```

- [ ] **Step 3: Run the test**

```bash
cd claude-multiplex && cargo test --workspace -p claude-multiplex --lib pty::tests::child_exit_code_captured -- --test-threads=1
```

Expected: PASS. (Takes <1s; cmd.exe spawn + 7-exit + drain is fast.)

- [ ] **Step 4: Confirm full test suite still green**

```bash
cd claude-multiplex && cargo test --workspace -- --test-threads=1
```

Expected: 14 tests pass (was 13 after Task 1 + 1 new exit-code test).

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri/src/pty.rs
git commit -m "feat(pty): wait_exit_code() captures child exit status"
```

---

## Task 3: `spawn_pty` — emit `session:added` + exit-code-aware emitter thread

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

Two coupled changes to `spawn_pty`:
1. After the SessionRecord is inserted, emit a `session:added` Tauri event with the session metadata. This is what drives the frontend's sidebar to add a new row.
2. The existing emitter thread (which pumps `pty:data:<id>` events) gets rewritten to also: on rx-channel-close (PTY EOF), call `wait_exit_code`, dispatch `SessionEnd`/`ChildExitNonZero` through `state_store::transition`, emit the resulting `session:state:<id>`, and call `schedule_removal`.

- [ ] **Step 1: Add imports needed for the changes**

Open `claude-multiplex/src-tauri/src/commands.rs`. Find the existing `use` block at the top. Add:

```rust
use crate::lifecycle::{self, RemovedEmit};
use serde::Serialize;
```

(The other imports — `Arc`, `tauri::AppHandle`, `Emitter`, etc. — are already present.)

- [ ] **Step 2: Define the `SessionInfo` payload struct**

Append to `commands.rs` (top-level, after the existing `#[tauri::command]` functions, before any helper functions):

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

This struct doubles as both the `session:added` event payload (state will always be `Spawning`) and the return type of `list_sessions` (Task 6).

- [ ] **Step 3: Add a `cwd_basename` helper**

Append to `commands.rs`:

```rust
fn cwd_basename(cwd: &str) -> String {
    if cwd.is_empty() {
        return "(no cwd)".into();
    }
    std::path::Path::new(cwd)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| cwd.to_string())
}
```

- [ ] **Step 4: Modify `spawn_pty` to emit `session:added` and rewrite the emitter thread**

In `spawn_pty`, find the block that constructs the SessionRecord and inserts it (this was just touched in Task 1). After the insert, before `Ok(session_id)`, add the session:added emit:

```rust
    // After the insert lock is dropped — emit session:added so the frontend can
    // create its SessionEntry / mount xterm / register per-session listeners.
    let info = SessionInfo {
        session_id: session_id.clone(),
        name: cwd_basename(&cwd),
        state: State::Spawning,
        claude_session_id: None,
        last_event_at_ms: state_store::now_ms(),
    };
    if let Err(e) = app.emit("session:added", &info) {
        tracing::warn!(error = ?e, session_id = %session_id, "session:added emit failed");
    }
```

Be careful with the lock scope — the existing code does `state.sessions.lock().map_err(...)?.insert(...)` which drops the lock at the semicolon. The new emit must be after that semicolon (no lock held).

Now the emitter thread. Find the existing block:

```rust
    let app_clone = app.clone();
    let event_name_clone = event_name.clone();
    thread::spawn(move || {
        while let Ok(chunk) = rx.recv() {
            let _ = app_clone.emit(&event_name_clone, &chunk);
        }
        let _ = app_clone.emit(
            &format!("pty:exit:{}", event_name_clone.split(':').last().unwrap_or("")),
            (),
        );
    });
```

(`event_name` and `event_name_clone` are the `pty:data:<id>` topic; the existing code uses `split(':').last()` to recover the session_id for the `pty:exit:<id>` emit. We're replacing all of this.)

Replace with:

```rust
    let app_clone = app.clone();
    let session_id_for_thread = session_id.clone();
    let store_for_thread: Arc<Store> = state.inner().clone();
    let removed_emit_for_thread: RemovedEmit = removed_emit.inner().clone();
    let pty_data_topic = format!("pty:data:{}", session_id_for_thread);
    let pty_exit_topic = format!("pty:exit:{}", session_id_for_thread);

    thread::spawn(move || {
        // 1. Pump bytes from the PTY's mpsc channel into the per-session pty:data topic.
        while let Ok(chunk) = rx.recv() {
            let _ = app_clone.emit(&pty_data_topic, &chunk);
        }

        // 2. Reader closed (PTY EOF). Emit the existing pty:exit signal first
        //    (frontend listener writes "[process exited]" to the terminal).
        let _ = app_clone.emit(&pty_exit_topic, ());

        // 3. Capture the child's exit code so we can decide between SessionEnd
        //    (clean exit, code 0) and ChildExitNonZero (crash / external kill).
        let exit_code = {
            let sessions = match store_for_thread.sessions.lock() {
                Ok(s) => s,
                Err(_) => return, // mutex poisoned; nothing more we can do
            };
            sessions
                .get(&session_id_for_thread)
                .and_then(|record| record.pty.wait_exit_code())
        };
        let event = match exit_code {
            Some(0) => HookEvent::SessionEnd,
            _ => HookEvent::ChildExitNonZero,
        };

        // 4. Dispatch through the state machine, emit session:state:<id>,
        //    then schedule the 3-second removal.
        {
            let mut sessions = match store_for_thread.sessions.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            if let Some(record) = sessions.get_mut(&session_id_for_thread) {
                let new_state = state_store::transition(record.state, event);
                record.state = new_state;
                record.last_event_at_ms = state_store::now_ms();

                let change = StateChange {
                    session_id: session_id_for_thread.clone(),
                    state: new_state,
                    claude_session_id: record.claude_session_id.clone(),
                };
                let event_name = format!("session:state:{}", session_id_for_thread);
                let _ = app_clone.emit(&event_name, &change);
            }
            // Lock drops here.
        }

        lifecycle::schedule_removal(
            store_for_thread,
            removed_emit_for_thread,
            session_id_for_thread,
        );
    });
```

- [ ] **Step 5: Update `spawn_pty`'s signature to accept the `RemovedEmit` from app state**

Find the `spawn_pty` signature:

```rust
#[tauri::command]
pub fn spawn_pty(
    app: AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    cmd: String,
    args: Vec<String>,
    cwd: String,
    env: Vec<(String, String)>,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
```

Add a `removed_emit` parameter:

```rust
#[tauri::command]
pub fn spawn_pty(
    app: AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    cmd: String,
    args: Vec<String>,
    cwd: String,
    env: Vec<(String, String)>,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
```

The frontend doesn't pass `removed_emit` — Tauri injects it automatically because we `.manage(removed_emit)` in lib.rs (Task 1).

- [ ] **Step 6: Verify it compiles**

```bash
cd claude-multiplex && cargo check --workspace
```

Expected: clean. The emitter thread refactor is the most error-prone change; pay attention to lifetime/move/clone errors and fix per Rust's suggestions.

- [ ] **Step 7: Run the full test suite — confirm Plan 2's pty test still passes**

```bash
cd claude-multiplex && cargo test --workspace -- --test-threads=1
```

Expected: 14 tests pass (same as after Task 2). The existing `pty::tests::spawn_cmd_echo_emits_hello` test exercises the emitter thread's data-pumping behavior and must still pass — this is the regression check that the rewritten emitter thread didn't break the data path.

- [ ] **Step 8: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri/src/commands.rs
git commit -m "feat(spawn): emit session:added; emitter dispatches SessionEnd/ChildExitNonZero on PTY EOF"
```

---

## Task 4: `pty_kill` uses `schedule_removal`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

Today `pty_kill` removes the SessionRecord synchronously. With Plan 3's fade-then-remove lifecycle, removal must go through the 3-second timer instead so the frontend has time to play its fade animation.

- [ ] **Step 1: Modify `pty_kill` to dispatch SessionEnd then schedule removal**

Find the current `pty_kill` function in `commands.rs`:

```rust
#[tauri::command]
pub fn pty_kill(
    app: AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    session_id: String,
) -> Result<(), String> {
    // Dispatch SessionEnd through the state machine first, so the dot updates to
    // Closed via the same listener path as every other transition.
    let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    {
        let Some(record) = sessions.get_mut(&session_id) else {
            return Err(format!("unknown session_id: {session_id}"));
        };
        let new_state = state_store::transition(record.state, HookEvent::SessionEnd);
        record.state = new_state;
        record.last_event_at_ms = state_store::now_ms();

        let change = StateChange {
            session_id: session_id.clone(),
            state: new_state,
            claude_session_id: record.claude_session_id.clone(),
        };
        let event_name = format!("session:state:{}", session_id);
        if let Err(e) = app.emit(&event_name, &change) {
            tracing::warn!(error = ?e, event = %event_name, "emit failed");
        }
    }

    // Now remove the record and kill the child.
    let record = sessions.remove(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    record.pty.kill().map_err(|e| format!("kill failed: {e}"))?;
    Ok(())
}
```

Replace with:

```rust
#[tauri::command]
pub fn pty_kill(
    app: AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    session_id: String,
) -> Result<(), String> {
    // Step 1: dispatch SessionEnd through the state machine and emit the
    // resulting state change. The record stays in the store (in Closed state)
    // so the frontend's fade animation has something to keep referring to.
    let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let Some(record) = sessions.get_mut(&session_id) else {
        return Err(format!("unknown session_id: {session_id}"));
    };
    let new_state = state_store::transition(record.state, HookEvent::SessionEnd);
    record.state = new_state;
    record.last_event_at_ms = state_store::now_ms();
    let change = StateChange {
        session_id: session_id.clone(),
        state: new_state,
        claude_session_id: record.claude_session_id.clone(),
    };
    let kill_result = record.pty.kill();
    drop(sessions); // release lock before emit + schedule

    let event_name = format!("session:state:{}", session_id);
    if let Err(e) = app.emit(&event_name, &change) {
        tracing::warn!(error = ?e, event = %event_name, "emit failed");
    }

    // Step 2: schedule removal in 3s. The record is *not* removed here — the
    // timer will remove it after the frontend has played its fade.
    lifecycle::schedule_removal(
        state.inner().clone(),
        removed_emit.inner().clone(),
        session_id.clone(),
    );

    kill_result.map_err(|e| format!("kill failed: {e}"))?;
    Ok(())
}
```

The key behavior change: `pty_kill` no longer removes the record. The 3-second `schedule_removal` timer does. Between the Kill click and 3s later, `state.sessions.get(&id)` still returns the record (in `Closed` state).

- [ ] **Step 2: Verify it compiles**

```bash
cd claude-multiplex && cargo check --workspace
```

Expected: clean.

- [ ] **Step 3: Run full test suite**

```bash
cd claude-multiplex && cargo test --workspace -- --test-threads=1
```

Expected: 14 tests pass. (Plan 2's tests didn't assert on synchronous removal, so the behavior change shouldn't break them.)

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri/src/commands.rs
git commit -m "feat(kill): pty_kill defers removal via schedule_removal (3s fade window)"
```

---

## Task 5: `hook_server::handle_hook` calls `schedule_removal` on Closed/Error

**Files:**
- Modify: `claude-multiplex/src-tauri/src/hook_server.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

When claude itself exits (`/exit` → SessionEnd hook → `(any, SessionEnd) → Closed`), or when claude crashes (handled by Task 3's emitter thread), the state machine lands on `Closed` or `Error` via different paths. The hook_server path handles natural `/exit`. Adding the `schedule_removal` call ensures all terminal transitions trigger the removal timer.

- [ ] **Step 1: Modify `hook_server::ServerState` to carry a `RemovedEmit`**

Open `claude-multiplex/src-tauri/src/hook_server.rs`. Find the existing `ServerState` struct:

```rust
#[derive(Clone)]
struct ServerState {
    store: Arc<Store>,
    token: Arc<String>,
    emit: EmitFn,
}
```

Add a `removed_emit` field:

```rust
#[derive(Clone)]
struct ServerState {
    store: Arc<Store>,
    token: Arc<String>,
    emit: EmitFn,
    removed_emit: crate::lifecycle::RemovedEmit,
}
```

- [ ] **Step 2: Update `start()` to take and propagate the `RemovedEmit`**

Find the existing `start` function:

```rust
pub async fn start(store: Arc<Store>, emit: EmitFn) -> Result<ServerHandle> {
```

Change signature to:

```rust
pub async fn start(
    store: Arc<Store>,
    emit: EmitFn,
    removed_emit: crate::lifecycle::RemovedEmit,
) -> Result<ServerHandle> {
```

Inside `start`, find:

```rust
    let server_state = ServerState {
        store,
        token: Arc::new(token.clone()),
        emit,
    };
```

Change to:

```rust
    let server_state = ServerState {
        store,
        token: Arc::new(token.clone()),
        emit,
        removed_emit,
    };
```

- [ ] **Step 3: Modify `handle_hook` to call `schedule_removal` on terminal transitions**

Find the existing `handle_hook` function. Inside it, after the state transition + emit block, add the schedule_removal call. The relevant existing section looks like:

```rust
    let prev_state = record.state;
    let new_state = crate::state_store::transition(record.state, event);
    record.state = new_state;
    record.last_event_at_ms = crate::state_store::now_ms();
    if record.claude_session_id.is_none() {
        if let Some(cs) = payload.claude_session_id.clone() {
            record.claude_session_id = Some(cs);
        }
    }
    eprintln!("[hook]   {:?} + {:?} -> {:?}", prev_state, event, new_state);

    let change = StateChange {
        session_id: payload.session_id.clone(),
        state: new_state,
        claude_session_id: record.claude_session_id.clone(),
    };
    drop(sessions);
    (state.emit)(change);

    StatusCode::OK
}
```

Replace the last few lines (from `drop(sessions);` onward) with:

```rust
    drop(sessions);
    (state.emit)(change);

    // Any transition that lands on Closed or Error triggers the 3-second
    // removal timer. Idempotent — pty_kill or the spawn_pty emitter thread
    // may have already scheduled the same removal; the second one is a no-op
    // because the record is already gone after the first timer fires.
    if matches!(new_state, crate::state_store::State::Closed | crate::state_store::State::Error) {
        crate::lifecycle::schedule_removal(
            state.store.clone(),
            state.removed_emit.clone(),
            payload.session_id.clone(),
        );
    }

    StatusCode::OK
}
```

- [ ] **Step 4: Update `lib.rs` `setup` to pass `removed_emit` into `hook_server::start`**

Open `claude-multiplex/src-tauri/src/lib.rs`. Find the existing tokio spawn:

```rust
            tauri::async_runtime::spawn(async move {
                match hook_server::start(store_arc, emit).await {
                    Ok(handle) => tracing::info!(port = handle.port, "hook server started"),
                    Err(e) => tracing::error!(error = ?e, "hook server failed to start"),
                }
            });
```

Need to capture the `RemovedEmit` and pass it through. Above this block (after the `let removed_emit: lifecycle::RemovedEmit = ...; app.manage(removed_emit);` from Task 1), keep an `Arc` clone before the `manage` call so we can also pass it to `hook_server::start`:

Find this from Task 1:
```rust
let removed_emit_handle = app_handle.clone();
let removed_emit: lifecycle::RemovedEmit = Arc::new(move |session_id: &str| {
    let payload = serde_json::json!({ "session_id": session_id });
    if let Err(e) = removed_emit_handle.emit("session:removed", &payload) {
        tracing::warn!(error = ?e, session_id = %session_id, "session:removed emit failed");
    }
});
app.manage(removed_emit);
```

Change to:
```rust
let removed_emit_handle = app_handle.clone();
let removed_emit: lifecycle::RemovedEmit = Arc::new(move |session_id: &str| {
    let payload = serde_json::json!({ "session_id": session_id });
    if let Err(e) = removed_emit_handle.emit("session:removed", &payload) {
        tracing::warn!(error = ?e, session_id = %session_id, "session:removed emit failed");
    }
});
let removed_emit_for_server = removed_emit.clone();
app.manage(removed_emit);
```

Then change the spawn block:
```rust
            tauri::async_runtime::spawn(async move {
                match hook_server::start(store_arc, emit, removed_emit_for_server).await {
                    Ok(handle) => tracing::info!(port = handle.port, "hook server started"),
                    Err(e) => tracing::error!(error = ?e, "hook server failed to start"),
                }
            });
```

- [ ] **Step 5: Verify**

```bash
cd claude-multiplex && cargo check --workspace
```

Expected: clean.

```bash
cd claude-multiplex && cargo test --workspace -- --test-threads=1
```

Expected: 14 tests pass.

- [ ] **Step 6: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(hook_server): schedule_removal on terminal-state transitions"
```

---

## Task 6: `list_sessions` Tauri command

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

Frontend calls this on app startup to rebuild the sidebar. The Rust process keeps the SessionRecord map alive across WebView reloads, so a Ctrl+R should restore the sidebar to its pre-reload state (xterm scrollback is lost — known limitation).

- [ ] **Step 1: Add the command to `commands.rs`**

Append to `claude-multiplex/src-tauri/src/commands.rs`:

```rust
#[tauri::command]
pub fn list_sessions(state: tauri::State<'_, Arc<Store>>) -> Result<Vec<SessionInfo>, String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let mut infos: Vec<SessionInfo> = sessions
        .iter()
        .map(|(session_id, record)| SessionInfo {
            session_id: session_id.clone(),
            // We don't store the original cwd on SessionRecord today; fall back to
            // the session_id prefix as a name. (Plan 4 will add a `name` field to
            // SessionRecord populated at spawn time. For Plan 3, the
            // sessions:added event already carries the correct name; this
            // fallback only matters if the WebView reloads — at which point the
            // user can re-spawn with the correct cwd if needed.)
            name: short_session_id(session_id),
            state: record.state,
            claude_session_id: record.claude_session_id.clone(),
            last_event_at_ms: record.last_event_at_ms,
        })
        .collect();
    // Sort by last_event_at_ms desc so the most-recently-active session is first.
    infos.sort_by(|a, b| b.last_event_at_ms.cmp(&a.last_event_at_ms));
    Ok(infos)
}

fn short_session_id(session_id: &str) -> String {
    // Take the first 8 chars of the UUID for display: "de29dc8b-…"
    if session_id.len() > 8 {
        format!("{}…", &session_id[..8])
    } else {
        session_id.to_string()
    }
}
```

(Real cwd-based name is on the `SessionRecord` for Plan 4 — for Plan 3 the rehydrate path uses a short-id fallback. The user's normal flow is "spawn → see sidebar update via session:added" which carries the correct name; the rehydrate-after-reload path is rare enough that the short-id fallback is acceptable.)

- [ ] **Step 2: Register the command in `lib.rs`**

Open `claude-multiplex/src-tauri/src/lib.rs`. Find the `tauri::generate_handler![...]` macro list. Add `commands::list_sessions`:

```rust
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::install_hooks,
            commands::uninstall_hooks,
            commands::verify_hooks,
            commands::hooks_health,
            commands::mark_interrupt,
            commands::list_sessions,
```

- [ ] **Step 3: Verify**

```bash
cd claude-multiplex && cargo check --workspace
```

Expected: clean.

```bash
cd claude-multiplex && cargo test --workspace -- --test-threads=1
```

Expected: 14 tests pass.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(commands): list_sessions command + SessionInfo struct for sidebar hydration"
```

---

## Task 7: Backend integration tests — multi-session pipeline + lifecycle

**Files:**
- Create: `claude-multiplex/src-tauri/tests/multi_session_pipeline.rs`
- Create: `claude-multiplex/src-tauri/tests/lifecycle_pipeline.rs`

Two new integration tests that exercise the multi-session backend without going through the frontend. Both use the same `tempfile`-based LOCALAPPDATA isolation pattern as Plan 2's `hook_pipeline.rs`.

- [ ] **Step 1: Create `tests/multi_session_pipeline.rs`**

```rust
//! Integration test: spawn the hook_server once, drive two fake-claude instances
//! concurrently with different CLAUDE_MULTIPLEX_SESSION_IDs, assert each session's
//! state machine transitions independently with no crosstalk.

use claude_multiplex_lib::hook_server;
use claude_multiplex_lib::pty;
use claude_multiplex_lib::state_store::{self, SessionRecord, State, Store};
use claude_multiplex_lib::lifecycle;

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn helper_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("target")
        .join("debug")
        .join("claude-multiplex-hook.exe")
}

fn fake_claude_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("target")
        .join("debug")
        .join("fake-claude.exe")
}

fn insert_placeholder_session(store: &Store, session_id: &str) {
    let (pty_session, _rx) = pty::spawn(
        "cmd.exe",
        &["/c", "timeout", "30"],
        ".",
        &[],
        80,
        24,
    )
    .expect("spawn placeholder PTY");
    store.sessions.lock().unwrap().insert(
        session_id.to_string(),
        SessionRecord {
            state: State::Spawning,
            last_event_at_ms: state_store::now_ms(),
            claude_session_id: None,
            pty: pty_session,
        },
    );
}

#[tokio::test]
async fn two_sessions_route_independently() {
    let temp = tempfile::TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", temp.path());

    let store = Arc::new(Store::new());
    let session_a = "session-a-uuid".to_string();
    let session_b = "session-b-uuid".to_string();
    insert_placeholder_session(&store, &session_a);
    insert_placeholder_session(&store, &session_b);

    let captured: Arc<Mutex<Vec<(String, State)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = captured.clone();
    let emit: hook_server::EmitFn = Arc::new(move |change| {
        captured_clone
            .lock()
            .unwrap()
            .push((change.session_id, change.state));
    });

    // Recording removed_emit so the test doesn't crash when SessionEnd transitions
    // schedule removals against a real (non-Tauri) Store.
    let removed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let removed_clone = removed.clone();
    let removed_emit: lifecycle::RemovedEmit = Arc::new(move |id| {
        removed_clone.lock().unwrap().push(id.to_string());
    });

    let _handle = hook_server::start(store.clone(), emit, removed_emit)
        .await
        .expect("start server");

    // Drive session A: SessionStart -> UserPromptSubmit -> Stop
    let mut fake_a = tokio::task::spawn_blocking({
        let helper = helper_exe();
        let fake = fake_claude_exe();
        let session_id = session_a.clone();
        let local = temp.path().to_path_buf();
        move || {
            let mut child = Command::new(fake)
                .env("CLAUDE_MULTIPLEX_SESSION_ID", &session_id)
                .env("FAKE_CLAUDE_HELPER", helper)
                .env("LOCALAPPDATA", local)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn fake-claude A");
            {
                let stdin = child.stdin.as_mut().expect("stdin A");
                writeln!(stdin, "emit-hook SessionStart").unwrap();
                writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
                writeln!(stdin, "emit-hook Stop").unwrap();
                writeln!(stdin, "exit 0").unwrap();
            }
            let _ = child.wait();
        }
    });

    // Drive session B: SessionStart -> UserPromptSubmit -> Notification
    let mut fake_b = tokio::task::spawn_blocking({
        let helper = helper_exe();
        let fake = fake_claude_exe();
        let session_id = session_b.clone();
        let local = temp.path().to_path_buf();
        move || {
            let mut child = Command::new(fake)
                .env("CLAUDE_MULTIPLEX_SESSION_ID", &session_id)
                .env("FAKE_CLAUDE_HELPER", helper)
                .env("LOCALAPPDATA", local)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn fake-claude B");
            {
                let stdin = child.stdin.as_mut().expect("stdin B");
                writeln!(stdin, "emit-hook SessionStart").unwrap();
                writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
                writeln!(stdin, "emit-hook Notification").unwrap();
                writeln!(stdin, "exit 0").unwrap();
            }
            let _ = child.wait();
        }
    });

    let _ = (&mut fake_a).await;
    let _ = (&mut fake_b).await;

    tokio::time::sleep(Duration::from_millis(500)).await;

    let states = captured.lock().unwrap().clone();
    let states_a: Vec<State> = states.iter().filter(|(id, _)| id == &session_a).map(|(_, s)| *s).collect();
    let states_b: Vec<State> = states.iter().filter(|(id, _)| id == &session_b).map(|(_, s)| *s).collect();

    use State::*;
    assert_eq!(states_a, vec![Idle, Processing, Waiting], "session A transitions");
    assert_eq!(states_b, vec![Idle, Processing, Attention], "session B transitions");

    // Cleanup placeholder PTYs.
    let mut sessions = store.sessions.lock().unwrap();
    if let Some(record) = sessions.remove(&session_a) {
        let _ = record.pty.kill();
    }
    if let Some(record) = sessions.remove(&session_b) {
        let _ = record.pty.kill();
    }
}
```

- [ ] **Step 2: Create `tests/lifecycle_pipeline.rs`**

```rust
//! Integration test: spawn one fake-claude, send SessionEnd, assert the state
//! transitions through Closed and that schedule_removal fires session:removed
//! after ~3 seconds.

use claude_multiplex_lib::hook_server;
use claude_multiplex_lib::pty;
use claude_multiplex_lib::state_store::{self, SessionRecord, State, Store};
use claude_multiplex_lib::lifecycle;

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn helper_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..").join("target").join("debug").join("claude-multiplex-hook.exe")
}

fn fake_claude_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..").join("target").join("debug").join("fake-claude.exe")
}

#[tokio::test]
async fn session_end_triggers_removal_after_3s() {
    let temp = tempfile::TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", temp.path());

    let store = Arc::new(Store::new());
    let session_id = "lifecycle-session".to_string();

    let (pty_session, _rx) = pty::spawn(
        "cmd.exe",
        &["/c", "timeout", "30"],
        ".",
        &[],
        80,
        24,
    )
    .expect("spawn placeholder PTY");
    store.sessions.lock().unwrap().insert(
        session_id.clone(),
        SessionRecord {
            state: State::Spawning,
            last_event_at_ms: state_store::now_ms(),
            claude_session_id: None,
            pty: pty_session,
        },
    );

    let captured: Arc<Mutex<Vec<(String, State)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = captured.clone();
    let emit: hook_server::EmitFn = Arc::new(move |change| {
        captured_clone.lock().unwrap().push((change.session_id, change.state));
    });

    let removed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let removed_clone = removed.clone();
    let removed_emit: lifecycle::RemovedEmit = Arc::new(move |id| {
        removed_clone.lock().unwrap().push(id.to_string());
    });

    let _handle = hook_server::start(store.clone(), emit, removed_emit)
        .await
        .expect("start server");

    // Drive: SessionStart -> SessionEnd -> exit.
    tokio::task::spawn_blocking({
        let helper = helper_exe();
        let fake = fake_claude_exe();
        let session_id = session_id.clone();
        let local = temp.path().to_path_buf();
        move || {
            let mut child = Command::new(fake)
                .env("CLAUDE_MULTIPLEX_SESSION_ID", &session_id)
                .env("FAKE_CLAUDE_HELPER", helper)
                .env("LOCALAPPDATA", local)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn fake-claude");
            {
                let stdin = child.stdin.as_mut().expect("stdin");
                writeln!(stdin, "emit-hook SessionStart").unwrap();
                writeln!(stdin, "emit-hook SessionEnd").unwrap();
                writeln!(stdin, "exit 0").unwrap();
            }
            let _ = child.wait();
        }
    })
    .await
    .expect("fake-claude task");

    // Wait for the state event + the 3-second removal timer.
    tokio::time::sleep(Duration::from_millis(3500)).await;

    let states: Vec<State> = captured
        .lock()
        .unwrap()
        .iter()
        .filter(|(id, _)| id == &session_id)
        .map(|(_, s)| *s)
        .collect();
    assert_eq!(states, vec![State::Idle, State::Closed]);

    let removed_ids = removed.lock().unwrap().clone();
    assert_eq!(removed_ids, vec![session_id.clone()], "expected removal emit");

    assert!(
        store.sessions.lock().unwrap().get(&session_id).is_none(),
        "expected record to be removed after 3s timer"
    );

    // Cleanup is implicit (record is gone). Nothing left to kill.
    let _ = session_id;
}
```

- [ ] **Step 3: Build the helper + fake-claude binaries (the integration tests need them)**

```bash
cd claude-multiplex && cargo build --bin claude-multiplex-hook --bin fake-claude
```

- [ ] **Step 4: Run the new integration tests**

```bash
cd claude-multiplex && cargo test --workspace --test multi_session_pipeline -- --test-threads=1
```

Expected: PASS — `two_sessions_route_independently`.

```bash
cd claude-multiplex && cargo test --workspace --test lifecycle_pipeline -- --test-threads=1
```

Expected: PASS — `session_end_triggers_removal_after_3s`. Takes ~4-5s due to the 3-second timer.

- [ ] **Step 5: Run full suite to confirm no regressions**

```bash
cd claude-multiplex && cargo test --workspace -- --test-threads=1
```

Expected: 16 tests pass total (14 from prior + 2 new integration tests).

- [ ] **Step 6: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri/tests
git commit -m "test: multi-session + lifecycle integration tests"
```

---

## Task 8: Frontend HTML + CSS — sidebar layout

**Files:**
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/styles.css`

This task changes the DOM structure to support sidebar + stacked panes. Frontend modules (Tasks 9-11) will populate this structure.

- [ ] **Step 1: Replace `claude-multiplex/index.html`**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Claude Multiplex</title>
    <link rel="stylesheet" href="/src/styles.css" />
  </head>
  <body>
    <div id="bar">
      <label>cmd <input id="cmd" type="text" value="claude" /></label>
      <label>args <input id="args" type="text" placeholder="(optional, e.g. --resume &lt;id&gt;)" /></label>
      <label>cwd <input id="cwd" type="text" placeholder="C:\path\to\repo" /></label>
      <span id="hooks-label" class="hooks-label">[hooks: ?]</span>
      <button id="spawn">Spawn</button>
      <button id="kill">Kill</button>
    </div>
    <div id="layout">
      <div id="sidebar">
        <div class="sidebar-header">SESSIONS</div>
        <div id="session-list"></div>
      </div>
      <div id="panes"></div>
    </div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

Notes vs Plan 2's version: bar removes `#status-dot` (per-session moves to sidebar); adds `#layout` flex container; adds `#sidebar` with header and `#session-list` (rows go here); adds `#panes` (xterm panes go here).

- [ ] **Step 2: Replace `claude-multiplex/src/styles.css`**

```css
html, body {
  margin: 0;
  height: 100%;
  background: #1e1e1e;
  color: #d4d4d4;
  font-family: system-ui, sans-serif;
  overflow: hidden;
}

#bar {
  display: flex;
  gap: 8px;
  align-items: center;
  background: #2a2a2a;
  border-bottom: 1px solid #444;
  padding: 6px 10px;
  font-size: 12px;
}
#bar label {
  display: flex;
  gap: 4px;
  align-items: center;
}
#bar input {
  background: #1a1a1a;
  color: #d4d4d4;
  border: 1px solid #444;
  border-radius: 3px;
  padding: 3px 6px;
  font-size: 12px;
}
#bar input#cmd { width: 80px; flex: 0 0 auto; }
#bar input#args { width: 220px; flex: 0 0 auto; }
#bar input#cwd { flex: 1 1 280px; min-width: 200px; }
#bar label:has(input#cwd) { flex: 1 1 auto; min-width: 0; }
#bar button { flex: 0 0 auto; }
.hooks-label { flex: 0 0 auto; }
#bar button {
  background: #0a5; color: #fff; border: 0; border-radius: 3px; padding: 4px 10px; cursor: pointer;
}
#bar button#kill { background: #a33; }

.hooks-label {
  font-size: 12px;
  color: #aaa;
  margin-left: 6px;
  cursor: pointer;
}

#layout {
  display: flex;
  height: calc(100vh - 44px);
  width: 100%;
}

#sidebar {
  width: 240px;
  flex: 0 0 240px;
  background: #2a2a2a;
  border-right: 1px solid #444;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}
.sidebar-header {
  padding: 8px 10px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: #888;
  border-bottom: 1px solid #2f2f2f;
}
#session-list {
  flex: 1 1 auto;
  overflow-y: auto;
}

.session-row {
  padding: 8px 10px;
  border-bottom: 1px solid #232323;
  cursor: pointer;
  transition: opacity 3s linear;
}
.session-row:hover { background: #252525; }
.session-row.active { background: #2a3540; }
.session-row.fading { opacity: 0; }

.row-line-1 {
  display: flex;
  align-items: center;
  font-size: 12px;
}
.row-name {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-time {
  flex: 0 0 auto;
  color: #888;
  font-size: 10px;
  margin-left: 6px;
}
.row-status-text {
  font-size: 11px;
  color: #aaa;
  padding-left: 16px;
  margin-top: 2px;
}

.row-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
  margin-right: 8px;
  background: #888;
  flex: 0 0 auto;
}
.row-dot.state-spawning   { background: #888; }
.row-dot.state-idle       { background: #3a3; }
.row-dot.state-processing { background: #36c; animation: pulse 1.2s infinite; }
.row-dot.state-waiting    { background: #3f3; }
.row-dot.state-attention  { background: #fa3; animation: pulse 1.2s infinite; }
.row-dot.state-closed     { background: #888; }
.row-dot.state-error      { background: #c33; }
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

#panes {
  flex: 1 1 auto;
  position: relative;
  overflow: hidden;
}
.pane {
  position: absolute;
  inset: 0;
  padding: 8px;
  box-sizing: border-box;
}
```

- [ ] **Step 3: Type-check (catches missing imports etc., even though there's no TS yet)**

```bash
cd claude-multiplex && npx tsc --noEmit
```

Expected: clean. (TS files are still Plan 2's; the new HTML elements have no TS dependency yet.)

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/index.html claude-multiplex/src/styles.css
git commit -m "feat(ui): sidebar + panes layout (HTML + CSS only)"
```

---

## Task 9: `sessions.ts` — Map<sessionId, SessionEntry> + lifecycle API

**Files:**
- Create: `claude-multiplex/src/sessions.ts`

This module owns the session map and per-session listener subscriptions. It does NOT render anything — `sidebar.ts` handles DOM. Splitting render from state is what makes the module testable later (and reasonable to read now).

- [ ] **Step 1: Create `claude-multiplex/src/sessions.ts`**

```ts
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { mountTerminal, TerminalHandle } from "./terminal";

export interface SessionAddedPayload {
  session_id: string;
  name: string;
  state: string;
  claude_session_id: string | null;
  last_event_at_ms: number;
}

export interface SessionEntry {
  sessionId: string;
  name: string;
  paneEl: HTMLDivElement;
  termHandle: TerminalHandle;
  lastState: string;
  claudeSessionId: string | null;
  addedAtMs: number;
  lastEventAtMs: number;
  unlistens: {
    data: UnlistenFn;
    exit: UnlistenFn;
    state: UnlistenFn;
  };
}

const sessions = new Map<string, SessionEntry>();
let activeSessionId: string | null = null;

// Callback invoked whenever the session list, an entry's state, or active
// session changes. main.ts wires this to sidebar.renderSidebar() so the sidebar
// stays in sync with sessions.ts as the source of truth.
let onChange: () => void = () => {};
export function setOnChange(cb: () => void) { onChange = cb; }

export function getAllSessions(): SessionEntry[] {
  return [...sessions.values()].sort((a, b) => b.lastEventAtMs - a.lastEventAtMs);
}

export function findSession(sessionId: string): SessionEntry | undefined {
  return sessions.get(sessionId);
}

export function getActiveSessionId(): string | null {
  return activeSessionId;
}

export async function addSession(
  payload: SessionAddedPayload,
  panesContainer: HTMLElement,
): Promise<void> {
  if (sessions.has(payload.session_id)) {
    // Already added (defensive against duplicate session:added events). No-op.
    return;
  }

  // Mount a fresh xterm into a hidden pane div.
  const paneEl = document.createElement("div");
  paneEl.className = "pane";
  paneEl.dataset.sessionId = payload.session_id;
  paneEl.style.display = "none";
  panesContainer.appendChild(paneEl);

  const termHandle = mountTerminal(paneEl);

  // Subscribe per-session listeners.
  const unlistenData = await listen<number[]>(
    `pty:data:${payload.session_id}`,
    e => {
      termHandle.term.write(new Uint8Array(e.payload));
    },
  );

  const unlistenExit = await listen(`pty:exit:${payload.session_id}`, () => {
    termHandle.term.writeln("\r\n[process exited]");
    termHandle.term.options.cursorBlink = false;
    termHandle.term.write("\x1b[?25l");
  });

  const unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${payload.session_id}`,
    e => {
      console.log("[session:state]", payload.session_id, e.payload);
      const entry = sessions.get(payload.session_id);
      if (!entry) return;
      entry.lastState = e.payload.state;
      entry.claudeSessionId = e.payload.claude_session_id;
      entry.lastEventAtMs = Date.now();
      onChange();
    },
  );

  const entry: SessionEntry = {
    sessionId: payload.session_id,
    name: payload.name,
    paneEl,
    termHandle,
    lastState: payload.state,
    claudeSessionId: payload.claude_session_id,
    addedAtMs: Date.now(),
    lastEventAtMs: payload.last_event_at_ms,
    unlistens: { data: unlistenData, exit: unlistenExit, state: unlistenState },
  };
  sessions.set(payload.session_id, entry);

  setActiveSession(payload.session_id);
  onChange();
}

export function setActiveSession(sessionId: string | null): void {
  // Hide previous active pane.
  if (activeSessionId) {
    const prev = sessions.get(activeSessionId);
    if (prev) prev.paneEl.style.display = "none";
  }

  // Show new active pane.
  activeSessionId = sessionId;
  if (sessionId) {
    const next = sessions.get(sessionId);
    if (next) {
      next.paneEl.style.display = "block";
      next.termHandle.fit.fit();
      next.termHandle.term.focus();
    }
  }

  onChange();
}

export function removeSession(sessionId: string): void {
  const entry = sessions.get(sessionId);
  if (!entry) return;

  entry.unlistens.data();
  entry.unlistens.exit();
  entry.unlistens.state();
  entry.termHandle.term.dispose();
  entry.paneEl.remove();
  sessions.delete(sessionId);

  if (activeSessionId === sessionId) {
    // Switch to most-recently-active surviving session, or null if none left.
    const survivors = getAllSessions();
    setActiveSession(survivors.length > 0 ? survivors[0].sessionId : null);
  } else {
    onChange();
  }
}

export async function hydrateFromBackend(panesContainer: HTMLElement): Promise<void> {
  // On app load (or WebView reload), pull the current session list from the
  // backend (Tauri Rust process keeps the Store alive across reloads) and
  // rebuild SessionEntry / xterm / listeners for each.
  const infos: SessionAddedPayload[] = await invoke("list_sessions");
  for (const info of infos) {
    await addSession(info, panesContainer);
  }
  // Most-recent first (already sorted by backend); make it active.
  if (infos.length > 0) {
    setActiveSession(infos[0].session_id);
  }
}
```

- [ ] **Step 2: Type-check**

```bash
cd claude-multiplex && npx tsc --noEmit
```

Expected: clean. (`sessions.ts` is self-contained; no consumers yet.)

- [ ] **Step 3: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src/sessions.ts
git commit -m "feat(sessions): SessionEntry map + lifecycle API"
```

---

## Task 10: `sidebar.ts` — DOM rendering + click handlers

**Files:**
- Create: `claude-multiplex/src/sidebar.ts`

- [ ] **Step 1: Create `claude-multiplex/src/sidebar.ts`**

```ts
import { getAllSessions, getActiveSessionId, setActiveSession } from "./sessions";

const STATE_TITLES: Record<string, string> = {
  spawning: "starting",
  idle: "idle",
  processing: "processing",
  waiting: "waiting",
  attention: "needs input",
  closed: "closed",
  error: "exited with error",
};

export function renderSidebar(): void {
  const list = document.getElementById("session-list");
  if (!list) return;

  // Clear and rebuild. Per Plan 3 spec section 9 open question — full repaint
  // is fine at small N; switch to per-row updates if jank shows up at large N.
  list.innerHTML = "";

  const active = getActiveSessionId();
  const now = Date.now();

  for (const session of getAllSessions()) {
    const row = document.createElement("div");
    row.className = "session-row";
    row.dataset.sessionId = session.sessionId;
    if (session.sessionId === active) {
      row.classList.add("active");
    }
    if (session.lastState === "closed" || session.lastState === "error") {
      row.classList.add("fading");
    }
    row.addEventListener("click", () => {
      setActiveSession(session.sessionId);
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
    time.textContent = formatTimeSince(now - session.lastEventAtMs);
    line1.appendChild(time);

    row.appendChild(line1);

    const statusText = document.createElement("div");
    statusText.className = "row-status-text";
    statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;
    row.appendChild(statusText);

    list.appendChild(row);
  }
}

function formatTimeSince(ms: number): string {
  if (ms < 1000) return "now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d`;
}
```

- [ ] **Step 2: Type-check**

```bash
cd claude-multiplex && npx tsc --noEmit
```

Expected: clean.

- [ ] **Step 3: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src/sidebar.ts
git commit -m "feat(sidebar): renderSidebar() + click-to-activate"
```

---

## Task 11: `main.ts` rewrite — wiring + global listeners + hydration

**Files:**
- Modify: `claude-multiplex/src/main.ts`

This is the big frontend rewrite. Existing `main.ts` (~260 lines, single-session) is replaced with a thin glue layer that delegates to `sessions.ts` and `sidebar.ts`.

- [ ] **Step 1: Replace `claude-multiplex/src/main.ts`**

```ts
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  addSession,
  removeSession,
  setOnChange,
  findSession,
  getActiveSessionId,
  hydrateFromBackend,
  type SessionAddedPayload,
} from "./sessions";
import { renderSidebar } from "./sidebar";

let unlistenAdded: UnlistenFn | null = null;
let unlistenRemoved: UnlistenFn | null = null;

async function refreshHooksHealth(): Promise<void> {
  const label = document.getElementById("hooks-label");
  if (!label) return;
  try {
    const result: string = await invoke("hooks_health");
    label.textContent = `[hooks: ${result}]`;
  } catch {
    label.textContent = `[hooks: ?]`;
  }
}

// Devtools helpers exposed on window so users can install/uninstall hooks and
// see the [hooks: ...] label update immediately.
(window as unknown as Record<string, unknown>).refreshHooksHealth = refreshHooksHealth;
(window as unknown as Record<string, unknown>).installHooks = async () => {
  await invoke("install_hooks");
  await refreshHooksHealth();
};
(window as unknown as Record<string, unknown>).uninstallHooks = async () => {
  await invoke("uninstall_hooks");
  await refreshHooksHealth();
};

window.addEventListener("DOMContentLoaded", async () => {
  const panes = document.getElementById("panes");
  if (!panes) throw new Error("missing #panes");

  // sessions.ts is the source of truth; sidebar.ts repaints whenever it changes.
  setOnChange(() => renderSidebar());

  refreshHooksHealth();

  // Click hooks label or window-focus → re-check.
  const hooksLabel = document.getElementById("hooks-label");
  if (hooksLabel) {
    hooksLabel.title = "Click to re-check";
    hooksLabel.addEventListener("click", () => { refreshHooksHealth(); });
  }
  window.addEventListener("focus", () => { refreshHooksHealth(); });

  // Global session:added / session:removed listeners.
  unlistenAdded = await listen<SessionAddedPayload>("session:added", e => {
    addSession(e.payload, panes);
  });

  unlistenRemoved = await listen<{ session_id: string }>("session:removed", e => {
    removeSession(e.payload.session_id);
  });

  // Hydrate from backend (after WebView reloads, the Rust process still has the
  // Store; rebuild SessionEntry + xterm for each).
  await hydrateFromBackend(panes);

  // Bar event handlers.
  const cmdInput = document.getElementById("cmd") as HTMLInputElement;
  const argsInput = document.getElementById("args") as HTMLInputElement;
  const cwdInput = document.getElementById("cwd") as HTMLInputElement;
  const spawnBtn = document.getElementById("spawn") as HTMLButtonElement;
  const killBtn = document.getElementById("kill") as HTMLButtonElement;

  spawnBtn.addEventListener("click", async () => {
    const cmd = cmdInput.value.trim();
    if (!cmd) return;
    const args = argsInput.value.trim().length
      ? argsInput.value.trim().split(/\s+/)
      : [];
    const cwd = cwdInput.value.trim();
    const env: [string, string][] = [];
    try {
      // spawn_pty's session:added emit triggers the rest of the flow
      // (addSession → mount xterm → setActiveSession). We don't need to await
      // anything here besides the invoke.
      await invoke<string>("spawn_pty", { cmd, args, cwd, env, cols: 80, rows: 24 });
    } catch (e) {
      console.warn("spawn_pty failed:", e);
    }
  });

  killBtn.addEventListener("click", async () => {
    const active = getActiveSessionId();
    if (!active) return;
    try {
      await invoke("pty_kill", { sessionId: active });
    } catch (e) {
      console.warn("pty_kill failed:", e);
    }
  });

  // Per-session keystroke routing: listen on every visible terminal's onData.
  // Since we mount a separate xterm per session, the per-session onData is set
  // up inside sessions.ts when each xterm is created. The clipboard handlers
  // (Ctrl+V / Ctrl+C) live on each xterm's attachCustomKeyEventHandler — also
  // set up in sessions.ts. (See sessions.ts addSession; this is wired during
  // mountTerminal.)
  // Esc on Processing or Attention dispatches mark_interrupt for the active
  // session — also handled inside sessions.ts.

  // Re-render sidebar every 10s so "12s ago" labels stay current.
  setInterval(renderSidebar, 10_000);

  // Tear down listeners on unload (defensive — Tauri WebView reload normally
  // discards the JS context anyway).
  window.addEventListener("beforeunload", () => {
    if (unlistenAdded) unlistenAdded();
    if (unlistenRemoved) unlistenRemoved();
  });
});
```

- [ ] **Step 2: Move clipboard / keystroke handling into `sessions.ts`**

The current Plan 2 main.ts has `attachCustomKeyEventHandler` for Ctrl+V / Ctrl+C / Esc, plus `term.onData` → `pty_write`. Those need to move inside `sessions.ts::addSession` so they get attached per-session. Open `sessions.ts` (created in Task 9) and edit `addSession`. After `const termHandle = mountTerminal(paneEl);`, add:

```ts
  // Clipboard wiring per session (xterm intercepts Ctrl+V/Ctrl+C in WebView2;
  // route through Tauri clipboard plugin). Also Esc on Processing/Attention
  // dispatches mark_interrupt so the dot is a pure projection of state_store.
  termHandle.term.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    if (event.type !== "keydown") return true;

    if (event.key === "Escape" && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      const entry = sessions.get(payload.session_id);
      if (entry && (entry.lastState === "processing" || entry.lastState === "attention")) {
        invoke("mark_interrupt", { sessionId: payload.session_id }).catch(e =>
          console.warn("mark_interrupt failed:", e)
        );
      }
      return true; // forward Esc to PTY
    }

    if (!event.ctrlKey || event.shiftKey || event.altKey) return true;

    if (event.key === "v" || event.key === "V") {
      (async () => {
        try {
          const text = await readText();
          if (text) {
            const bytes = Array.from(new TextEncoder().encode(text));
            await invoke("pty_write", { sessionId: payload.session_id, data: bytes });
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

  // Pipe xterm keystrokes to the PTY for this session.
  termHandle.term.onData(async data => {
    const bytes = Array.from(new TextEncoder().encode(data));
    try {
      await invoke("pty_write", { sessionId: payload.session_id, data: bytes });
    } catch (e) {
      console.warn("pty_write failed:", e);
    }
  });
```

Add the imports needed for these blocks at the top of `sessions.ts`:

```ts
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
```

(`invoke` is already imported.)

- [ ] **Step 3: Type-check**

```bash
cd claude-multiplex && npx tsc --noEmit
```

Expected: clean. If any TS errors, fix per the compiler messages — common issues:
- Missing imports (the clipboard plugin needs to be in the imports of sessions.ts since the handler uses `readText`/`writeText`).
- `getElementById` returning `HTMLElement | null`; non-null assertions `!` are fine here because the elements are hardcoded in `index.html`.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src
git commit -m "feat(ui): rewrite main.ts as multi-session glue; per-session clipboard + keystroke wiring"
```

---

## Task 12: E2E workspace setup + first spec (`spawn-multi.e2e.ts`)

**Files:**
- Create: `claude-multiplex/e2e/package.json`
- Create: `claude-multiplex/e2e/tsconfig.json`
- Create: `claude-multiplex/e2e/wdio.conf.ts`
- Create: `claude-multiplex/e2e/specs/spawn-multi.e2e.ts`
- Create: `claude-multiplex/e2e/.gitignore`

`tauri-driver` exposes a WebDriver-compatible interface to a running Tauri app. WebdriverIO drives it. This task gets the infrastructure standing and exercises one scenario.

**Pre-requisite:** the implementer must have `tauri-driver` installed (`cargo install tauri-driver`) and Microsoft Edge WebDriver matching the WebView2 version on PATH. If absent, this task ends with `BLOCKED` reporting "tauri-driver not on PATH" — don't try to install via the build script.

- [ ] **Step 1: Create `claude-multiplex/e2e/package.json`**

```json
{
  "name": "claude-multiplex-e2e",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "e2e": "wdio run wdio.conf.ts"
  },
  "devDependencies": {
    "@types/chai": "^4.3.16",
    "@types/mocha": "^10.0.6",
    "@wdio/cli": "^9.0.0",
    "@wdio/local-runner": "^9.0.0",
    "@wdio/mocha-framework": "^9.0.0",
    "@wdio/spec-reporter": "^9.0.0",
    "chai": "^5.1.0",
    "ts-node": "^10.9.2",
    "tsx": "^4.0.0",
    "typescript": "^5.0.0",
    "webdriverio": "^9.0.0"
  }
}
```

- [ ] **Step 2: Create `claude-multiplex/e2e/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Node",
    "esModuleInterop": true,
    "strict": true,
    "skipLibCheck": true,
    "types": ["@wdio/mocha-framework", "@wdio/globals/types", "node"]
  },
  "include": ["wdio.conf.ts", "specs/**/*.ts"]
}
```

- [ ] **Step 3: Create `claude-multiplex/e2e/wdio.conf.ts`**

```ts
import { spawn, ChildProcess } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

let tauriDriver: ChildProcess | null = null;

export const config: WebdriverIO.Config = {
  runner: "local",
  specs: ["./specs/**/*.e2e.ts"],
  maxInstances: 1,                    // Tauri apps don't parallelize cleanly
  capabilities: [
    {
      // tauri-driver exposes a WebDriver endpoint; the capability shape is
      // browserName="wry" with a tauri:options.application path.
      "browserName": "wry",
      "tauri:options": {
        application: path.resolve(
          __dirname,
          "..",
          "src-tauri",
          "target",
          "debug",
          "claude-multiplex.exe",
        ),
      },
      "wdio:tsConfigPath": path.resolve(__dirname, "tsconfig.json"),
    } as unknown as WebdriverIO.Capabilities,
  ],
  logLevel: "info",
  bail: 0,
  baseUrl: "http://localhost",
  waitforTimeout: 10000,
  connectionRetryTimeout: 60000,
  connectionRetryCount: 3,
  hostname: "localhost",
  port: 4444,                         // tauri-driver default port
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: {
    ui: "bdd",
    timeout: 60000,
  },

  onPrepare: async () => {
    // 1. Build the dev binary if it doesn't exist.
    const exe = path.resolve(
      __dirname,
      "..",
      "src-tauri",
      "target",
      "debug",
      "claude-multiplex.exe",
    );
    if (!fs.existsSync(exe)) {
      throw new Error(
        `App binary not found at ${exe}. Run \`cargo build\` in src-tauri first ` +
        `(or \`npm run tauri build -- --debug\` to build with the frontend bundled).`,
      );
    }

    // 2. Launch tauri-driver as a child process. We assume it's on PATH.
    tauriDriver = spawn("tauri-driver", [], {
      stdio: ["ignore", "inherit", "inherit"],
      shell: os.platform() === "win32",
    });

    if (!tauriDriver.pid) {
      throw new Error(
        "tauri-driver failed to start. Ensure it's installed " +
        "(`cargo install tauri-driver`) and that Microsoft Edge WebDriver " +
        "is on PATH and matches the WebView2 runtime version.",
      );
    }

    // Give tauri-driver a moment to bind its port.
    await wait(2000);
  },

  onComplete: async () => {
    if (tauriDriver && !tauriDriver.killed) {
      tauriDriver.kill();
      await wait(500);
    }
  },
};
```

- [ ] **Step 4: Create `claude-multiplex/e2e/.gitignore`**

```
node_modules/
.tsbuildinfo
allure-results/
logs/
```

- [ ] **Step 5: Install E2E dependencies**

```bash
cd claude-multiplex/e2e && npm install
```

Expected: `node_modules` populated. Takes a few minutes.

- [ ] **Step 6: Build the dev binary so wdio.conf can find it**

```bash
cd claude-multiplex && npm run build && cd src-tauri && cargo build
```

Expected: `claude-multiplex/src-tauri/target/debug/claude-multiplex.exe` exists.

- [ ] **Step 7: Verify `tauri-driver` is on PATH**

```bash
where tauri-driver 2>&1
```

Expected: a path like `C:\Users\<you>\.cargo\bin\tauri-driver.exe`. If not found, run `cargo install tauri-driver` first. **If the install fails for any reason, stop this task and report status BLOCKED with the specific error — don't continue.**

- [ ] **Step 8: Create `claude-multiplex/e2e/specs/spawn-multi.e2e.ts`**

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("multi-session spawn", () => {
  it("spawns two sessions and renders a row per session", async () => {
    // Wait for the bar to be ready.
    await $("#spawn").waitForExist({ timeout: 10000 });

    // Spawn session A: cwd = some real directory.
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();
    await wait(500);

    // Spawn session B with a different cwd.
    await $("#cwd").setValue("C:\\Windows\\System32");
    await $("#spawn").click();
    await wait(500);

    // Assert two rows exist in the sidebar.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2, `expected 2 rows, got ${rows.length}`);

    // Assert exactly one pane is visible.
    const panes = await $$(".pane");
    let visibleCount = 0;
    for (const pane of panes) {
      const display = await pane.getCSSProperty("display");
      if (display.value !== "none") visibleCount += 1;
    }
    expect(visibleCount).to.equal(1, `expected 1 visible pane, got ${visibleCount}`);
  });

  it("clicking an inactive row swaps the visible pane", async () => {
    const rows = await $$(".session-row");
    expect(rows.length).to.be.greaterThan(1);

    // Find the inactive row.
    let inactiveRow = null;
    for (const row of rows) {
      const cls = (await row.getAttribute("class")) ?? "";
      if (!cls.includes("active")) {
        inactiveRow = row;
        break;
      }
    }
    expect(inactiveRow, "should find at least one inactive row").to.not.be.null;
    if (!inactiveRow) return;

    const sessionId = await inactiveRow.getAttribute("data-session-id");
    await inactiveRow.click();
    await wait(300);

    // The clicked row should now be the active one.
    const activeRow = await $(`.session-row[data-session-id="${sessionId}"].active`);
    await activeRow.waitForExist({ timeout: 3000 });

    // The corresponding pane should be display:block.
    const correspondingPane = await $(`.pane[data-session-id="${sessionId}"]`);
    const display = await correspondingPane.getCSSProperty("display");
    expect(display.value).to.not.equal("none");
  });
});
```

- [ ] **Step 9: Run the spec**

```bash
cd claude-multiplex/e2e && npm run e2e -- --spec specs/spawn-multi.e2e.ts
```

Expected: 2 tests pass. The first test takes ~5-10s (app startup + 2 spawns + assertions); the second is a couple seconds. If tauri-driver flakes (Windows Update can drift Edge WebDriver vs WebView2), retry — the test runner has `connectionRetryCount: 3`.

If the test consistently fails with "session control flow error" or similar WebDriver errors, the issue is environment (tauri-driver / Edge WebDriver pairing), not the test. Document the failure and report status DONE_WITH_CONCERNS — don't try to debug WebDriver itself.

- [ ] **Step 10: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/e2e
git commit -m "test(e2e): tauri-driver + WebdriverIO setup; spawn-multi spec"
```

---

## Task 13: E2E `lifecycle.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/lifecycle.e2e.ts`

- [ ] **Step 1: Create the spec**

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("session lifecycle (fade + remove)", () => {
  it("kill button transitions row to closed and removes it after 3s", async () => {
    // Spawn one session with a fast-exit child so the test isn't slow.
    // We use cmd /c "echo hi & timeout 60" so it stays alive for the test
    // duration but exits cleanly when killed.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c timeout 60");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    // Wait for the row to appear.
    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");
    expect(sessionId).to.be.a("string");

    // Click Kill.
    await $("#kill").click();

    // Within ~1s, the row should have the `fading` class (state=closed).
    await browser.waitUntil(
      async () => {
        const r = await $(`.session-row[data-session-id="${sessionId}"]`);
        if (!(await r.isExisting())) return false;
        const cls = (await r.getAttribute("class")) ?? "";
        return cls.includes("fading");
      },
      { timeout: 3000, timeoutMsg: "row should fade within 3s" },
    );

    // After ~3s more, the row should be gone from the DOM.
    await browser.waitUntil(
      async () => {
        const r = await $(`.session-row[data-session-id="${sessionId}"]`);
        return !(await r.isExisting());
      },
      { timeout: 5000, timeoutMsg: "row should be removed within 5s of fade start" },
    );
  });
});
```

- [ ] **Step 2: Run the spec**

```bash
cd claude-multiplex/e2e && npm run e2e -- --spec specs/lifecycle.e2e.ts
```

Expected: PASS. Takes ~10-15s (spawn + kill + fade wait + remove wait).

- [ ] **Step 3: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/e2e/specs
git commit -m "test(e2e): lifecycle spec — fade + remove after 3s"
```

---

## Task 14: E2E `list-sessions-rehydrate.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/list-sessions-rehydrate.e2e.ts`

- [ ] **Step 1: Create the spec**

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("list_sessions hydration after WebView reload", () => {
  it("rebuilds the sidebar from list_sessions on reload", async () => {
    // Spawn two sessions.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c timeout 120");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();
    await wait(500);

    await $("#cwd").setValue("C:\\Windows\\System32");
    await $("#spawn").click();
    await wait(500);

    // Capture session_ids before reload.
    const rowsBefore = await $$(".session-row");
    expect(rowsBefore.length).to.equal(2);
    const idsBefore: string[] = [];
    for (const r of rowsBefore) {
      idsBefore.push((await r.getAttribute("data-session-id")) ?? "");
    }

    // Reload the WebView. The Rust backend stays alive; the JS context resets.
    await browser.refresh();
    await wait(2000);

    // After reload, the sidebar should be repopulated from list_sessions.
    const rowsAfter = await $$(".session-row");
    expect(rowsAfter.length).to.equal(2, "expected 2 rows after reload");

    const idsAfter: string[] = [];
    for (const r of rowsAfter) {
      idsAfter.push((await r.getAttribute("data-session-id")) ?? "");
    }

    expect(idsAfter.sort()).to.deep.equal(idsBefore.sort());
  });
});
```

- [ ] **Step 2: Run the spec**

```bash
cd claude-multiplex/e2e && npm run e2e -- --spec specs/list-sessions-rehydrate.e2e.ts
```

Expected: PASS.

- [ ] **Step 3: Run the full E2E suite to confirm all three specs**

```bash
cd claude-multiplex/e2e && npm run e2e
```

Expected: 4 tests pass total (2 from spawn-multi, 1 from lifecycle, 1 from list-sessions-rehydrate).

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/e2e/specs
git commit -m "test(e2e): list_sessions rehydrate spec"
```

---

## Task 15: Manual smoke verification

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-02-plan-3-smoke.md`

This is the visual-and-feel checklist that automated tests can't cover. Reduced from Plan 2 because integration + E2E pick up most lifecycle correctness.

- [ ] **Step 1: Create the spike-results scaffold**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
mkdir -p docs/superpowers/spike-results
```

Create `docs/superpowers/spike-results/2026-05-02-plan-3-smoke.md`:

```markdown
# Plan 3 Smoke Verification — 2026-05-02

**Spec:** `docs/superpowers/specs/2026-05-02-claude-multiplex-plan-3-multi-session.md`
**Plan:** `docs/superpowers/plans/2026-05-02-claude-multiplex-plan-3-multi-session.md`
**Tester:** [your name]
**Branch / HEAD:** [run `git rev-parse HEAD`]

## Summary

[PASS / PARTIAL / FAIL with one-line headline once all steps are done.]

## Test Environment

- OS: Windows 11 [build]
- Node: [run `node --version`]
- Rust: [run `rustc --version`]
- Tauri CLI: [run `npx tauri --version`]
- tauri-driver: [run `tauri-driver --version` if available]

## Pre-flight

- [ ] `cargo test --workspace -- --test-threads=1` passes 16 tests.
- [ ] `npx tsc --noEmit` clean.
- [ ] `cd e2e && npm run e2e` passes all 4 E2E tests.
- [ ] `installHooks()` from devtools succeeds; label flips to `[hooks: healthy]`.

**Result:** [PASS / FAIL]

## Step 1: Visual sidebar layout

- [ ] Spawn 2 sessions with different cwds (e.g., `C:\Windows`, this workspace).
- [ ] Sidebar shows 2 rows. Each row: dot · name · time-since-activity · status text on second line.
- [ ] Active row has a darker background; inactive is plain.
- [ ] Hovering an inactive row shows a subtle highlight.

**Result:** [PASS / FAIL]

## Step 2: Switch behavior

- [ ] Click the inactive row. Sidebar highlight moves; pane swaps instantly.
- [ ] Type in the now-active terminal — text appears in the right session.
- [ ] Click back to the original row; pane state preserved (xterm scrollback intact).

**Result:** [PASS / FAIL]

## Step 3: State transitions visible

- [ ] In one session, ask claude something simple. Dot transitions: idle → processing (blue pulsing) → waiting (bright green).
- [ ] Trigger a permission prompt (e.g., bash command not on allowlist). Dot goes amber pulsing.
- [ ] Approve. Dot goes back to processing.

**Result:** [PASS / FAIL]

## Step 4: Closed-session fade

- [ ] In a session, type `/exit`. Row briefly shows grey closed state, then fades over 3s, then disappears.
- [ ] If multiple sessions, the surviving session becomes active automatically; pane swaps.

**Result:** [PASS / FAIL]

## Step 5: Crash flow

- [ ] Spawn a session running real claude.
- [ ] Kill the `claude.exe` process via Task Manager. Row dot turns red briefly (Error), then fades over 3s.

**Result:** [PASS / FAIL]

## Step 6: Reload preserves sessions

- [ ] With 2 active sessions, hit Ctrl+R (WebView reload).
- [ ] Sidebar repopulates with the same 2 rows.
- [ ] xterm scrollback is gone (known limitation).
- [ ] Sessions still respond to keystrokes.

**Result:** [PASS / FAIL]

## Decisions / changes to spec

[Anything the smoke run revealed that should update spec or generate Plan 4 tasks.]

## Follow-ups for Plan 4

[Items carrying forward.]
```

- [ ] **Step 2: Have the tester run through it**

(Per Plan 2's pattern, this step is human-driven. The agentic-worker should stop here and ask the user to perform the smoke check.)

- [ ] **Step 3: Commit results**

After the user fills in the doc:

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add docs/superpowers/spike-results/2026-05-02-plan-3-smoke.md
git commit -m "docs: plan 3 smoke verification results"
```

---

## Done criteria for Plan 3

- `cargo test --workspace -- --test-threads=1` passes **16 tests** (11 from Plan 2 + 2 lifecycle unit tests + 1 exit-code test + 2 new integration tests).
- `npx tsc --noEmit` clean for both `claude-multiplex/` and `claude-multiplex/e2e/`.
- `cd claude-multiplex/e2e && npm run e2e` passes **4 E2E scenarios** (2 spawn-multi + 1 lifecycle + 1 list-sessions-rehydrate). If `tauri-driver` is unavailable on the test machine, this is treated as PARTIAL with a note in the smoke results.
- App launches with empty sidebar; `Spawn` populates rows; clicking rows swaps panes; Kill / `/exit` / crash all hit the 3-second fade-then-remove flow; ChildExitNonZero correctly drives state to Error before the fade.
- `list_sessions` correctly hydrates the sidebar after a WebView reload.
- Spike-results doc committed with PASS/FAIL per checklist.

If all of the above hold, Plan 3 is complete and Plan 4 (multi-pane grid layouts, repo discovery, settings UI consent dialog, persistence/resume picker — choose subset based on real-usage feedback) is unblocked.
