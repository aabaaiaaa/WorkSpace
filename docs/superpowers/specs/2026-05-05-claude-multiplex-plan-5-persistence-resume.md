# Claude Multiplex Plan 5 — Session Persistence + Lazy Resume

**Date:** 2026-05-05
**Status:** Design approved, ready for implementation planning
**Parent design:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`
**Predecessors:** Plan 1 (foundation), Plan 2 (hooks + state machine), Plan 3 (multi-session foundation), Plan 4 (reliability foundation)
**Smoke result:** `docs/superpowers/spike-results/2026-05-02-plan-4-smoke.md` (PASS — 8/8 manual smoke steps + 29 cargo tests + 7 e2e specs)

## 1. Goal

Make sessions survive app close and restart. Currently, closing the app loses everything; reopening starts fresh. After Plan 5, every session that was live when the app last closed reappears in the sidebar as a **Resumable** row. The user clicks the row body to spawn a new `claude --resume <id>` against the persisted session id. Click the row's per-row **✕** button to forget it permanently. No background work happens until the user actually clicks — twenty Resumable rows in the sidebar consume only their JSON files on disk, no PTYs and no memory.

This implements the parent design's "resume picker" UX (Section 12) but lazily: instead of a startup dialog that picks one session to resume, the sidebar IS the picker, and resume happens per-click.

The plan also clears four small Plan 4 smoke follow-ups: two state-machine transition gaps that generate noise warnings during real claude sessions, the cosmetic Closed→Error flip during Kill-button fades, and a stale WebView2 LOCK file that occasionally hangs the e2e suite.

## 2. Scope

### In

- **Per-session JSON persistence** under `%LOCALAPPDATA%/ClaudeMultiplex/sessions/<session_id>.json`. Continuous writes on every `dispatch_event` state change. Atomic-rename to avoid partial-write corruption. Files deleted when session enters Closed or Error state, and when a Resumable row is closed via the ✕ button.
- **`State::Resumable` variant** for sessions hydrated from disk on app start. Distinct dot visual (outlined, not filled) and dimmed row (opacity 0.65) with "click to resume" status text.
- **`HookEvent::ResumeClicked` variant** dispatched by the new `resume_session` Tauri command when the user body-clicks a Resumable row. Transition arm `(Resumable, ResumeClicked) → Spawning`.
- **`SessionRecord` refactor** — split into a top-level "always present" struct and a nested `live: Option<LiveSession>` sub-struct holding PTY + JobHandle + scrollback + ready flag + pid. `live` is `None` for Resumable rows (no resources held), `Some` while running.
- **New Tauri commands:**
  - `resume_session(session_id)` — looks up the persisted record, builds resume args (`<original args...> --resume <claude_session_id>`), calls `pty::spawn`, populates `live`, dispatches `ResumeClicked`, spawns watcher + emitter threads identical to `spawn_pty`'s.
  - `close_session(session_id)` — replaces `pty_kill` for production use. If `live.is_some()`: terminate the job + dispatch `SessionEnd` (existing flow). If `live.is_none()`: delete the JSON file + emit `session:removed`.
- **Per-row ✕ close button** in the sidebar, calls `close_session`. `stopPropagation` so it doesn't trigger body click.
- **Row body click** dispatches based on state: Resumable → `resume_session`; everything else → existing `setActiveSession`.
- **App-startup hydrate** in `lib.rs::setup`: read all JSON files from the sessions dir, insert one `SessionRecord` per file with `live: None, state: Resumable`, emit a `session:added` event for each so the frontend renders rows immediately.
- **Frontend differentiates `session:added` payloads by state.** Live sessions take the existing full-mount path (xterm + listeners + scrollback hydrate + mark_session_ready). Resumable sessions take a lightweight path: register the entry in `sessions` map and call `addSessionRow`, but do not mount xterm or subscribe listeners. Resources are mounted on demand in a new `mountAndResumeSession` helper invoked when the user clicks.
- **Watcher pid-match check** (replaces the planned `user_killed` flag). Watcher thread compares its captured `child_pid` against the current `record.live.as_ref().pid` before dispatching `ChildExitNonZero`. Mismatch (live is `None`, or live exists with a different pid) → no dispatch. Eliminates the cosmetic Closed→Error flip during user-initiated kills and on resume.
- **State-machine transition arms** (Plan 4 smoke follow-ups):
  - `(Processing, PostToolUse) → Processing` — silences per-tool-call warning during normal claude turns.
  - `(Waiting, Notification) → Attention` — handles permission prompts that arrive while the user is mid-think after a Stop.
- **WebView2 LOCK cleanup** in `e2e/wdio.conf.ts` `onPrepare`. Delete the stale `Default/LOCK` file (the one that blocks WebView2 startup) before each suite run. Leave per-database LOCKs alone.

### Out (deferred to Plan 6+)

- **"New claude session" button + cwd prompt + settings-driven args.** The dev-mode top-bar (cmd / args / cwd / Spawn / Kill) stays in Plan 5 as developer-only scaffolding. The proper user-facing spawn flow with a settings system is Plan 6+.
- **Sidecar bundling** for release builds (embedding hook-helper.exe / fake-claude.exe in the Tauri installer). Independent of persistence; Plan 6.
- **Disk-based scrollback persistence.** Redundant with `claude --resume`'s built-in conversation reprint. The in-memory ring (Plan 4) already covers Ctrl+R. If a future use case needs pre-resume scrollback, add it then.
- **Session deletion-by-age, "delete all Resumable", or right-click menu.** v1 ✕ button is per-row only. Bulk operations and context menus deferred.
- **Multi-pane grid + layout modes.** Originally Plan 5 candidate; superseded by persistence as the more impactful next step. Plan 6+ candidate.

## 3. Architecture (high-level)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Frontend (TS)                                                                │
│  ├─ sidebar.ts ───── buildRow gains per-row ✕ + Resumable visual; body-click │
│  │                   handler routes to resume_session OR setActiveSession    │
│  │                   based on state. applyState toggles `.resumable` class. │
│  ├─ sessions.ts ──── addSession differentiates live vs resumable payloads;  │
│  │                   resumable path is lightweight (no xterm). New          │
│  │                   mountAndResumeSession helper for click-to-resume flow. │
│  ├─ styles.css ───── .session-row.resumable opacity + outlined dot;         │
│  │                   .row-close style + hover.                              │
│  └─ main.ts ──────── top-bar Kill rewired to close_session (was pty_kill).  │
│         │ tauri invoke: resume_session, close_session                       │
│         ▼                                                                   │
│ Backend (Rust)                                                              │
│  ├─ persistence.rs ─ NEW. PersistedSession struct (serde). dir(), write(),  │
│  │                   delete(), load_all(). Atomic-rename via shared helper. │
│  ├─ state_store.rs ─ State gains Resumable. HookEvent gains ResumeClicked.  │
│  │                   transition() adds 3 arms (incl. Resumable→Spawning).   │
│  │                   SessionRecord refactor: top-level fields stay,        │
│  │                   pty/job/scrollback/ready/pid moved into LiveSession    │
│  │                   sub-struct accessed via `live: Option<LiveSession>`.   │
│  │                   New persisted fields: cwd, cmd, args, env.             │
│  ├─ commands.rs ──── New: resume_session, close_session. spawn_pty's        │
│  │                   SessionRecord literal updated for live: Some(...).     │
│  │                   pty_kill REMOVED (close_session covers all cases).     │
│  │                   mark_interrupt unchanged.                              │
│  ├─ dispatch.rs ──── dispatch_event writes file on every transition;        │
│  │                   deletes on Closed/Error.                               │
│  ├─ pty.rs ────────── unchanged.                                            │
│  ├─ hook_server.rs ── unchanged.                                            │
│  ├─ lifecycle.rs ──── schedule_removal additionally calls persistence::delete │
│  │                    (defensive — dispatch_event already deleted, but the  │
│  │                    timer's idempotent delete handles a crash window).    │
│  ├─ paths.rs ───────── new: persistence_dir() returns                       │
│  │                     %LOCALAPPDATA%/ClaudeMultiplex/sessions/.            │
│  │                     atomic_write helper moves here from settings_patcher │
│  │                     (and settings_patcher's call site updates).          │
│  └─ lib.rs ────────── setup hook: persistence::load_all(), insert each      │
│                       record into Store, emit session:added per record.    │
└──────────────────────────────────────────────────────────────────────────────┘
```

The new modules (`persistence`) and the `SessionRecord` refactor are the structural changes. Everything else is incremental.

## 4. Data model + persistence

### `SessionRecord` refactor

```rust
pub struct LiveSession {
    pub pty: PtySession,
    pub ready: Arc<AtomicBool>,
    pub job: Arc<JobHandle>,
    pub scrollback: Arc<Mutex<ScrollbackBuffer>>,
    pub pid: u32,
}

pub struct SessionRecord {
    pub state: State,
    pub last_event_at_ms: i64,
    pub claude_session_id: Option<String>,
    pub name: String,
    pub cwd: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub live: Option<LiveSession>,
}
```

`LiveSession` is `None` for Resumable rows; `Some` while running. All existing call sites that touch PTY-related fields migrate to `record.live.as_ref()?.<field>`.

### Persisted JSON shape

`<session_id>.json`:

```json
{
  "session_id": "uuid",
  "claude_session_id": "claude-uuid",
  "name": "my-repo",
  "cwd": "C:\\Users\\jeastaugh\\source\\repos\\example",
  "cmd": "cmd.exe",
  "args": ["/c", "claude", "--model", "opus"],
  "env": [["KEY", "VALUE"]],
  "last_event_at_ms": 1714820000000,
  "state": "idle"
}
```

The `state` field on disk is informational (last-known state at write time). On hydrate, every record loads with `state: Resumable` regardless.

### `persistence.rs` module

```rust
#[derive(Serialize, Deserialize)]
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

pub fn dir() -> Result<PathBuf>;
pub fn write(record: &SessionRecord) -> Result<()>;
pub fn delete(session_id: &str) -> Result<()>;
pub fn load_all() -> Result<Vec<PersistedSession>>;
```

- **`dir()`** — `%LOCALAPPDATA%/ClaudeMultiplex/sessions/`, created if missing via `create_dir_all`.
- **`write(record)`** — serializes the record's persisted fields to JSON, atomic-renames into `<session_id>.json`.
- **`delete(session_id)`** — removes the file. Idempotent (no error if absent).
- **`load_all()`** — reads every `*.json` in the dir; deserializes each. Returns an `Err` only on unrecoverable filesystem errors. Individual malformed files are logged via `tracing::warn!` and skipped.

### When each fires

| Trigger | Effect |
|---|---|
| `commands::spawn_pty` after `state.sessions.insert` | `persistence::write(&record)` |
| `dispatch::dispatch_event` after a non-terminal state update | `persistence::write(&record)` |
| `dispatch::dispatch_event` transitions to Closed or Error | `persistence::delete(session_id)` |
| `commands::close_session` on a Resumable row | `persistence::delete(session_id)` + emit `session:removed` |
| `commands::resume_session` after spawn + dispatch | `persistence::write(&record)` (state is now Spawning, live is Some) |
| `lifecycle::schedule_removal` (defensive) | `persistence::delete(session_id)` (idempotent if dispatch_event already deleted) |
| `lib.rs::setup` at app start | `persistence::load_all()` → for each record, insert into Store + emit `session:added` |

### `atomic_write` helper

Currently in `settings_patcher.rs` (writes to a `.tmp` file then renames). Move to `paths.rs` as `pub fn atomic_write(path: &Path, contents: &[u8]) -> Result<()>` so both `persistence` and `settings_patcher` can use it. Settings patcher's call site updates to use the moved version.

## 5. State machine + lifecycle

### State variants

```rust
pub enum State {
    Spawning, Idle, Processing, Waiting, Attention, Closed, Error,
    Resumable,  // NEW
}
```

### HookEvent variants

```rust
pub enum HookEvent {
    SessionStart, UserPromptSubmit, Notification, PostToolUse,
    Stop, SessionEnd, ChildExitNonZero, UserInterrupt,
    ResumeClicked,  // NEW
}
```

### Transition table (3 new arms in **bold**)

```rust
match (current, event) {
    (_, SessionEnd) => Closed,
    (_, ChildExitNonZero) => Error,
    (Spawning, SessionStart) => Idle,
    (Idle | Waiting | Attention, UserPromptSubmit) => Processing,
    (Processing, Notification) => Attention,
    (Attention, PostToolUse) => Processing,
    (Processing | Attention, Stop) => Waiting,
    (Processing, UserInterrupt) => Attention,
    (Attention, UserInterrupt) => Waiting,

    // NEW — Plan 4 smoke follow-ups:
    (Processing, PostToolUse) => Processing,
    (Waiting, Notification) => Attention,

    // NEW — Resumable lifecycle:
    (Resumable, ResumeClicked) => Spawning,

    _ => { tracing::warn!(?current, ?event, "no transition defined; staying put"); current }
}
```

### Watcher pid-match check

Replaces the previously-planned `user_killed: AtomicBool` flag. Stored once on `LiveSession.pid` at spawn time. The watcher thread captures its own `child_pid` and compares before dispatching:

```rust
let should_dispatch = {
    let sessions = watcher_store.sessions.lock().expect("store mutex");
    sessions.get(&watcher_session_id)
        .and_then(|r| r.live.as_ref())
        .map(|l| l.pid == child_pid)
        .unwrap_or(false)
};
if should_dispatch {
    let _ = job_for_watcher.terminate();
    let _ = dispatch::dispatch_event(
        &watcher_store, &watcher_session_id,
        HookEvent::ChildExitNonZero, None,
        &watcher_emit, &watcher_removed_emit,
    );
}
```

| Scenario | live state | live.pid | should_dispatch | Outcome |
|---|---|---|---|---|
| User clicks ✕ on live row | `None` (set by close_session) | — | `false` | Watcher exits silently |
| Session ended via SessionEnd hook + lifecycle removal | record gone | — | `false` | Watcher exits silently |
| User resumed; new spawn → new pid | `Some` | new_pid ≠ child_pid | `false` | Old watcher exits |
| Genuine external kill of live child | `Some` | live.pid == child_pid | `true` | ChildExitNonZero dispatched → state Error |

### `dispatch_event` with persistence

After the existing in-memory transition + emit, `dispatch_event` adds:

```rust
if matches!(new_state, State::Closed | State::Error) {
    if let Err(e) = persistence::delete(session_id) {
        tracing::warn!(error = ?e, session = session_id, "persistence::delete failed");
    }
} else {
    if let Some(record) = sessions.get(session_id) {
        if let Err(e) = persistence::write(record) {
            tracing::warn!(error = ?e, session = session_id, "persistence::write failed");
        }
    }
}
```

Note the lock is reacquired briefly to read the freshly-updated record. This is a small cost, but cleaner than passing the record around.

### New Tauri commands

#### `resume_session`

```rust
#[tauri::command]
pub fn resume_session(
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    emit: tauri::State<'_, hook_server::EmitFn>,
    app: tauri::AppHandle,
    session_id: String,
) -> Result<(), String> {
    // 1. Snapshot persisted-context fields from the existing record (must have live = None).
    // 2. Build resume args: original args + ["--resume", &claude_session_id]
    //    If claude_session_id is None, use original args verbatim (treat as retry).
    // 3. Create a fresh ScrollbackBuffer.
    // 4. Call pty::spawn(&cmd, &args, &cwd, &env, cols, rows, scrollback) → (PtySession, rx, Arc<JobHandle>).
    // 5. Capture pid via session.pid().
    // 6. Update record: live = Some(LiveSession { pty, ready, job, scrollback, pid }).
    // 7. Spawn watcher thread (identical body to spawn_pty's watcher).
    // 8. Spawn emitter thread (identical body to spawn_pty's emitter).
    // 9. Dispatch ResumeClicked → state Resumable → Spawning.
    // 10. (dispatch_event already wrote the file via the new step in §5.)
}
```

Argument-shape is identical to `spawn_pty`'s but reads cmd/args/cwd/env from the existing record rather than command params.

#### `close_session`

```rust
#[tauri::command]
pub fn close_session(
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    emit: tauri::State<'_, hook_server::EmitFn>,
    session_id: String,
) -> Result<(), String> {
    let was_live = {
        let sessions = state.sessions.lock().map_err(|e| format!("lock: {e}"))?;
        sessions.get(&session_id).map(|r| r.live.is_some())
    };
    match was_live {
        Some(true) => {
            // Live: terminate job + dispatch SessionEnd. Existing pty_kill flow,
            // minus the manual emit (dispatch_event handles it).
            {
                let sessions = state.sessions.lock().map_err(|e| format!("lock: {e}"))?;
                if let Some(live) = sessions.get(&session_id).and_then(|r| r.live.as_ref()) {
                    live.job.terminate().map_err(|e| format!("terminate: {e}"))?;
                }
            }
            let _ = dispatch::dispatch_event(
                state.inner(), &session_id, HookEvent::SessionEnd, None,
                emit.inner(), removed_emit.inner(),
            );
            Ok(())
        }
        Some(false) => {
            // Resumable: delete file + remove from store + emit session:removed.
            persistence::delete(&session_id).map_err(|e| format!("delete: {e}"))?;
            {
                let mut sessions = state.sessions.lock().map_err(|e| format!("lock: {e}"))?;
                sessions.remove(&session_id);
            }
            removed_emit(&session_id);
            Ok(())
        }
        None => Err(format!("unknown session_id: {session_id}")),
    }
}
```

`commands::pty_kill` is deleted; the `tauri::generate_handler!` registration list updates to register `resume_session` and `close_session` and remove `pty_kill`. Frontend's top-bar Kill button rewires to `close_session`.

### App-startup hydrate

In `lib.rs::setup` after `tracing_init::init()` but before `hook_server::start`:

```rust
match persistence::load_all() {
    Ok(records) => {
        let store = app.state::<Arc<Store>>();
        let mut sessions = store.sessions.lock().expect("store mutex");
        for p in records {
            let record = SessionRecord {
                state: State::Resumable,
                last_event_at_ms: p.last_event_at_ms,
                claude_session_id: p.claude_session_id.clone(),
                name: p.name.clone(),
                cwd: p.cwd,
                cmd: p.cmd,
                args: p.args,
                env: p.env,
                live: None,
            };
            let info = SessionInfo {
                session_id: p.session_id.clone(),
                name: p.name,
                state: State::Resumable,
                claude_session_id: p.claude_session_id,
                last_event_at_ms: p.last_event_at_ms,
            };
            sessions.insert(p.session_id, record);
            if let Err(e) = app.emit("session:added", &info) {
                tracing::warn!(error = ?e, "session:added emit (hydrate) failed");
            }
        }
        tracing::info!(count = sessions.len(), "hydrated persisted sessions");
    }
    Err(e) => tracing::warn!(error = ?e, "persistence::load_all failed"),
}
```

Hydrate happens BEFORE `hook_server::start` so resumable sessions exist in the store before any potential hook can target them. Order: tracing_init → app.manage → persistence hydrate → hook_server::start.

## 6. Frontend changes

### `sidebar.ts::buildRow`

Body click branches on state:

```ts
row.addEventListener("click", () => {
  if (session.lastState === "resumable") {
    invoke("resume_session", { sessionId: session.sessionId })
      .catch(e => console.warn("resume_session failed:", e));
  } else {
    setActiveSession(session.sessionId);
  }
});
```

Append a close button after the time element:

```ts
const close = document.createElement("span");
close.className = "row-close";
close.textContent = "×";
close.addEventListener("click", e => {
  e.stopPropagation();
  invoke("close_session", { sessionId: session.sessionId })
    .catch(err => console.warn("close_session failed:", err));
});
line1.appendChild(close);
```

`applyState` toggles the `.resumable` class:

```ts
if (session.lastState === "resumable") row.classList.add("resumable");
else row.classList.remove("resumable");
```

### `styles.css` additions

```css
.session-row.resumable { opacity: 0.65; }
.session-row.resumable .row-status-text { font-style: italic; color: #888; }

.row-dot.state-resumable {
  background: transparent;
  border: 1.5px solid #888;
  box-sizing: border-box;
}

.row-close {
  width: 16px; height: 16px;
  display: inline-flex; align-items: center; justify-content: center;
  color: #777; cursor: pointer; font-size: 12px; line-height: 1;
  border-radius: 3px; flex: 0 0 auto; margin-left: 4px;
  user-select: none;
}
.row-close:hover { background: #3a2222; color: #d77; }
```

`STATE_TITLES` in `sidebar.ts` gains a `resumable: "click to resume"` entry.

### `sessions.ts::addSession` differentiation

```ts
export async function addSession(payload: SessionAddedPayload, panesContainer: HTMLElement) {
  if (sessions.has(payload.session_id)) return;

  if (payload.state === "resumable") {
    // Lightweight path: no xterm, no listeners.
    const entry: SessionEntry = {
      sessionId: payload.session_id,
      name: payload.name,
      paneEl: null as any,
      termHandle: null as any,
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

  // Live: existing full mount path. Extracted into mountLiveSession() below.
  await mountLiveSession(payload, panesContainer);
}
```

`mountLiveSession(payload, panesContainer)` is a new helper holding the body of today's `addSession` (mount xterm, attach key handlers, hydrate scrollback, subscribe pty:data/pty:exit/session:state, register onResize → pty_resize, set entry, mark_session_ready, setActiveSession). It's also called by `mountAndResumeSession`.

### `mountAndResumeSession` (resume flow)

```ts
async function mountAndResumeSession(entry: SessionEntry, panesContainer: HTMLElement) {
  // Mount pane + xterm + listeners (reuses mountLiveSession's body).
  // Then invoke resume_session — backend spawns PTY, dispatches ResumeClicked.
  // Then mark_session_ready.
}
```

Wired into the body-click handler in `sidebar.ts::buildRow` for Resumable rows: instead of calling `invoke('resume_session', ...)` directly from the click handler, the click handler calls a frontend function that runs `mountAndResumeSession(entry, panesContainer)`. This way the xterm is created and listeners attached BEFORE the backend starts pumping bytes, mirroring the spawn-time race fix from Plan 3.

Refactor implication: `sidebar.ts` needs access to the panes container or a setter. Cleanest: `sidebar.ts` exports a `setPanesContainer(el)` and `main.ts::DOMContentLoaded` calls it after locating `#panes`.

### `main.ts` changes

- Top-bar Kill button rewires: `await invoke("close_session", { sessionId: getActiveSessionId() })`. Replaces the existing `pty_kill` call.
- Spawn button stays wired to `spawn_pty` (dev-mode entry).
- After `hydrateFromBackend(panes)` runs, `setActiveSession(null)` is called (no auto-active session, even if Resumable rows exist) to match the spec's "no default active session" requirement.

## 7. Open questions (resolved)

- **What if `claude --resume <id>` rejects the session?** Spawned process exits non-zero → watcher fires → ChildExitNonZero dispatched → state Error → fade → file deleted. Clean failure. Documented in §10 risks.
- **What happens if `claude_session_id` is None when user clicks resume?** Treat as retry: spawn with the original args verbatim, no `--resume`. Claude assigns a new claude_session_id via SessionStart, the persistence layer captures it on next dispatch.
- **Sort order for Resumable rows?** Mixed by `last_event_at_ms` desc. Resumable rows have stale timestamps (from when the prior session was last active) so they naturally fall below currently-active live sessions in steady state.
- **Persistence atomicity on app crash mid-write?** Atomic-rename: the temp file lives on the same volume as the target, write to temp + `fs::rename` is atomic on Windows. The target is either the old contents or the new contents, never partial.

## 8. Risks

1. **`claude --resume <id>` rejection (claude version mismatch, evicted from claude's local store).** Failure mode is clean — spawn fails → ChildExitNonZero → row goes to Error state → fade → file deleted. Worst case: user loses the row from the sidebar with no explanation. Mitigation: tracing log captures the spawn error; users can check the log to understand why a resume failed.
2. **SessionRecord refactor cascade.** All call sites accessing `record.pty`, `record.job`, `record.scrollback`, `record.ready` change to `record.live.as_ref()?.<field>`. Every test placeholder (5 sites from Plan 4) updates. Mechanical but tedious; bundle into one focused refactor task.
3. **Persistence file count growth.** No auto-pruning. Every long-running user accumulates Resumable rows until they ✕ them. At ~500 bytes per file, 1000 sessions = 500 KB. Fine on disk; the worry is the visual list. Document "delete all resumable" or auto-prune-by-age as a Plan 6+ improvement.
4. **Hydrate ordering.** Persistence load happens BEFORE hook_server starts. If load_all is slow (say 10000 files), there's a window where the frontend can render rows before the hook server is bound — but Resumable rows aren't doing anything with the hook server, so this is fine. A single live spawn cannot happen during hydrate (no spawn UI is wired during init).
5. **Watcher race on resume.** When user clicks resume, a new spawn creates a new pid. The OLD watcher (if it somehow survived from a prior run — it can't, since the prior live session ended cleanly to enter Resumable) doesn't matter. We never carry watchers across persistence. New watcher matches new pid; pid-match check ensures correctness.
6. **`settings_patcher::install` use of `atomic_write`.** Moving the helper to `paths.rs` is a small cross-module refactor. The settings_patcher tests (6 of them, Plan 2 carryover) must keep passing.

## 9. Testing strategy

### Unit (`#[cfg(test)] mod tests`)

- `persistence`: write+read round-trip; delete-then-load returns no record; load_all with a malformed JSON in the dir warns and returns the valid records.
- `state_store::transition` table grows by 3 cases in `defined_transitions_match_table`. The `all_undefined_non_terminal_pairs_are_noops` exclusion list updates accordingly.
- `dispatch::dispatch_event` schedules removal + persistence::delete on Closed/Error (mocked persistence module to verify delete called once).

### Integration (`src-tauri/tests/`)

- `persistence_pipeline.rs` — full cycle through a real PTY: spawn → assert file exists → fire UserPromptSubmit hook → assert file's `state` field updated → fire SessionEnd hook → assert file deleted.
- `resume_pipeline.rs` — manually write a JSON to disk → call `persistence::load_all` → assert one PersistedSession returned → manually call resume_session via a test app handle → assert spawn args contain `--resume <id>`.

### E2E (`claude-multiplex/e2e/specs/`)

- `resume-flow.e2e.ts` — Spawn a session via `fake-claude.exe` (which fires SessionStart hook with a known claude_session_id). Assert file exists at the expected path. `browser.refresh()` (simulates app close + reopen — the Rust backend persists, the frontend resets but reads the file via the existing `list_sessions` path... wait, no — `list_sessions` reads from the in-memory Store, not from disk. For app close + reopen we'd need to actually quit and relaunch the app; tauri-driver can't restart an app mid-test without conjoined complexity. Compromise: Test instead by directly calling `persistence::load_all` from a debug helper, OR test partial flow: spawn → file exists → close_session on live → file deleted, plus separate resume-from-disk test.)

  Realistic approach: split into two specs:
  - `persistence-write.e2e.ts` — spawn with fake-claude → assert file at `%LOCALAPPDATA%\ClaudeMultiplex\sessions\<session_id>.json` exists with the right fields.
  - `persistence-delete-on-close.e2e.ts` — spawn → ✕ → file gone.
  - Resume from disk is integration-test-only (Rust side), not E2E (would need a process restart harness).

- `close-session.e2e.ts` — Spawn 2 sessions, click ✕ on the inactive one, assert that one's row is removed and the other stays. Validates the per-row ✕ button mechanics.

- `transition-arms.e2e.ts` — POST `Notification` hook to a session in Waiting state; assert the dot transitions to `state-attention`. POST `PostToolUse` hook to a session in Processing; assert the dot stays `state-processing` and no warning is logged.

### Manual smoke

`docs/superpowers/spike-results/<date>-plan-5-smoke.md` mirrors Plan 4's structure. Steps:
1. Spawn 2 sessions, close the app gracefully via window-close. Reopen. Confirm both rows reappear as Resumable (dimmed + outlined dot + "click to resume").
2. Click one. Confirm it transitions Resumable → Spawning → Idle. xterm pane appears with claude's resumed conversation.
3. Click the other's ✕. Confirm row disappears immediately.
4. Drive a session through Processing → PostToolUse (multiple) → Stop → Waiting. Confirm no `WARN: no transition defined` lines for the PostToolUse events.
5. While in Waiting, fire a Notification (drive via real claude permission prompt, or POST manually). Confirm dot goes to Attention.
6. Kill the app via Task Manager (force-kill, no graceful close). Reopen. Confirm rows hydrate as Resumable (because files were never deleted).
7. Spawn a session, click ✕ before SessionStart hook fires. Confirm Closed → fade → row removed → file deleted (no orphan files).

## 10. Concrete deliverables

### New files

- `claude-multiplex/src-tauri/src/persistence.rs`
- `claude-multiplex/src-tauri/tests/persistence_pipeline.rs`
- `claude-multiplex/src-tauri/tests/resume_pipeline.rs`
- `claude-multiplex/e2e/specs/persistence-write.e2e.ts`
- `claude-multiplex/e2e/specs/persistence-delete-on-close.e2e.ts`
- `claude-multiplex/e2e/specs/close-session.e2e.ts`
- `claude-multiplex/e2e/specs/transition-arms.e2e.ts`
- `docs/superpowers/spike-results/<date>-plan-5-smoke.md` (created post-implementation)

### Modified files

- `claude-multiplex/src-tauri/src/state_store.rs` — `LiveSession` struct, `SessionRecord` refactor (top-level fields + `live: Option<LiveSession>`), `State::Resumable`, `HookEvent::ResumeClicked`, 3 new transition arms.
- `claude-multiplex/src-tauri/src/commands.rs` — `spawn_pty` builds `LiveSession`; new `resume_session`, `close_session`; `pty_kill` removed; transition arm consequences propagate (no behavior changes here).
- `claude-multiplex/src-tauri/src/dispatch.rs` — call `persistence::write` / `delete` after each transition.
- `claude-multiplex/src-tauri/src/lib.rs` — `setup` hook hydrates on startup; `tauri::generate_handler![…]` updated (add `resume_session`, `close_session`; remove `pty_kill`).
- `claude-multiplex/src-tauri/src/lifecycle.rs` — `schedule_removal` calls `persistence::delete` defensively; test placeholder updates for `LiveSession`.
- `claude-multiplex/src-tauri/src/paths.rs` — `pub fn persistence_dir()`, `pub fn atomic_write(...)` (moved from settings_patcher).
- `claude-multiplex/src-tauri/src/settings_patcher.rs` — call site updates to use `paths::atomic_write`.
- `claude-multiplex/src-tauri/src/pty.rs` — unchanged (still returns `Arc<JobHandle>`).
- `claude-multiplex/src-tauri/tests/{hook_pipeline,lifecycle_pipeline,multi_session_pipeline,scrollback_hydrate}.rs` — placeholders update for `LiveSession`.
- `claude-multiplex/src-tauri/src/hook_server.rs` — unchanged.
- `claude-multiplex/src/sidebar.ts` — `buildRow` adds close button + resumable visual + body-click branching; `STATE_TITLES.resumable` entry; `applyState` toggles `.resumable`.
- `claude-multiplex/src/sessions.ts` — `addSession` differentiates by state; `mountLiveSession` extracted; new `mountAndResumeSession`; `setPanesContainer` exported (or equivalent wiring).
- `claude-multiplex/src/styles.css` — `.session-row.resumable`, `.row-dot.state-resumable`, `.row-close` styles.
- `claude-multiplex/src/main.ts` — top-bar Kill rewires to `close_session`; `setActiveSession(null)` after hydrate.
- `claude-multiplex/e2e/wdio.conf.ts` — `onPrepare` adds the WebView2 `Default/LOCK` cleanup.

## 11. Success criteria

- `cd claude-multiplex && cargo test --workspace` passes (no `--test-threads=1` needed).
- `cd claude-multiplex && npx tsc --noEmit` clean.
- `cd claude-multiplex/e2e && npm run e2e` — all specs pass (Plan 4's 7 + Plan 5's new 4 = 11 specs).
- Manual smoke from `docs/superpowers/spike-results/<date>-plan-5-smoke.md` passes — explicitly the "close app, reopen, click resume" flow.
- Zero `WARN: no transition defined` log lines during a normal claude session that includes tool calls.
- Closing the app with N live sessions, then reopening, results in N Resumable rows in the sidebar.
- Clicking a Resumable row transitions Resumable → Spawning → Idle. The xterm pane shows claude's resumed conversation.
- Per-row ✕ on a Resumable row removes the row and its persistence file in the same gesture.
- The dev-mode top-bar (cmd / args / cwd / Spawn / Kill) still works for developer testing.
