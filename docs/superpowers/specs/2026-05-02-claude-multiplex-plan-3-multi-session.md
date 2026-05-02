# Claude Multiplex Plan 3 — Multi-Session Foundation

**Date:** 2026-05-02
**Status:** Design approved, ready for implementation planning
**Parent design:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`
**Predecessors:** Plan 1 (foundation spike), Plan 2 (hooks pipeline + state machine)
**Smoke result:** `docs/superpowers/spike-results/2026-05-01-plan-2-smoke.md` (PASS with one Claude Code behavior gap accepted)

## 1. Goal

Enable multiple concurrent Claude sessions in one app window. A sidebar lists active sessions with per-session status; clicking a row makes that session's xterm the visible pane. This is the foundation every later plan builds on — multi-pane grid, repo discovery, persistence, settings UI, resume picker.

The hard work is **session-lifecycle management at scale** (N concurrent PTYs, N hook helpers POSTing to the server, N state events flying around, sidebar consistency, per-session listener teardown). That work is identical whether we render 1, 2, or 9 panes simultaneously, so Plan 3 ships the foundation and Plan 4+ can add the grid if real usage demands it.

## 2. Scope

### In

- Sidebar (sessions section only) using the medium layout: status dot · repo name · time-since-activity (right-aligned) · secondary status text on the second line. Sort by `last_event_at` descending (most recent first). Active row gets a darker background.
- Multi-session frontend state: `Map<sessionId, SessionEntry>` where each entry owns its own xterm instance, mounted into a hidden `<div class="pane" data-session-id=...>`. Only one pane is `display: block` at a time; others are `display: none`.
- Click sidebar row → that session becomes the active pane. Pane visibility swaps; xterm gets re-fitted to the (potentially different) pane size and refocused; sidebar highlight follows.
- Spawn always creates a new session (drop the current "kill-then-spawn" behavior in `spawnSession`). Kill kills the **currently active** session, not all sessions.
- **PTY-exit-code detection** (Plan 2 follow-up). The `spawn_pty` emitter thread, after the read channel closes, calls `child.wait()` to capture the exit status, then dispatches `SessionEnd` (exit 0) or `ChildExitNonZero` (exit ≠ 0) through `state_store::transition`. Plan 2's `(any, ChildExitNonZero) → Error` arm finally has a real driver.
- Three-second closed-session lifecycle. After a transition into `Closed` or `Error`, the backend schedules a `tokio::spawn` task that sleeps 3s then removes the record from the store and emits `session:removed:<id>`. The frontend listens for `session:state` with `state=closed/error` and starts a CSS fade on the row; on `session:removed:<id>` it tears down the xterm, removes the row, and switches to the most-recently-active surviving session (or shows an empty pane area).
- New backend events (both single-channel with payload-keyed routing — the frontend doesn't know the session_id when the listener is registered, so per-id channels don't fit):
  - `session:added` emitted from `spawn_pty` after the SessionRecord is inserted. Payload `{ session_id, name, state: "spawning", last_event_at_ms }`.
  - `session:removed` emitted from the 3-second removal task. Payload `{ session_id }`.
- New Tauri command: `list_sessions() -> Vec<SessionInfo>` returning `[{ session_id, name, state, claude_session_id, last_event_at_ms }, ...]` for app-startup hydration after a WebView reload (Rust process keeps running across reloads).
- Drop the top-bar status dot. Per-session indication moves to the sidebar; the bar dot becomes redundant. The `[hooks: …]` label stays — it's app-global, not per-session.

### Out (deferred to Plan 4+)

Repo discovery and the dev-roots scan; manual-add repo list; the sidebar's Repos section. Settings UI, hook install/uninstall consent dialog (devtools helpers continue to work). OS toast notifications. Resume picker on app start; SQLite persistence; reattach across app restarts. Multi-pane grid (Auto layout, 1×1/1×2/2×2/2×3/3×3 fixed layouts, Ctrl+click toggle, empty-slot picker). Tray icon, minimize-to-tray, close-to-tray. Per-session memory display (`GetProcessMemoryInfo`); total memory in top bar. Last-prompt preview in sidebar rows; branch / dirty status; "webapp #2" duplicate-name disambiguation. Most Plan 2 follow-ups: tracing subscriber, dispatch-logic dedup between `hook_server::handle_hook` and `commands::mark_interrupt`, color contrast tweaks (idle vs waiting), `hooks_health` / `verify_hooks` consolidation, raw-pointer reborrow refactor in `settings_patcher::install`, USERPROFILE env-var test isolation.

## 3. Architecture (high-level)

`state_store::Store` already keys on `our_session_id` and supports an arbitrary number of `SessionRecord`s; `hook_server::handle_hook` already dispatches per session. Nothing about the hook pipeline assumes a single session — Plan 2's design was multi-session-aware from the start. Plan 3 adds:

- **PTY-exit-code awareness** in the spawn_pty emitter thread (Rust-side).
- **A small lifecycle helper** (`schedule_removal`) that any `Closed`/`Error` transition can call.
- **Two new event channels** (`session:added:<id>`, `session:removed:<id>`) plus one new command (`list_sessions`).
- **A frontend refactor** that pluralizes the per-session state currently held in module-scoped globals.

The backend changes are small and additive; the frontend is where most of Plan 3's work lives.

## 4. Module responsibilities

### Backend (`src-tauri/src/`)

- `state_store.rs` — unchanged. Single source of truth for session state.
- `hook_server.rs` — unchanged. Receives hook payloads, dispatches transitions, emits `session:state:<id>`.
- `settings_patcher.rs` — unchanged.
- `paths.rs` — unchanged.
- `pty.rs` — adds `PtySession::wait_exit_code() -> Option<i32>` that locks the inner `Child` and calls `wait()`. Returns `None` on lock or wait error (treat as unknown). The `child` field stays as `Arc<Mutex<Box<dyn Child + Send + Sync>>>` so callers can wait without taking ownership.
- `commands.rs` —
  - `spawn_pty`: emits `session:added` after insert (single channel, payload-keyed); the emitter thread is rewritten to take `Arc<Store>` and `AppHandle` clones plus the captured `session_id`, and after the rx channel closes, calls `wait_exit_code()`, dispatches `SessionEnd` (0) or `ChildExitNonZero` (non-zero) through `state_store::transition`, emits the state change via the existing `session:state:<id>` channel, and calls `schedule_removal`.
  - `pty_kill`: existing SessionEnd dispatch keeps working; add a `schedule_removal` call so the 3-second removal timer fires consistently. **Behavior change:** `pty_kill` no longer removes the record synchronously — it kills the child and lets the timer remove the record. Between Kill click and 3s later, `state.sessions.get(&id)` still returns the record (in `Closed` state).
  - `mark_interrupt`: unchanged.
  - New: `list_sessions(state) -> Vec<SessionInfo>`. Reads the store, returns a serializable list. `SessionInfo` is `{ session_id, name, state, claude_session_id, last_event_at_ms }`. Used at app startup.
- `hook_server.rs` —
  - `handle_hook` modified: after dispatching a transition, if the new state is `Closed` or `Error`, call `schedule_removal`. This is how the natural `/exit` (SessionEnd hook) and the missing-hook crash paths (`(any, ChildExitNonZero) → Error`) reach the timer.
- New: `lifecycle.rs` —
  - `pub type RemovedEmit = Arc<dyn Fn(&str) + Send + Sync>;` — callback indirection so unit tests can use a recording closure rather than constructing an `AppHandle`.
  - `schedule_removal(store: Arc<Store>, emit: RemovedEmit, session_id: String)`: spawns a `tokio::spawn` task that sleeps 3 seconds, then removes the record (idempotent — concurrent removal is a no-op), then calls `emit(&session_id)`. Production wiring (in `lib.rs` setup, alongside the existing `EmitFn`) builds a closure that calls `app.emit("session:removed", json!({ "session_id": session_id }))`.

### Frontend (`src/`)

`main.ts` is currently 230 lines and built around a single-session model (module-scope `sessionId`, `unlistenData`, `unlistenExit`, `unlistenState`, `termHandle`, `lastState`). All of those become per-session.

- `main.ts` (~80 lines) — DOMContentLoaded wiring; bar event handlers (Spawn, Kill, hooks-label click, hooks `installHooks`/`uninstallHooks` devtools helpers, `window.focus` refresh of hooks-health); two **global** event listeners attached once at app load via `listen()` on the single-channel topics `session:added` and `session:removed`. Each handler reads `session_id` from the event payload and dispatches to `sessions.addSession` / `sessions.removeSession`.
- `sessions.ts` (~120 lines) — owns `Map<string, SessionEntry>` plus the `activeSessionId: string | null` global. Public API:
  - `addSession(info: SessionAddedPayload, container: HTMLElement)` — creates a hidden pane div, mounts xterm, subscribes per-session listeners (`session:state:<id>`, `pty:data:<id>`, `pty:exit:<id>`), stores the entry. Triggers a sidebar repaint.
  - `removeSession(sessionId: string)` — unsubscribes listeners, destroys xterm, removes the pane div from DOM, removes the entry from the map. If the removed session was active, picks a new active by `last_event_at` desc among survivors. Triggers a sidebar repaint.
  - `setActiveSession(sessionId: string | null)` — swaps pane visibility (`display:block` on new active, `display:none` on previous), refits xterm, focuses, updates active-row CSS class.
  - `getAllSessions(): SessionEntry[]` — sorted by last_event_at desc; consumed by sidebar.
  - `findSession(sessionId): SessionEntry | undefined`.
  - `getActiveSessionId(): string | null`.
- `sidebar.ts` (~80 lines) — pure DOM rendering. `renderSidebar()` reads `sessions.getAllSessions()`, builds the row list, attaches click handlers. Called on add/remove/state change/active change. Adds the `fading` CSS class to a row when its state is `closed` or `error` (the CSS handles the 3s opacity transition).
- `terminal.ts` — unchanged (single-xterm setup helper).
- `styles.css` — adds sidebar layout, row states (default / hover / active / fading), and the pane area layout. The bar gets a small reorganization to drop the status dot.

`SessionEntry` shape:

```ts
interface SessionEntry {
  sessionId: string;
  name: string;
  paneEl: HTMLDivElement;
  termHandle: TerminalHandle;
  lastState: string;            // 'spawning' | 'idle' | 'processing' | 'waiting' | 'attention' | 'closed' | 'error'
  claudeSessionId: string | null;
  addedAtMs: number;
  lastEventAtMs: number;
  unlistens: { data: UnlistenFn; exit: UnlistenFn; state: UnlistenFn };
}
```

The DOM shape becomes:

```html
<div id="bar">…cmd / args / cwd / [hooks: …] / Spawn / Kill…</div>
<div id="layout">
  <div id="sidebar">
    <div class="sidebar-header">SESSIONS</div>
    <div class="session-row active" data-session-id="…">…</div>
    <div class="session-row" data-session-id="…">…</div>
  </div>
  <div id="panes">
    <div class="pane" data-session-id="…" style="display:block">…xterm A…</div>
    <div class="pane" data-session-id="…" style="display:none">…xterm B…</div>
  </div>
</div>
```

## 5. Data flow

### Spawn

1. User clicks Spawn (cmd / args / cwd populated as before).
2. Frontend invokes `spawn_pty`. Backend generates UUID, spawns PTY with `CLAUDE_MULTIPLEX_SESSION_ID=<uuid>`, inserts `SessionRecord(state=Spawning)`, emits `session:added` (single channel) with payload `{ session_id, name: cwd_basename(cwd), state: "spawning", last_event_at_ms }`. Returns `session_id`.
3. The frontend's global `session:added` listener handles this. It calls `sessions.addSession(payload, panesContainer)` which creates a hidden pane div, mounts a new xterm, subscribes per-session listeners (`session:state:<id>`, `pty:data:<id>`, `pty:exit:<id>`). Then `sessions.setActiveSession(sessionId)` swaps pane visibility. Finally `sidebar.renderSidebar()`.
4. SessionStart hook fires from claude → state=Idle → `session:state:<id>` event → that session's listener updates the entry's `lastState` and `lastEventAtMs` → `sidebar.renderSidebar()` repaints with the new dot color.

### Switch

1. User clicks a sidebar row.
2. `sidebar.ts` click handler reads `data-session-id` and calls `sessions.setActiveSession(sessionId)`.
3. `setActiveSession` toggles pane visibility, refits xterm, focuses. Updates the `active` CSS class on the new and previous rows.

### Close (Kill button)

1. User clicks Kill.
2. Frontend invokes `pty_kill(active_session_id)`.
3. Backend `pty_kill` dispatches SessionEnd through state machine (existing), emits `session:state:<id>` with `state=closed`, kills child, calls `schedule_removal`.
4. Frontend listener for the closed session's `session:state` sets `lastState = "closed"` → `sidebar.renderSidebar()` → row gets the `fading` class (3s CSS opacity transition).
5. After the backend's 3s timer, `session:removed` fires (single channel). The frontend's global `session:removed` listener reads `session_id` from the payload and calls `sessions.removeSession(sessionId)`. xterm torn down, pane div removed, sidebar repainted, active session switched if needed.

### Close (natural exit / `/exit`)

Same as Kill but the trigger is the SessionEnd hook firing from claude itself. `hook_server::handle_hook` dispatches the transition (existing); Plan 3 adds a `schedule_removal` call inside `handle_hook` whenever the new state is `Closed` or `Error`, so any transition into a terminal state (regardless of source — natural exit, kill, crash) triggers the timer exactly once. The timer's idempotent removal ensures double-fire (e.g., `pty_kill` and a late SessionEnd hook) is safe.

### Close (crash / non-zero exit)

1. claude exits non-zero (or is killed externally). PTY EOF → spawn_pty emitter thread's read loop ends.
2. Emitter thread calls `child.wait()` → exit code is non-zero.
3. Dispatches `ChildExitNonZero` → `(any, ChildExitNonZero) → Error` → state=Error → emits `session:state` with `state=error`.
4. Calls `schedule_removal`.
5. Frontend: row briefly shows red dot (`error` color), then fades over 3s, then removed.

### App startup with existing sessions (post-reload)

1. App loads. Frontend's DOMContentLoaded calls `list_sessions()`.
2. Backend returns the current SessionInfo list. Tauri's Rust process kept the store alive across the reload.
3. Frontend iterates: for each SessionInfo, create a SessionEntry (mount fresh xterm — note: prior scrollback is lost since xterm buffers were in JS heap), subscribe per-session listeners, add to sidebar.
4. The most-recently-active session (highest `last_event_at_ms`) becomes active. Pane visible.
5. Lost xterm scrollback is a known limitation (per parent design Section 12, scrollback is in-memory only). Plan 4+ may add scrollback persistence.

## 6. Sidebar UX (medium layout per mockup B)

Each row:

- **Line 1:** 8px status dot · repo name (1fr) · time-since-activity (right-aligned, `12s`, `2m`, `5h`, `3d`).
- **Line 2:** secondary status text (left-aligned, indented past the dot): "starting", "idle", "processing", "waiting", "needs input", "closed", "exited with error".

Status dot colors match Plan 2's bar dot palette (`#888` spawning/closed, `#3a3` idle, `#36c` processing pulsing, `#3f3` waiting, `#fa3` attention pulsing, `#c33` error). Active row has darker background (`#2a3540`); hover row has a subtle highlight (`#252525`); fading row animates `opacity: 1 → 0` over 3s.

Sort: `last_event_at_ms` desc. Newly-spawned sessions appear at the top; sessions transitioning state move to the top (the spec calls this "ordered by last-activity, most recent first").

Sidebar width: 240px fixed for Plan 3 (per parent design Section 6). Pane area takes remaining width. Resize handle deferred to Plan 4 along with the multi-pane grid.

The control bar above (cmd / args / cwd / `[hooks: …]` / Spawn / Kill) stays unchanged in shape; the per-session status dot is removed.

## 7. Testing

### Backend unit (Rust)

Existing 11 tests stay green. Added:

- **`pty::tests::child_exit_code_captured`** — spawns a `cmd /c exit 7` child, drains output, asserts `wait_exit_code()` returns `Some(7)`.
- **`lifecycle::tests::removal_timer_fires`** — uses a real Store; inserts a placeholder record (real PTY via `cmd /c timeout 30` per Plan 2's pattern); calls `schedule_removal` directly with a recording `RemovedEmit` callback that pushes session_ids into a `Vec`; asserts after ~4s that the record is gone from the store and that the recorded vec contains the expected session_id. The injectable callback is why `schedule_removal` takes `RemovedEmit` rather than an `AppHandle` directly.

### Backend integration (Rust)

Existing `tests/hook_pipeline.rs` (one-session test) stays green. Add:

- **`tests/multi_session_pipeline.rs`** — spawns the hook_server once, spawns two `fake-claude` instances with different `CLAUDE_MULTIPLEX_SESSION_ID`s, drives different scripts to each, asserts each session's record transitions independently and that the recording `EmitFn` sees both `session:state:<a>` and `session:state:<b>` events without crosstalk.
- **`tests/lifecycle_pipeline.rs`** — spawns one fake-claude, sends `emit-hook SessionEnd`, asserts `session:state` with state=closed arrives, then waits 4s and asserts a `session:removed` event with matching `session_id` is received via the recording callback.

These bring the workspace test count to 14 (was 12 after Plan 2).

### End-to-end (Tauri + WebdriverIO)

New E2E suite at `claude-multiplex/e2e/` as a separate npm workspace. Runs against `tauri-driver` driving the dev build of the app via the real WebView2.

**Tooling:**
- `tauri-driver` installed via `cargo install tauri-driver` (or `cargo binstall tauri-driver`).
- Microsoft Edge WebDriver binary matching the WebView2 version (`Microsoft.WebView2.FixedVersionRuntime` is the cleanest source on Windows; otherwise `EdgeWebDriver` matching the user's Edge channel).
- WebdriverIO 9 with `@wdio/cli`, `@wdio/local-runner`, `@wdio/mocha-framework` (or jasmine), `chai` for assertions.
- A small `e2e/wdio.conf.ts` that launches the app via `tauri build --debug` once before the suite and tears down after.

**Why WebdriverIO over Playwright:** Tauri's WebView2 driver speaks WebDriver protocol only; Playwright's modern features assume Chromium DevTools Protocol (CDP). WebdriverIO is purpose-built for WebDriver and has stable Tauri patterns documented.

**Initial Plan 3 coverage:**

- `e2e/specs/spawn-multi.e2e.ts` — spawns two sessions with different cwds; asserts two rows in the sidebar with correct names; asserts only one pane is `display:block`; clicks the inactive row and asserts pane visibility swaps and the active CSS class moves.
- `e2e/specs/lifecycle.e2e.ts` — spawns a session with `cmd /c exit 0`; asserts the row appears, transitions through Spawning → Closed (the dispatched SessionEnd from natural exit), fades over ~3s, then disappears from the sidebar.
- `e2e/specs/list-sessions-rehydrate.e2e.ts` — spawns two sessions, reloads the WebView, asserts both rows are still present and an xterm is visible (uses `list_sessions` to repopulate).

The E2E suite is **not** wired into CI yet. Windows-only WebView2 + tauri-driver pairing is too fragile to gate merges. Run locally as `npm run e2e` before committing the spike-results doc.

### Manual smoke

Reduced from Plan 2's checklist. Visual checks only:

- Spawn 2-3 sessions; sidebar layout looks right (medium density, dot+name+time+status).
- Switch between rows feels responsive; pane swap is instant.
- Color transitions visible: idle dim green, processing blue pulsing, waiting bright green, attention amber pulsing, error red.
- Closed-session fade animation is visible and the row removal happens at ~3s.
- App reload during a live session: sessions persist; xterm scrollback is fresh (known limitation).

## 8. Done criteria

- `cargo test --workspace -- --test-threads=1` green: 14 tests (12 from Plan 2 + 2 new lifecycle/exit-code tests; the multi-session integration tests run via `cargo test --test multi_session_pipeline` and `--test lifecycle_pipeline`).
- `npx tsc --noEmit` clean across the existing `src/` workspace and the new `e2e/` workspace.
- `cd claude-multiplex/e2e && npm run e2e` passes the three Plan 3 scenarios against the dev build.
- App launches with an empty sidebar; spawning sessions populates rows; switching, killing, natural-exit, and crash flows all transition the UI through the documented states.
- Closed/error sessions fade and remove after 3s; surviving sessions keep working without interruption.
- `list_sessions` correctly hydrates the sidebar after a WebView reload (xterm scrollback loss is acceptable).
- Spike-results doc committed (template per Plan 2's smoke doc; just visual confirmations + any deviations encountered).

## 9. Open questions / risks

- **`tauri-driver` reliability on Windows.** Microsoft Edge WebDriver matching the bundled WebView2 version is occasionally drifty after Windows Update. The E2E suite needs a known-good driver version pinned in `e2e/package.json` and a setup script that warns when the runtime version drifts. Worst case: the suite goes red, we debug; the build never depends on it (per "not wired into CI" note).
- **xterm scrollback loss on reload.** Acknowledged. Plan 4+ may persist scrollback to disk per session (parent design Section 12 explicitly defers this). For Plan 3 we accept the limitation and the E2E suite specifically does *not* assert on prior scrollback after reload.
- **Sidebar repaints on every `session:state:<id>` event.** Each event triggers `sidebar.renderSidebar()`, which rebuilds all rows. With 5 sessions × 1 hook every few seconds, this is fine. With 50 sessions in long-running heavy use, it becomes a perf concern. Plan 4+ should switch to per-row updates (find row by `data-session-id`, mutate its DOM in place) once we hit visible jank. Not worth optimizing pre-jank.
- **Why `session:added` / `session:removed` are single-channel and `session:state:<id>` is per-session.** Tauri 2's `listen()` binds to an exact event name; there are no wildcards. The frontend has two distinct timing windows:
  - **Before any session exists** — the frontend can't subscribe to `session:added:<id>` because there's no `<id>` yet. Solution: a single-channel `session:added` event with the session_id in the payload, listened to once at app load.
  - **After a session is created** — the frontend has the `session_id` returned from `spawn_pty` (or from the `session:added` payload) and can register `session:state:<id>`, `pty:data:<id>`, `pty:exit:<id>` listeners scoped to that session. Per-session channels are tidier here because each listener has a clear teardown point when the session is removed.
  
  `session:removed` follows the `session:added` pattern (single channel, payload-keyed) for symmetry — and because the per-session-state-listener might not be reliable at the moment of removal anyway. The frontend has one global removal listener that always fires.
- **`pty_kill` removal-timer migration.** Today `pty_kill` removes the record synchronously after `kill()`. Plan 3 changes that to dispatch SessionEnd → emit state event → `schedule_removal` (3s timer removes). This is a behavior change: between Kill click and 3s later, `state.sessions.get(&id)` still returns the record. Code paths that do `sessions.remove(&id)` and assume the record is gone immediately need an audit. In practice the only such path is `pty_kill` itself; everything else tolerates either presence or absence.
- **Backend keeps state-store events flowing for sessions in `Closed`/`Error`.** A late-arriving hook for an already-closed session lands in `hook_server::handle_hook` which logs a warn and returns 200; the record's `is_some()` check in handle_hook protects against ID reuse. Acceptable.
