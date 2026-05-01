# Claude Multiplex Plan 2 — Hooks Pipeline & State Machine

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire `claude.exe` → hook helper → local HTTP server → Rust state machine → Tauri event → frontend status indicator end-to-end in the existing single-pane app.

**Architecture:** Convert `claude-multiplex/` into a Cargo workspace with three members: the existing Tauri app (`src-tauri/`), a small `hook-helper/` sidecar exe that ships with the app, and a test-only `fake-claude/` binary for the integration test. Inside `src-tauri/`, fold Plan 1's `AppState` into a new `state_store` module that adds a pure transition function over the seven runtime states; add `hook_server` (axum on `127.0.0.1:<random>`) that consumes hook payloads via bearer-token auth and emits Tauri events; add `settings_patcher` for installing/uninstalling our hook entries against a fixture-tested JSON corpus. The frontend grows a 12px status dot and a `[hooks: …]` text label in the existing control bar.

**Tech Stack:** Rust 1.82+ · Tauri 2 · `portable-pty` 0.9 · `axum` 0.7 · `tokio` 1 · `serde` / `serde_json` · `subtle` (constant-time compare) · `rand` · `base64` · `tracing` · `ureq` 2 (helper only) · TypeScript 5 · Vite 5 · `@xterm/xterm` 5 · `@tauri-apps/plugin-clipboard-manager` 2 (already installed)

**Spec reference:** `docs/superpowers/specs/2026-05-01-claude-multiplex-plan-2-hooks-state.md`
**Parent design:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`

---

## File Structure

After Plan 2 completes, the project layout is:

```
claude-multiplex/
├── Cargo.toml                                 NEW — workspace manifest
├── package.json                               unchanged
├── src-tauri/                                 member: Tauri app
│   ├── Cargo.toml                             gets new deps (axum, tokio, base64, etc.)
│   ├── tauri.conf.json                        adds bundle.externalBin
│   ├── fixtures/settings/                     NEW — patcher fixture corpus
│   │   ├── empty.json
│   │   ├── unrelated_hooks.json
│   │   ├── ours_present.json
│   │   ├── ours_drifted.json
│   │   └── malformed.json
│   ├── tests/hook_pipeline.rs                 NEW — end-to-end integration test
│   └── src/
│       ├── main.rs                            unchanged
│       ├── lib.rs                             modified — start hook_server, register Store
│       ├── commands.rs                        modified — Store-based, adds hook commands
│       ├── pty.rs                             unchanged
│       ├── paths.rs                           modified — adds runtime_json_path / writer
│       ├── state_store.rs                     NEW — sessions map + state machine
│       ├── hook_server.rs                     NEW — axum server, token auth, event emit
│       └── settings_patcher.rs                NEW — install / uninstall / verify
├── hook-helper/                               NEW workspace member
│   ├── Cargo.toml
│   └── src/main.rs                            ureq POST to runtime.json's port
├── fake-claude/                               NEW workspace member (test-only)
│   ├── Cargo.toml
│   └── src/main.rs                            stdin script driver
├── src/
│   ├── main.ts                                modified — listens for session:state, updates dot
│   ├── terminal.ts                            unchanged
│   └── styles.css                             modified — adds .status-dot rules
└── index.html                                 modified — adds <span id="status-dot"> + label
```

**Responsibilities:**
- `state_store.rs` is one module: the session map, the `State` enum, and the pure `transition(state, event) -> state`.
- `hook_server.rs` owns the HTTP surface only — token gen, axum router, payload validation, event emission. It calls into `state_store` for transitions.
- `settings_patcher.rs` is pure JSON manipulation; takes a path, returns Diffs/HookHealth. Tests run against fixtures.
- `paths.rs` adds runtime.json read/write helpers; existing `local_app_dir` stays.
- `commands.rs` is the thin Tauri command surface (PTY commands moved to use Store; new `install_hooks`/`uninstall_hooks`/`verify_hooks`/`hooks_health` commands).
- `hook-helper/` is a tiny sync exe — reads `runtime.json`, reads stdin, POSTs.
- `fake-claude/` is a tiny test exe — reads its own stdin, shells out to the helper.
- `tests/hook_pipeline.rs` orchestrates: start hook_server, spawn fake-claude, drive script, assert state.

---

## Task 1: Convert to Cargo workspace

**Files:**
- Create: `claude-multiplex/Cargo.toml`

- [ ] **Step 1: Create the workspace manifest at `claude-multiplex/Cargo.toml`**

```toml
[workspace]
resolver = "2"
members = ["src-tauri"]

[workspace.package]
edition = "2021"
rust-version = "1.82"

[workspace.dependencies]
anyhow = "1"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
```

- [ ] **Step 2: Update `claude-multiplex/src-tauri/Cargo.toml` to inherit workspace settings**

In the `[package]` section of `src-tauri/Cargo.toml`, change:
```toml
edition = "2021"
```
to:
```toml
edition.workspace = true
rust-version.workspace = true
```

In the `[dependencies]` section, change `anyhow = "1"` (and `serde`/`serde_json` if present) to `anyhow.workspace = true` (and `serde.workspace = true`, etc.) so the workspace versions apply.

- [ ] **Step 3: Verify the workspace builds**

Run: `cd claude-multiplex && cargo check --workspace`
Expected: completes without errors. The existing `src-tauri` crate compiles as a workspace member.

- [ ] **Step 4: Verify existing tests still pass**

Run: `cd claude-multiplex && cargo test --workspace`
Expected: 2 tests pass (`paths::tests::local_app_dir_creates_directory`, `pty::tests::spawn_cmd_echo_emits_hello`).

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/Cargo.toml claude-multiplex/src-tauri/Cargo.toml
git commit -m "build: convert claude-multiplex to Cargo workspace"
```

---

## Task 2: Refactor `AppState` into `state_store::Store`

The new module will hold the same session map but as a richer `SessionRecord` so subsequent tasks can attach state and `claude_session_id`. No state machine logic yet — this task is pure refactoring.

**Files:**
- Create: `claude-multiplex/src-tauri/src/state_store.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Create `state_store.rs` with the new Store and SessionRecord**

```rust
use crate::pty::PtySession;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Spawning,
    Idle,
    Processing,
    Waiting,
    Attention,
    Closed,
    Error,
}

pub struct SessionRecord {
    pub state: State,
    pub last_event_at: Instant,
    pub claude_session_id: Option<String>,
    pub pty: PtySession,
}

#[derive(Default)]
pub struct Store {
    pub sessions: Mutex<HashMap<String, SessionRecord>>,
}

impl Store {
    pub fn new() -> Self {
        Self::default()
    }
}
```

- [ ] **Step 2: Replace `commands.rs`'s `AppState` with `state_store::Store`**

Open `claude-multiplex/src-tauri/src/commands.rs` and remove the `AppState` struct entirely. Replace `use crate::pty::{self, PtySession};` with `use crate::pty;` (PtySession is now accessed via `state_store::SessionRecord.pty`). Add `use crate::state_store::{SessionRecord, State, Store};` at the top.

Each `#[tauri::command]` that took `state: State<'_, AppState>` now takes `state: State<'_, Store>`. Each lookup pattern changes from:
```rust
let session = sessions.get(&session_id).ok_or_else(|| ...)?;
session.write(&data).map_err(|e| format!("write failed: {e}"))
```
to:
```rust
let record = sessions.get(&session_id).ok_or_else(|| format!("unknown session_id: {session_id}"))?;
record.pty.write(&data).map_err(|e| format!("write failed: {e}"))
```

For `spawn_pty`, replace the final `sessions.insert(session_id.clone(), session)` with:
```rust
sessions.insert(session_id.clone(), SessionRecord {
    state: State::Spawning,
    last_event_at: Instant::now(),
    claude_session_id: None,
    pty: session,
});
```
Add `use std::time::Instant;` to commands.rs.

For `pty_kill`, replace `let session = sessions.remove(...)` + `session.kill()` with:
```rust
let record = sessions.remove(&session_id).ok_or_else(|| format!("unknown session_id: {session_id}"))?;
record.pty.kill().map_err(|e| format!("kill failed: {e}"))?;
```

- [ ] **Step 3: Replace `lib.rs` to register `Store` and the new module**

```rust
mod commands;
mod paths;
mod pty;
mod state_store;

use state_store::Store;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Store::new())
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 4: Verify it compiles and existing tests still pass**

Run: `cd claude-multiplex && cargo test --workspace`
Expected: 2 tests pass (same as before).

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "refactor: fold AppState into state_store::Store"
```

---

## Task 3: Add the state machine to `state_store`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/state_store.rs`

- [ ] **Step 1: Define the `HookEvent` enum and write the failing transition test**

Append to `state_store.rs`:

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookEvent {
    SessionStart,
    UserPromptSubmit,
    Notification,
    PostToolUse,
    Stop,
    SessionEnd,
    ChildExitNonZero,
}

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
        // UserPromptSubmit from Attention is already covered by the arm above; only
        // PostToolUse needs an Attention-specific arm.
        (Attention, PostToolUse) => Processing,
        (Processing, Stop) => Waiting,
        _ => {
            tracing::warn!(?current, ?event, "no transition defined; staying put");
            current
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            (Spawning, SessionEnd, Closed),
            (Idle, SessionEnd, Closed),
            (Processing, SessionEnd, Closed),
            (Closed, SessionEnd, Closed),
            (Idle, ChildExitNonZero, Error),
            (Processing, ChildExitNonZero, Error),
        ]
    }

    #[test]
    fn defined_transitions_match_table() {
        for (from, event, expected_to) in cases() {
            let actual = transition(from, event);
            assert_eq!(actual, expected_to, "transition({:?}, {:?}) -> {:?}, expected {:?}", from, event, actual, expected_to);
        }
    }

    #[test]
    fn all_undefined_non_terminal_pairs_are_noops() {
        use HookEvent::*;
        use State::*;
        let states = [Spawning, Idle, Processing, Waiting, Attention, Closed, Error];
        let events = [SessionStart, UserPromptSubmit, Notification, PostToolUse, Stop];
        // SessionEnd and ChildExitNonZero are intentionally excluded — they apply to all
        // states by spec ("any → Closed", "any → Error") and are exhaustively covered
        // by `defined_transitions_match_table` plus the `_, SessionEnd` / `_, ChildExitNonZero`
        // arms in transition().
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
}
```

- [ ] **Step 2: Add `tracing` to workspace + src-tauri deps**

In `claude-multiplex/Cargo.toml`'s `[workspace.dependencies]` add:
```toml
tracing = "0.1"
```
In `claude-multiplex/src-tauri/Cargo.toml`'s `[dependencies]` add:
```toml
tracing.workspace = true
```

- [ ] **Step 3: Run the tests**

Run: `cd claude-multiplex && cargo test --workspace state_store::`
Expected: `defined_transitions_match_table ... ok` and `undefined_pair_is_a_noop ... ok`.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/Cargo.toml claude-multiplex/src-tauri/Cargo.toml claude-multiplex/src-tauri/src/state_store.rs
git commit -m "feat(state): add HookEvent + transition function with table-driven test"
```

---

## Task 4: `paths::runtime_json_path` writer

**Files:**
- Modify: `claude-multiplex/src-tauri/src/paths.rs`

- [ ] **Step 1: Add the `runtime.json` API**

Append to `claude-multiplex/src-tauri/src/paths.rs`:

```rust
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RuntimeJson {
    pub port: u16,
    pub token: String,
}

pub fn runtime_json_path() -> Result<PathBuf> {
    Ok(local_app_dir()?.join("runtime.json"))
}

pub fn write_runtime_json(rt: &RuntimeJson) -> Result<()> {
    let path = runtime_json_path()?;
    let json = serde_json::to_string(rt)?;
    std::fs::write(&path, json)?;
    Ok(())
}

pub fn read_runtime_json() -> Result<RuntimeJson> {
    let path = runtime_json_path()?;
    let bytes = std::fs::read(&path)?;
    Ok(serde_json::from_slice(&bytes)?)
}
```

- [ ] **Step 2: Add `serde_json` to src-tauri deps**

In `claude-multiplex/src-tauri/Cargo.toml`'s `[dependencies]` add (if not already present):
```toml
serde.workspace = true
serde_json.workspace = true
```

- [ ] **Step 3: Add the round-trip test**

Append to `paths.rs` inside the existing `#[cfg(test)] mod tests`:

```rust
    #[test]
    fn runtime_json_round_trips() {
        let rt = RuntimeJson { port: 51234, token: "abc123".into() };
        write_runtime_json(&rt).expect("write");
        let read = read_runtime_json().expect("read");
        assert_eq!(read.port, 51234);
        assert_eq!(read.token, "abc123");
    }
```

- [ ] **Step 4: Run the test**

Run: `cd claude-multiplex && cargo test --workspace paths::tests::runtime_json_round_trips`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(paths): runtime.json read/write helpers"
```

---

## Task 5: `hook_server` skeleton (axum + token auth + state-machine dispatch)

**Files:**
- Create: `claude-multiplex/src-tauri/src/hook_server.rs`
- Modify: `claude-multiplex/src-tauri/Cargo.toml`

The server is testable in isolation: it accepts a callback for emitting state-change events so the integration test (Task 13) can record events without a Tauri AppHandle.

- [ ] **Step 1: Add deps to `src-tauri/Cargo.toml`**

In `[dependencies]`:
```toml
axum = "0.7"
tokio = { version = "1", features = ["full"] }
base64 = "0.22"
rand = "0.8"
subtle = "2"
```

- [ ] **Step 2: Create `claude-multiplex/src-tauri/src/hook_server.rs`**

```rust
use crate::paths::{self, RuntimeJson};
use crate::state_store::{HookEvent, Store, State};
use anyhow::Result;
use axum::{
    extract::State as AxumState,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Instant;
use subtle::ConstantTimeEq;

#[derive(Deserialize, Debug)]
pub struct HookPayload {
    pub session_id: String,
    pub event: String,
    pub claude_session_id: Option<String>,
    #[allow(dead_code)]
    pub transcript_path: Option<String>,
    #[allow(dead_code)]
    pub ts: Option<i64>,
}

#[derive(Serialize, Clone)]
pub struct StateChange {
    pub session_id: String,
    pub state: State,
    pub claude_session_id: Option<String>,
}

pub type EmitFn = Arc<dyn Fn(StateChange) + Send + Sync>;

#[derive(Clone)]
struct ServerState {
    store: Arc<Store>,
    token: Arc<String>,
    emit: EmitFn,
}

pub struct ServerHandle {
    pub port: u16,
    pub token: String,
}

/// Starts the hook server on a random localhost port. Writes runtime.json and returns a handle.
pub async fn start(store: Arc<Store>, emit: EmitFn) -> Result<ServerHandle> {
    let token = generate_token();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();

    paths::write_runtime_json(&RuntimeJson { port, token: token.clone() })?;

    let server_state = ServerState {
        store,
        token: Arc::new(token.clone()),
        emit,
    };

    let app = Router::new()
        .route("/hook", post(handle_hook))
        .with_state(server_state);

    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            tracing::error!(error = ?e, "hook server crashed");
        }
    });

    Ok(ServerHandle { port, token })
}

fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn parse_event(s: &str) -> Option<HookEvent> {
    Some(match s {
        "SessionStart" => HookEvent::SessionStart,
        "UserPromptSubmit" => HookEvent::UserPromptSubmit,
        "Notification" => HookEvent::Notification,
        "PostToolUse" => HookEvent::PostToolUse,
        "Stop" => HookEvent::Stop,
        "SessionEnd" => HookEvent::SessionEnd,
        _ => return None,
    })
}

async fn handle_hook(
    AxumState(state): AxumState<ServerState>,
    headers: HeaderMap,
    Json(payload): Json<HookPayload>,
) -> StatusCode {
    if !valid_token(&headers, &state.token) {
        tracing::warn!("hook rejected: invalid bearer token");
        return StatusCode::UNAUTHORIZED;
    }

    let Some(event) = parse_event(&payload.event) else {
        tracing::warn!(event = %payload.event, "hook rejected: unknown event");
        return StatusCode::BAD_REQUEST;
    };

    let mut sessions = state.store.sessions.lock().expect("store mutex");
    let Some(record) = sessions.get_mut(&payload.session_id) else {
        tracing::warn!(session_id = %payload.session_id, "hook for unknown session; dropping");
        return StatusCode::OK; // 200 so helper doesn't retry / surface to user
    };

    let new_state = crate::state_store::transition(record.state, event);
    record.state = new_state;
    record.last_event_at = Instant::now();
    if record.claude_session_id.is_none() {
        if let Some(cs) = payload.claude_session_id.clone() {
            record.claude_session_id = Some(cs);
        }
    }

    let change = StateChange {
        session_id: payload.session_id.clone(),
        state: new_state,
        claude_session_id: record.claude_session_id.clone(),
    };
    drop(sessions);
    (state.emit)(change);

    StatusCode::OK
}

fn valid_token(headers: &HeaderMap, expected: &str) -> bool {
    let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Some(provided) = auth.strip_prefix("Bearer ") else { return false; };
    provided.as_bytes().ct_eq(expected.as_bytes()).into()
}
```

- [ ] **Step 3: Declare the module and verify it compiles**

In `claude-multiplex/src-tauri/src/lib.rs`, add `mod hook_server;` next to the other module declarations.

Run: `cd claude-multiplex && cargo check --workspace`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(hook_server): axum endpoint + bearer auth + state dispatch"
```

---

## Task 6: Wire `hook_server` into Tauri startup; emit `session:state:<id>` events

**Files:**
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Replace `lib.rs` so the server starts in `setup` and emits via the AppHandle**

```rust
mod commands;
mod hook_server;
mod paths;
mod pty;
mod state_store;

use std::sync::Arc;
use state_store::Store;
use tauri::Emitter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Arc::new(Store::new()))
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
        ])
        .setup(|app| {
            let app_handle = app.handle().clone();
            let store: tauri::State<Arc<Store>> = app.state();
            let store_arc = store.inner().clone();

            let emit_handle = app_handle.clone();
            let emit: hook_server::EmitFn = Arc::new(move |change| {
                let event_name = format!("session:state:{}", change.session_id);
                if let Err(e) = emit_handle.emit(&event_name, &change) {
                    tracing::warn!(error = ?e, event = %event_name, "emit failed");
                }
            });

            tauri::async_runtime::spawn(async move {
                match hook_server::start(store_arc, emit).await {
                    Ok(handle) => tracing::info!(port = handle.port, "hook server started"),
                    Err(e) => tracing::error!(error = ?e, "hook server failed to start"),
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 2: Update `commands.rs` to take `Arc<Store>` instead of `Store`**

Each command's `state: State<'_, Store>` becomes `state: State<'_, Arc<Store>>`. Inside, use `state.sessions.lock()` as before — the deref through `Arc` is automatic.

- [ ] **Step 3: Verify the app still builds**

Run: `cd claude-multiplex && cargo check --workspace`
Expected: clean. The Tauri app now spawns the hook server in its async runtime at startup.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(lib): start hook_server on app launch and wire emit to AppHandle"
```

---

## Task 7: `spawn_pty` injects `CLAUDE_MULTIPLEX_SESSION_ID` automatically

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: In `commands.rs`, add the env var to the spawn call**

Find the `pty::spawn(&cmd, &args_ref, &cwd, &env, cols, rows)` call inside `spawn_pty`. Before it, add:

```rust
let session_id = Uuid::new_v4().to_string();
let mut env_with_id: Vec<(String, String)> = env.clone();
env_with_id.push(("CLAUDE_MULTIPLEX_SESSION_ID".to_string(), session_id.clone()));
```

Then change the spawn call to use `&env_with_id`:
```rust
let (session, rx) = pty::spawn(&cmd, &args_ref, &cwd, &env_with_id, cols, rows)
    .map_err(|e| format!("spawn failed: {e}"))?;
```

Remove the existing `let session_id = Uuid::new_v4().to_string();` line that came after the spawn call (we hoisted it).

- [ ] **Step 2: Frontend stops passing the placeholder env**

In `claude-multiplex/src/main.ts`, find the `spawnBtn.addEventListener("click", ...)` handler and locate:
```ts
const env: [string, string][] = [
  ["CLAUDE_MULTIPLEX_SESSION_ID", "spike-session"],
];
```
Replace with:
```ts
const env: [string, string][] = [];
```

- [ ] **Step 3: Verify**

Run: `cd claude-multiplex && cargo check --workspace && npx tsc --noEmit`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src/main.ts
git commit -m "feat: spawn_pty injects CLAUDE_MULTIPLEX_SESSION_ID automatically"
```

---

## Task 8: `hook-helper` workspace member

**Files:**
- Create: `claude-multiplex/hook-helper/Cargo.toml`
- Create: `claude-multiplex/hook-helper/src/main.rs`
- Modify: `claude-multiplex/Cargo.toml` (workspace members)

- [ ] **Step 1: Create the helper crate manifest**

`claude-multiplex/hook-helper/Cargo.toml`:
```toml
[package]
name = "hook-helper"
version = "0.1.0"
edition.workspace = true

[[bin]]
name = "claude-multiplex-hook"
path = "src/main.rs"

[dependencies]
anyhow.workspace = true
serde.workspace = true
serde_json.workspace = true
ureq = { version = "2", features = ["json"] }
```

- [ ] **Step 2: Create the helper source**

`claude-multiplex/hook-helper/src/main.rs`:
```rust
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::env;
use std::io::Read;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
struct RuntimeJson {
    port: u16,
    token: String,
}

#[derive(Deserialize)]
struct HookStdinPayload {
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    transcript_path: Option<String>,
}

#[derive(Serialize)]
struct OutgoingPayload<'a> {
    session_id: String,
    event: &'a str,
    claude_session_id: Option<String>,
    transcript_path: Option<String>,
    ts: i128,
}

fn main() -> ExitCode {
    if let Err(e) = run() {
        // Helper exits 0 silently on any failure so Claude's behavior is unaffected.
        eprintln!("hook helper non-fatal error: {e:#}");
    }
    ExitCode::from(0)
}

fn run() -> Result<()> {
    let event_arg = env::args()
        .nth(1)
        .ok_or_else(|| anyhow!("missing event argument"))?;

    // Silently no-op when invoked outside a managed session. Claude launched directly
    // by the user (not via our app) won't have CLAUDE_MULTIPLEX_SESSION_ID set; we must
    // not emit anything to stderr in that case.
    let Ok(our_session_id) = env::var("CLAUDE_MULTIPLEX_SESSION_ID") else {
        return Ok(());
    };

    let runtime_path = runtime_json_path()?;
    let runtime: RuntimeJson = {
        let bytes = std::fs::read(&runtime_path)
            .with_context(|| format!("read {}", runtime_path.display()))?;
        serde_json::from_slice(&bytes).context("parse runtime.json")?
    };

    let mut stdin_buf = String::new();
    std::io::stdin().read_to_string(&mut stdin_buf).ok();
    let parsed: HookStdinPayload = serde_json::from_str(&stdin_buf).unwrap_or(HookStdinPayload {
        session_id: None,
        transcript_path: None,
    });

    let payload = OutgoingPayload {
        session_id: our_session_id,
        event: &event_arg,
        claude_session_id: parsed.session_id,
        transcript_path: parsed.transcript_path,
        ts: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i128).unwrap_or(0),
    };

    // Bound the helper's runtime so a stuck server can never hang Claude's hook subprocess.
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_millis(500))
        .timeout(Duration::from_secs(2))
        .build();

    let url = format!("http://127.0.0.1:{}/hook", runtime.port);
    let _ = agent
        .post(&url)
        .set("Authorization", &format!("Bearer {}", runtime.token))
        .send_json(serde_json::to_value(&payload)?);

    Ok(())
}

fn runtime_json_path() -> Result<PathBuf> {
    let base = std::env::var("LOCALAPPDATA").context("LOCALAPPDATA not set")?;
    Ok(PathBuf::from(base).join("ClaudeMultiplex").join("runtime.json"))
}
```

- [ ] **Step 3: Add `hook-helper` to the workspace**

In `claude-multiplex/Cargo.toml`, change:
```toml
members = ["src-tauri"]
```
to:
```toml
members = ["src-tauri", "hook-helper"]
```

- [ ] **Step 4: Verify it builds**

Run: `cd claude-multiplex && cargo build --bin claude-multiplex-hook`
Expected: produces `target/debug/claude-multiplex-hook.exe` (Windows). No errors.

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/Cargo.toml claude-multiplex/hook-helper
git commit -m "feat(helper): claude-multiplex-hook sidecar binary"
```

---

## Task 9: `settings_patcher` module + fixture corpus

**Files:**
- Create: `claude-multiplex/src-tauri/src/settings_patcher.rs`
- Create: `claude-multiplex/src-tauri/fixtures/settings/empty.json`
- Create: `claude-multiplex/src-tauri/fixtures/settings/unrelated_hooks.json`
- Create: `claude-multiplex/src-tauri/fixtures/settings/ours_present.json`
- Create: `claude-multiplex/src-tauri/fixtures/settings/ours_drifted.json`
- Create: `claude-multiplex/src-tauri/fixtures/settings/malformed.json`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

The five hooks we install: `Stop`, `UserPromptSubmit`, `Notification`, `SessionStart`, `SessionEnd`.

- [ ] **Step 1: Create the fixture files**

`empty.json`:
```json
{}
```

`unrelated_hooks.json`:
```json
{
  "hooks": {
    "PreCompact": [
      { "matcher": "", "hooks": [{ "type": "command", "command": "some-other-tool" }] }
    ]
  }
}
```

`ours_present.json` (commands contain `claude-multiplex-hook` so `is_ours` recognizes them; the test's `helper_path()` matches this exact path):
```json
{
  "hooks": {
    "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\Tools\\claude-multiplex-hook Stop" }] }],
    "UserPromptSubmit": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\Tools\\claude-multiplex-hook UserPromptSubmit" }] }],
    "Notification": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\Tools\\claude-multiplex-hook Notification" }] }],
    "SessionStart": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\Tools\\claude-multiplex-hook SessionStart" }] }],
    "SessionEnd": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\Tools\\claude-multiplex-hook SessionEnd" }] }]
  }
}
```

`ours_drifted.json` (same `claude-multiplex-hook` binary name so `is_ours` recognizes it as ours, but at a different path so `matches_command` fails the exact-match check → Drifted):
```json
{
  "hooks": {
    "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\OldPath\\claude-multiplex-hook Stop" }] }],
    "UserPromptSubmit": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\OldPath\\claude-multiplex-hook UserPromptSubmit" }] }],
    "Notification": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\OldPath\\claude-multiplex-hook Notification" }] }],
    "SessionStart": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\OldPath\\claude-multiplex-hook SessionStart" }] }],
    "SessionEnd": [{ "matcher": "", "hooks": [{ "type": "command", "command": "C:\\OldPath\\claude-multiplex-hook SessionEnd" }] }]
  }
}
```

`malformed.json`:
```json
{ "hooks": { "Stop": [], }
```

- [ ] **Step 2: Create the patcher module**

`claude-multiplex/src-tauri/src/settings_patcher.rs`:
```rust
use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const HOOK_EVENTS: &[&str] = &[
    "Stop",
    "UserPromptSubmit",
    "Notification",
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
    format!("{} {}", helper_path.display(), event)
}

fn home_dir() -> Result<PathBuf> {
    let h = std::env::var("USERPROFILE").context("USERPROFILE not set")?;
    Ok(PathBuf::from(h))
}

fn ensure_within_home(target: &Path) -> Result<()> {
    let canonical = std::fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let home = std::fs::canonicalize(home_dir()?)?;
    if !canonical.starts_with(&home) {
        return Err(anyhow!(
            "settings target {} is outside %USERPROFILE% ({})",
            canonical.display(),
            home.display()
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

pub fn install(settings_path: &Path, helper_path: &Path) -> Result<()> {
    ensure_within_home(settings_path)?;
    let mut value = if settings_path.exists() {
        read_json(settings_path)?
    } else {
        json!({})
    };

    let hooks_obj = value
        .as_object_mut()
        .ok_or_else(|| anyhow!("settings.json root is not an object"))?
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| anyhow!("settings.json /hooks is not an object"))?
        as *mut serde_json::Map<String, Value>;
    let hooks_obj = unsafe { &mut *hooks_obj };

    for event in HOOK_EVENTS {
        let cmd = expected_command(helper_path, event);
        let entry = json!([{ "matcher": "", "hooks": [{ "type": "command", "command": cmd }] }]);
        hooks_obj.insert(event.to_string(), entry);
    }

    atomic_write(settings_path, &serde_json::to_string_pretty(&value)?)?;
    Ok(())
}

pub fn uninstall(settings_path: &Path) -> Result<()> {
    ensure_within_home(settings_path)?;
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

    fn copy_fixture_to_tmp(name: &str) -> (TempDir, PathBuf) {
        let dir = TempDir::new().expect("tempdir");
        // place fake USERPROFILE
        std::env::set_var("USERPROFILE", dir.path());
        let dest = dir.path().join("settings.json");
        std::fs::copy(fixture(name), &dest).expect("copy fixture");
        (dir, dest)
    }

    fn write_to_tmp(contents: &str) -> (TempDir, PathBuf) {
        let dir = TempDir::new().expect("tempdir");
        std::env::set_var("USERPROFILE", dir.path());
        let dest = dir.path().join("settings.json");
        std::fs::write(&dest, contents).expect("write");
        (dir, dest)
    }

    fn helper_path() -> PathBuf { PathBuf::from("C:\\Tools\\claude-multiplex-hook") }

    #[test]
    fn empty_install_uninstall_round_trip() {
        let (_dir, path) = copy_fixture_to_tmp("empty.json");
        install(&path, &helper_path()).expect("install");
        assert_eq!(verify(&path, &helper_path()).unwrap(), HookHealth::Healthy);
        uninstall(&path).expect("uninstall");
        let v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let hooks = v.get("hooks").and_then(|h| h.as_object());
        assert!(hooks.map(|m| m.is_empty()).unwrap_or(true), "hooks should be empty after uninstall");
    }

    #[test]
    fn unrelated_hooks_left_alone() {
        let (_dir, path) = copy_fixture_to_tmp("unrelated_hooks.json");
        install(&path, &helper_path()).expect("install");
        let after_install: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let pre = after_install.pointer("/hooks/PreCompact").expect("PreCompact still present");
        assert_eq!(pre.as_array().unwrap().len(), 1);
        uninstall(&path).expect("uninstall");
        let after_uninstall: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(after_uninstall.pointer("/hooks/PreCompact").is_some(), "PreCompact survived uninstall");
        assert!(after_uninstall.pointer("/hooks/Stop").is_none(), "Stop removed");
    }

    #[test]
    fn ours_present_install_is_idempotent() {
        let (_dir, path) = copy_fixture_to_tmp("ours_present.json");
        let pre = std::fs::read_to_string(&path).unwrap();
        install(&path, &helper_path()).expect("install");
        assert_eq!(verify(&path, &helper_path()).unwrap(), HookHealth::Healthy);
        // Second install should not duplicate
        install(&path, &helper_path()).expect("install");
        let v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let stop_arr = v.pointer("/hooks/Stop").and_then(|s| s.as_array()).unwrap();
        assert_eq!(stop_arr.len(), 1, "Stop entry not duplicated");
        let _ = pre;
    }

    #[test]
    fn drifted_is_detected_and_repaired() {
        let (_dir, path) = copy_fixture_to_tmp("ours_drifted.json");
        match verify(&path, &helper_path()).unwrap() {
            HookHealth::Drifted { details } => assert!(!details.is_empty()),
            other => panic!("expected Drifted, got {other:?}"),
        }
        install(&path, &helper_path()).expect("install");
        assert_eq!(verify(&path, &helper_path()).unwrap(), HookHealth::Healthy);
    }

    #[test]
    fn malformed_json_returns_err() {
        let (_dir, path) = copy_fixture_to_tmp("malformed.json");
        let result = install(&path, &helper_path());
        assert!(result.is_err(), "install should fail on malformed JSON");
        let result = verify(&path, &helper_path());
        assert!(result.is_err(), "verify should fail on malformed JSON");
    }

    #[test]
    fn target_outside_home_is_refused() {
        let (_dir, path) = write_to_tmp("{}");
        // After write_to_tmp, USERPROFILE is the tempdir. Now move "home" elsewhere so path is outside.
        let other = TempDir::new().unwrap();
        std::env::set_var("USERPROFILE", other.path());
        let result = install(&path, &helper_path());
        assert!(result.is_err(), "install should refuse path outside USERPROFILE");
    }
}
```

Note: `is_ours` matches *only* commands containing `claude-multiplex-hook` so it cannot accidentally identify unrelated user hooks as ours during uninstall. Fixtures use `claude-multiplex-hook` in their command paths (the drift fixture lives at `C:\OldPath\claude-multiplex-hook` while production lives at the real install path) so the same matcher works in tests and production.

- [ ] **Step 3: Add `tempfile` to dev deps**

In `claude-multiplex/src-tauri/Cargo.toml`, add a `[dev-dependencies]` section if absent:
```toml
[dev-dependencies]
tempfile = "3"
```

- [ ] **Step 4: Wire the module into `lib.rs`**

In `claude-multiplex/src-tauri/src/lib.rs`, add `mod settings_patcher;` next to the other module declarations.

- [ ] **Step 5: Run the tests**

Run: `cd claude-multiplex && cargo test --workspace settings_patcher::`
Expected: all six tests pass.

- [ ] **Step 6: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(patcher): install/uninstall/verify with fixture corpus"
```

---

## Task 10: Tauri commands `install_hooks`, `uninstall_hooks`, `verify_hooks`, `hooks_health`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Append the new commands to `commands.rs`**

Add these `use` lines to the top of `commands.rs` (alongside the existing imports):
```rust
use crate::settings_patcher::{self, HookHealth};
use std::path::{Path, PathBuf};
```

Then append:
```rust
fn settings_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE").map_err(|_| "USERPROFILE not set".to_string())?;
    Ok(Path::new(&home).join(".claude").join("settings.json"))
}

fn helper_exe_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // In dev, the workspace target dir holds the binary; in prod, Tauri sidecar resolution returns it.
    // For Plan 2, fall back to a workspace-relative debug path when the resource path doesn't exist.
    let resource = app
        .path()
        .resource_dir()
        .map_err(|e| format!("resource_dir: {e}"))?
        .join("claude-multiplex-hook.exe");
    if resource.exists() {
        return Ok(resource);
    }
    // Dev fallback: workspace target/debug. Layout assumption: CARGO_MANIFEST_DIR is
    // claude-multiplex/src-tauri so .. lands on the workspace root.
    let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".to_string());
    let dev = Path::new(&manifest)
        .join("..")
        .join("target")
        .join("debug")
        .join("claude-multiplex-hook.exe");
    if dev.exists() {
        return Ok(dev);
    }
    Err(format!(
        "hook helper binary not found at {} — run `cargo build --bin claude-multiplex-hook` first",
        dev.display()
    ))
}

#[tauri::command]
pub fn install_hooks(app: tauri::AppHandle) -> Result<(), String> {
    let s = settings_path()?;
    let h = helper_exe_path(&app)?;
    settings_patcher::install(&s, &h).map_err(|e| format!("install: {e}"))
}

#[tauri::command]
pub fn uninstall_hooks() -> Result<(), String> {
    let s = settings_path()?;
    settings_patcher::uninstall(&s).map_err(|e| format!("uninstall: {e}"))
}

#[tauri::command]
pub fn verify_hooks(app: tauri::AppHandle) -> Result<String, String> {
    let s = settings_path()?;
    let h = helper_exe_path(&app)?;
    let result = settings_patcher::verify(&s, &h).map_err(|e| format!("verify: {e}"))?;
    // TODO(plan-3): surface `Drifted { details }` so the consent UI can show what drifted.
    Ok(match result {
        HookHealth::Healthy => "healthy".into(),
        HookHealth::Missing => "missing".into(),
        HookHealth::Drifted { .. } => "drifted".into(),
    })
}

#[tauri::command]
pub fn hooks_health(app: tauri::AppHandle) -> Result<String, String> {
    verify_hooks(app)
}
```

(Need `tauri::Manager` to call `app.path()`. Add `use tauri::Manager;` to the imports.)

- [ ] **Step 2: Register the commands**

In `claude-multiplex/src-tauri/src/lib.rs`'s `invoke_handler!` macro, add:
```rust
            commands::install_hooks,
            commands::uninstall_hooks,
            commands::verify_hooks,
            commands::hooks_health,
```

- [ ] **Step 3: Verify**

Run: `cd claude-multiplex && cargo check --workspace`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "feat(commands): install_hooks / uninstall_hooks / verify_hooks / hooks_health"
```

---

## Task 11: `fake-claude` test crate

**Files:**
- Create: `claude-multiplex/fake-claude/Cargo.toml`
- Create: `claude-multiplex/fake-claude/src/main.rs`
- Modify: `claude-multiplex/Cargo.toml` (workspace members)

- [ ] **Step 1: Create the manifest**

`claude-multiplex/fake-claude/Cargo.toml`:
```toml
[package]
name = "fake-claude"
version = "0.1.0"
edition.workspace = true

[[bin]]
name = "fake-claude"
path = "src/main.rs"

[dependencies]
serde_json.workspace = true
```

- [ ] **Step 2: Create the source**

`claude-multiplex/fake-claude/src/main.rs`:
```rust
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

fn main() {
    let helper = std::env::var("FAKE_CLAUDE_HELPER")
        .ok()
        .map(PathBuf::from)
        .expect("FAKE_CLAUDE_HELPER must be set to the helper exe path");

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let line = match line { Ok(l) => l, Err(_) => break };
        let line = line.trim();
        if line.is_empty() { continue; }
        if let Some(event) = line.strip_prefix("emit-hook ") {
            let payload = serde_json::json!({
                "session_id": "claude-uuid-fixed",
                "transcript_path": "C:\\fake\\transcript.jsonl"
            });
            let mut child = Command::new(&helper)
                .arg(event)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn helper");
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(payload.to_string().as_bytes());
            }
            let _ = child.wait();
        } else if let Some(code) = line.strip_prefix("exit ") {
            let n: i32 = code.parse().unwrap_or(0);
            std::process::exit(n);
        } else {
            eprintln!("fake-claude: unknown command: {line}");
        }
    }
}
```

- [ ] **Step 3: Add to workspace**

In `claude-multiplex/Cargo.toml`, change:
```toml
members = ["src-tauri", "hook-helper"]
```
to:
```toml
members = ["src-tauri", "hook-helper", "fake-claude"]
```

- [ ] **Step 4: Verify it builds**

Run: `cd claude-multiplex && cargo build --bin fake-claude`
Expected: produces `target/debug/fake-claude.exe`.

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/Cargo.toml claude-multiplex/fake-claude
git commit -m "test: fake-claude harness for hook-pipeline integration tests"
```

---

## Task 12: Integration test — full hook pipeline

**Files:**
- Create: `claude-multiplex/src-tauri/tests/hook_pipeline.rs`

The test populates the `Store` with a real (trivial) PTY session — a `cmd.exe /c timeout 30` process — to satisfy `SessionRecord`'s `pty: PtySession` field without needing a test-only constructor. The test isolates `LOCALAPPDATA` to a tempdir so it doesn't read or overwrite the user's real `runtime.json`.

- [ ] **Step 1: Write the integration test**

`claude-multiplex/src-tauri/tests/hook_pipeline.rs`:
```rust
//! End-to-end pipeline test: spawns hook_server + fake-claude, drives the script,
//! and asserts state_store transitions match the table.

use claude_multiplex_lib::hook_server;
use claude_multiplex_lib::pty;
use claude_multiplex_lib::state_store::{SessionRecord, State, Store};

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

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

#[tokio::test]
async fn full_pipeline_transitions_match() {
    // Isolate LOCALAPPDATA so we don't touch the user's real runtime.json.
    let temp = tempfile::TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", temp.path());

    let store = Arc::new(Store::new());
    let session_id = "test-session-1".to_string();

    // Spawn a trivial long-running PTY child so SessionRecord has a real pty.
    let (pty_session, _rx) = pty::spawn(
        "cmd.exe",
        &["/c", "timeout", "30"],
        ".",
        &[],
        80,
        24,
    )
    .expect("spawn placeholder PTY");

    {
        let mut sessions = store.sessions.lock().unwrap();
        sessions.insert(
            session_id.clone(),
            SessionRecord {
                state: State::Spawning,
                last_event_at: Instant::now(),
                claude_session_id: None,
                pty: pty_session,
            },
        );
    }

    let captured: Arc<Mutex<Vec<(String, State)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = captured.clone();
    let emit: hook_server::EmitFn = Arc::new(move |change| {
        captured_clone
            .lock()
            .unwrap()
            .push((change.session_id, change.state));
    });

    let _handle = hook_server::start(store.clone(), emit)
        .await
        .expect("start server");

    let mut fake = Command::new(fake_claude_exe())
        .env("CLAUDE_MULTIPLEX_SESSION_ID", &session_id)
        .env("FAKE_CLAUDE_HELPER", helper_exe())
        .env("LOCALAPPDATA", temp.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn fake-claude");

    {
        let stdin = fake.stdin.as_mut().expect("stdin");
        writeln!(stdin, "emit-hook SessionStart").unwrap();
        writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
        writeln!(stdin, "emit-hook Notification").unwrap();
        writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
        writeln!(stdin, "emit-hook Stop").unwrap();
        writeln!(stdin, "emit-hook SessionEnd").unwrap();
        writeln!(stdin, "exit 0").unwrap();
    }

    let _ = fake.wait().expect("fake exits");

    // Allow the final hook to flush through axum + emit callback.
    tokio::time::sleep(Duration::from_millis(300)).await;

    let states: Vec<State> = captured
        .lock()
        .unwrap()
        .iter()
        .map(|(_id, s)| *s)
        .collect();

    use State::*;
    assert_eq!(
        states,
        vec![Idle, Processing, Attention, Processing, Waiting, Closed],
        "transition sequence mismatch (got {states:?})"
    );

    // Cleanup: kill the placeholder PTY.
    let mut sessions = store.sessions.lock().unwrap();
    if let Some(record) = sessions.remove(&session_id) {
        let _ = record.pty.kill();
    }
}
```

- [ ] **Step 2: Expose the lib publicly so the integration test can import it**

Tauri's generated `src-tauri` is normally a binary crate. For the integration test to import `state_store` and `hook_server`, the crate name must be importable. Tauri's default `Cargo.toml` already names the lib (e.g. `claude_multiplex_lib`); confirm by reading `claude-multiplex/src-tauri/Cargo.toml` for the `[lib]` section.

If absent, add to `claude-multiplex/src-tauri/Cargo.toml`:
```toml
[lib]
name = "claude_multiplex_lib"
crate-type = ["staticlib", "cdylib", "rlib"]
```

In `lib.rs`, declare modules `pub`:
```rust
pub mod commands;
pub mod hook_server;
pub mod paths;
pub mod pty;
pub mod settings_patcher;
pub mod state_store;
```

- [ ] **Step 3: Run the integration test**

Run: `cd claude-multiplex && cargo build --bin claude-multiplex-hook --bin fake-claude && cargo test --workspace --test hook_pipeline`
Expected: PASS — `full_pipeline_transitions_match`.

- [ ] **Step 4: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/src-tauri
git commit -m "test: end-to-end hook pipeline (fake-claude → helper → server → state_store)"
```

---

## Task 13: Frontend status indicator

**Files:**
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/styles.css`
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Add the dot and label to the bar**

In `claude-multiplex/index.html`, inside the existing `<div id="bar">`, between the `args` label and the `Spawn` button:
```html
      <span id="status-dot" class="status-dot status-spawning" title="Idle"></span>
      <span id="hooks-label" class="hooks-label">[hooks: ?]</span>
```

- [ ] **Step 2: Add the styles**

Append to `claude-multiplex/src/styles.css`:
```css
.status-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  display: inline-block;
  margin-left: 6px;
  background: #888;
}
.status-dot.status-spawning   { background: #888; }
.status-dot.status-idle       { background: #3a3; }
.status-dot.status-processing { background: #36c; animation: pulse 1.2s infinite; }
.status-dot.status-waiting    { background: #3f3; }
.status-dot.status-attention  { background: #fa3; animation: pulse 1.2s infinite; }
.status-dot.status-closed     { background: #888; }
.status-dot.status-error      { background: #c33; }
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
.hooks-label {
  font-size: 12px;
  color: #aaa;
  margin-left: 6px;
}
```

- [ ] **Step 3: Wire the events in `main.ts`**

In `claude-multiplex/src/main.ts`, add the import:
```ts
import type { UnlistenFn as UnlistenFnType } from "@tauri-apps/api/event";
```

Add the helper at module scope (after the existing globals):
```ts
let unlistenState: UnlistenFn | null = null;

const STATE_CLASSES = [
  "status-spawning", "status-idle", "status-processing",
  "status-waiting", "status-attention", "status-closed", "status-error",
];

function applyState(state: string, claudeSessionId: string | null) {
  const dot = document.getElementById("status-dot")!;
  STATE_CLASSES.forEach(c => dot.classList.remove(c));
  dot.classList.add(`status-${state}`);
  const titles: Record<string, string> = {
    spawning: "Starting…", idle: "Idle", processing: "Processing",
    waiting: "Waiting for prompt", attention: "Needs input",
    closed: "Closed", error: "Exited with error",
  };
  const base = titles[state] ?? state;
  dot.title = claudeSessionId ? `${base} · ${claudeSessionId}` : base;
}

async function refreshHooksHealth() {
  const label = document.getElementById("hooks-label")!;
  try {
    const result: string = await invoke("hooks_health");
    label.textContent = `[hooks: ${result}]`;
  } catch {
    label.textContent = `[hooks: ?]`;
  }
}
```

Modify `spawnSession` so that after the listener for `pty:data:` is set up, it also subscribes to `session:state:`:
```ts
unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
  `session:state:${sessionId}`,
  e => applyState(e.payload.state, e.payload.claude_session_id)
);
```

In `killSession`, after the existing unlisten cleanup:
```ts
if (unlistenState) { unlistenState(); unlistenState = null; }
applyState("closed", null);
```

In the existing `DOMContentLoaded` handler (after `mountTerminal`), call:
```ts
applyState("spawning", null);
refreshHooksHealth();
```

- [ ] **Step 4: Type-check**

Run: `cd claude-multiplex && npx tsc --noEmit`
Expected: clean.

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex/index.html claude-multiplex/src/styles.css claude-multiplex/src/main.ts
git commit -m "feat(ui): status dot + hooks-health label in control bar"
```

---

## Task 14: Manual smoke verification

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-01-plan-2-smoke.md`

This task verifies the end-to-end pipeline against real `claude.exe`. The integration test (Task 13) covers automated correctness; this confirms it works on the user's actual machine with their real `settings.json`.

- [ ] **Step 1: Build the helper**

Run: `cd claude-multiplex && cargo build --bin claude-multiplex-hook`
Expected: `target/debug/claude-multiplex-hook.exe` exists.

- [ ] **Step 2: Open the dev app**

Run: `cd claude-multiplex && npm run tauri dev`
Expected: window opens with the control bar showing the status dot (grey) and `[hooks: missing]` label.

- [ ] **Step 3: Install hooks via devtools console**

In the running app, open devtools (Ctrl+Shift+I). In the console:
```js
await window.__TAURI__.core.invoke('install_hooks')
```
Expected: returns `null`. The label updates on next reload to `[hooks: healthy]` (or invoke `hooks_health` manually).

Verify `%USERPROFILE%\.claude\settings.json` now has the five hook entries with command `<helper-path> <Event>`.

- [ ] **Step 4: Spawn a real Claude session**

Set cmd=`claude`, cwd to a real repo, click Spawn. Watch the dot:
- Expected: `spawning` (grey) → `idle` (green) within 1s of Claude printing its prompt.

Type a question. Press Enter. Watch the dot:
- Expected: `idle` → `processing` (blue, pulsing) while Claude responds → `waiting` (bright green) when Claude finishes.

If Claude asks for permission (e.g., a tool the user hasn't approved):
- Expected: dot transitions to `attention` (amber, pulsing). Approving the tool transitions back to `processing`.

End the session (`/exit` or close):
- Expected: dot transitions to `closed`.

- [ ] **Step 5: Uninstall hooks**

In the devtools console:
```js
await window.__TAURI__.core.invoke('uninstall_hooks')
```
Expected: returns `null`. Verify `%USERPROFILE%\.claude\settings.json` no longer contains our five entries (other entries are preserved).

- [ ] **Step 6: Record results**

Create `docs/superpowers/spike-results/2026-05-01-plan-2-smoke.md` and document each step's actual outcome (PASS/FAIL with notes). If any step failed, capture screenshots and describe the discrepancy. Use Plan 1's `2026-04-30-day-1-spike.md` as the structural template.

- [ ] **Step 7: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add docs/superpowers/spike-results/2026-05-01-plan-2-smoke.md
git commit -m "docs: plan 2 manual smoke verification results"
```

---

## Done criteria for Plan 2

- `cargo test --workspace` is green: state machine table tests, patcher fixture tests (six tests), `paths::tests` (two tests), `pty::tests::spawn_cmd_echo_emits_hello`, `hook_pipeline::full_pipeline_transitions_match`.
- `npx tsc --noEmit` is clean.
- The Tauri app launches and shows a status dot + `[hooks: …]` label in the control bar.
- `install_hooks` from devtools writes our five entries to `%USERPROFILE%\.claude\settings.json` and `verify_hooks` returns `healthy` after.
- A real `claude.exe` session, spawned via Spawn, transitions the dot through `spawning → idle → processing → waiting → attention → closed` as the conversation progresses.
- `uninstall_hooks` removes only our entries (other tools' hooks are preserved).
- The spike-results doc is committed with PASS/FAIL outcomes for every Step 4 transition.

If all of the above hold, Plan 2 is complete and Plan 3 (sidebar + multi-pane grid + repo discovery) is unblocked.
