# Claude Multiplex Plan 4 — Reliability Foundation

**Date:** 2026-05-02
**Status:** Design approved, ready for implementation planning
**Parent design:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`
**Predecessors:** Plan 1 (foundation spike), Plan 2 (hooks + state machine), Plan 3 (multi-session foundation)
**Smoke result:** `docs/superpowers/spike-results/2026-05-02-plan-3-smoke.md` (PASS with carry-forwards captured below)

## 1. Goal

Harden the Plan 3 foundation so it is durable enough to build the multi-pane grid and onboarding wizard on top of in Plan 5. No new user-facing surface beyond two QoL items (per-row sidebar updates and Ctrl+R scrollback restore). Six work items: Job Objects for process-tree kill, tracing subscriber to replace ad-hoc `eprintln!`, `SessionRecord::name` field at spawn, all five Plan 2 cleanup carryovers, in-place sidebar row updates, and a 1 MB in-memory scrollback buffer per session.

The headline bug fix is the Plan 3 smoke result's only PARTIAL: Task Manager kill of `claude.exe` doesn't propagate to PTY EOF because the immediate child can outlive its grandchildren. Windows Job Objects with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` bind the process tree, fix the bug atomically, and give us clean shutdown semantics for free.

## 2. Scope

### In

- **Job Objects per session.** Each `pty::spawn` creates a fresh `JobHandle`, sets `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, assigns the PTY's root child PID. Stored on `SessionRecord`. Kill button calls `JobHandle::terminate()` (kills the whole tree atomically). App exit / record drop closes the handle → kill-on-close fires → all assigned children die. Replaces today's `record.pty.kill()` (immediate-child-only, the Plan 3 bug).
- **Tracing migration.** Add `tracing` + `tracing-subscriber` + `tracing-appender`. New module `tracing_init.rs` configures a layered subscriber: stderr layer guarded by `cfg!(debug_assertions)`, file layer with daily rotation in `%LOCALAPPDATA%/claude-multiplex/logs/`, EnvFilter honoring `RUST_LOG` (default `info`). Replace every `eprintln!` in `hook_server.rs`, `commands.rs`, and `lib.rs` with structured `tracing::info!/warn!/error!` calls.
- **`SessionRecord::name` field.** Populated at spawn from `cwd_basename(cwd)`. Returned by `list_sessions::SessionInfo`. Frontend `sidebar.ts::buildRow` reads `record.name` instead of the 8-char `session_id` slice. No rename UI (deferred).
- **Scrollback ring buffer.** New module `scrollback.rs` with `ScrollbackBuffer = VecDeque<u8>` capped at 1 MB. PTY pump thread pushes each chunk into `record.scrollback` alongside the existing emit. New Tauri command `get_scrollback(session_id) -> Vec<u8>`. Frontend `sessions.ts::hydrateSession` invokes `get_scrollback`, writes the snapshot into xterm, *then* subscribes to `pty:data:<id>` and finally calls `mark_session_ready` — same race-prevention mechanism Plan 3 uses for spawn.
- **In-place sidebar updates.** `sidebar.ts` refactored to a `Map<sessionId, HTMLElement>` of rendered rows. Public `addSessionRow(record)`, `updateSessionRow(record)`, `removeSessionRow(id)`, `hydrateSidebar()` (initial-paint-only, runs once at app start / after Ctrl+R). All other update paths — state change, active-session swap, the 1-second time-since tick — touch only the affected text/class nodes; row identity is preserved.
- **Plan 2 cleanup carryovers (all five).**
  - **Dispatch dedup.** New module `dispatch.rs` with `dispatch_event(store, sid, event, emit, removed_emit) -> Option<StateChange>` that runs the lock + `state_store::transition` + emit + `schedule_removal`-on-Closed/Error block. Three call sites (`hook_server::handle_hook`, `commands::mark_interrupt`, `commands::pty_kill`) collapse to one line each.
  - **Color contrast.** Increase saturation gap between idle and waiting dots in `styles.css` (today: `#3a3` vs `#3f3` — too close). Pick concrete values during implementation by side-by-side eyeball.
  - **`settings_patcher::install` raw-pointer reborrow refactor.** Replace the current `*mut`-reborrow loop with `serde_json::Value::pointer_mut` + scoped borrows. Eliminate the `unsafe` block. Fixture tests verify behavior unchanged.
  - **USERPROFILE test isolation.** Add `paths::config_local_dir(base: Option<&Path>) -> PathBuf` accepting an explicit base override. Tests pass per-test temp dirs; production calls with `None` (uses `dirs::config_local_dir`). Removes need for `--test-threads=1` and the env-var mutation pattern.
  - **`hooks_health` / `verify_hooks` consolidation.** Keep `hooks_health` (detailed report — used by the `[hooks: healthy]` label). Remove `verify_hooks` (boolean-only, no callers). Prune from frontend types.

### Out (deferred to Plan 5+)

- Multi-pane grid + layout modes (Auto, 1×2, 2×2 fixed). Plan 5.
- Repo discovery / dev-roots scan / onboarding wizard. Plan 5+.
- Settings UI / consent dialog / OS toast notifications. Plan 5+.
- SQLite persistence + resume picker on app launch. Plan 6+.
- Tauri sidecar bundling for release builds. Plan 6+.
- Disk-based scrollback persistence (survives app restart). Plan 6+ alongside resume.
- Rename UI for `SessionRecord::name`.

## 3. Architecture (high-level)

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Frontend (TS)                                                           │
│  ├─ sessions.ts ───── on session add: invoke get_scrollback, write      │
│  │                    bytes into xterm, then listen pty:data, then      │
│  │                    invoke mark_session_ready                         │
│  └─ sidebar.ts ────── refactored: Map<sessionId, HTMLElement>           │
│                       addSessionRow / updateSessionRow / removeSessionRow │
│                       hydrateSidebar (initial paint only)               │
│         │ tauri invoke: get_scrollback                                  │
│         ▼                                                               │
│ Backend (Rust)                                                          │
│  ├─ job_object.rs ─── new. JobHandle wrapping CreateJobObjectW;        │
│  │                    SetInformationJobObject sets KILL_ON_JOB_CLOSE;  │
│  │                    AssignProcessToJobObject on spawn;               │
│  │                    TerminateJobObject on kill; CloseHandle on drop. │
│  ├─ scrollback.rs ─── new. ScrollbackBuffer = VecDeque<u8> with 1 MB   │
│  │                    cap. push(&[u8]), snapshot() -> Vec<u8>.         │
│  ├─ dispatch.rs ───── new. dispatch_event extracts the 20-line         │
│  │                    transition+emit+schedule_removal block from     │
│  │                    its three current call sites.                   │
│  ├─ tracing_init.rs ─ new. init() builds layered subscriber and       │
│  │                    returns a WorkerGuard for non-blocking flush.   │
│  ├─ pty.rs ────────── on spawn: build JobHandle, assign root PID;     │
│  │                    pump thread also pushes bytes to scrollback.    │
│  ├─ commands.rs ───── new get_scrollback; refactored mark_interrupt    │
│  │                    and pty_kill use dispatch::dispatch_event;      │
│  │                    pty_kill calls record.job.terminate().          │
│  ├─ hook_server.rs ── handle_hook uses dispatch::dispatch_event.      │
│  ├─ state_store.rs ── SessionRecord adds: name, job, scrollback.      │
│  ├─ settings_patcher.rs — raw-pointer reborrow refactor.              │
│  ├─ paths.rs ──────── config_local_dir takes optional base override.  │
│  ├─ lifecycle.rs ──── verify_hooks removed.                           │
│  └─ lib.rs ────────── tracing_init::init() at startup; eprintln!      │
│                       calls replaced; WorkerGuard managed for life.   │
└─────────────────────────────────────────────────────────────────────────┘
```

Each new module owns one concern with a small, testable surface. `job_object`, `scrollback`, and `dispatch` are pure-data or pure-Rust with no Tauri or async dependencies — trivial to unit test. `tracing_init` is a one-shot startup helper; not unit-tested (testing logging frameworks isn't worth the effort) but covered by an integration smoke that checks the log file exists after first hook.

## 4. Job Objects design

`windows-sys` v0.59 with features `["Win32_Foundation", "Win32_System_JobObjects", "Win32_System_Threading"]` (already a transitive dep via `portable-pty`).

```rust
pub struct JobHandle { handle: HANDLE }

impl JobHandle {
    pub fn new() -> Result<Self> {
        let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if handle.is_null() { return Err(io::Error::last_os_error().into()); }

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                mem::size_of_val(&info) as u32,
            )
        };
        if ok == 0 {
            unsafe { CloseHandle(handle) };
            return Err(io::Error::last_os_error().into());
        }
        Ok(Self { handle })
    }

    pub fn assign_pid(&self, pid: u32) -> Result<()> {
        let proc = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
        if proc.is_null() { return Err(io::Error::last_os_error().into()); }
        let ok = unsafe { AssignProcessToJobObject(self.handle, proc) };
        unsafe { CloseHandle(proc) };
        if ok == 0 { return Err(io::Error::last_os_error().into()); }
        Ok(())
    }

    pub fn terminate(&self) -> Result<()> {
        let ok = unsafe { TerminateJobObject(self.handle, 1) };
        if ok == 0 { return Err(io::Error::last_os_error().into()); }
        Ok(())
    }
}

impl Drop for JobHandle {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.handle) };
        // KILL_ON_JOB_CLOSE means closing the last handle terminates every
        // assigned process — exactly what we want when the app exits or a
        // SessionRecord is dropped.
    }
}

unsafe impl Send for JobHandle {}
unsafe impl Sync for JobHandle {}
```

`pty::spawn` integration — return signature gains `JobHandle`:

```rust
pub fn spawn(...) -> Result<(PtySession, Receiver<Vec<u8>>, JobHandle)> {
    // existing portable-pty setup ...
    let child = pair.slave.spawn_command(cmd)?;
    let pid = child.process_id().ok_or_else(|| anyhow!("no PID"))?;
    let job = JobHandle::new()?;
    job.assign_pid(pid)?;
    // existing reader thread setup ...
    Ok((session, rx, job))
}
```

Subtleties:

- **Nested jobs.** Modern Windows (≥ 8) supports nested jobs unconditionally; `portable-pty` may already wrap children in its own job for ConPTY support. We're targeting Win 11. On older systems `AssignProcessToJobObject` would return `ERROR_ACCESS_DENIED`; we surface that as a clean spawn error rather than crashing.
- **Idempotent terminate.** `TerminateJobObject` on an already-empty job returns success. Double-kill from the lifecycle 3-second timer + an explicit user kill is safe.
- **Send/Sync.** Raw HANDLEs aren't auto-Send. `unsafe impl` is correct here: Win32 HANDLEs are kernel handles guarded by the kernel object manager; no thread affinity.

## 5. Scrollback design

```rust
pub const DEFAULT_CAP: usize = 1024 * 1024; // 1 MB

pub struct ScrollbackBuffer {
    buf: VecDeque<u8>,
    cap: usize,
}

impl ScrollbackBuffer {
    pub fn new(cap: usize) -> Self {
        Self { buf: VecDeque::with_capacity(cap), cap }
    }

    pub fn push(&mut self, chunk: &[u8]) {
        let to_write = if chunk.len() >= self.cap {
            self.buf.clear();
            &chunk[chunk.len() - self.cap ..]
        } else {
            let overflow = (self.buf.len() + chunk.len()).saturating_sub(self.cap);
            for _ in 0..overflow { self.buf.pop_front(); }
            chunk
        };
        self.buf.extend(to_write.iter().copied());
    }

    pub fn snapshot(&self) -> Vec<u8> {
        self.buf.iter().copied().collect()
    }
}
```

`SessionRecord::scrollback: Arc<Mutex<ScrollbackBuffer>>`. Mutex (not RwLock) because writes dominate; reads are rare (only on hydrate). Reader thread in `pty::spawn`:

```rust
// existing emit then push:
emit_data(session_id, &chunk);
scrollback.lock().push(&chunk);
```

The `get_scrollback` Tauri command:

```rust
#[tauri::command]
pub fn get_scrollback(
    state: State<'_, Arc<Store>>,
    session_id: String,
) -> Result<Vec<u8>, String> {
    let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    let record = sessions.get(&session_id).ok_or("unknown session")?;
    let scrollback = record.scrollback.lock().map_err(|e| e.to_string())?;
    Ok(scrollback.snapshot())
}
```

Frontend hydrate (in `sessions.ts::addSession`):

```ts
async function hydrateSession(record: SessionInfo) {
  const term = makeTerm();
  const bytes = await invoke<number[]>("get_scrollback", { sessionId: record.sessionId });
  if (bytes.length > 0) {
    term.write(new Uint8Array(bytes));
  }
  await listen(`pty:data:${record.sessionId}`, ev =>
    term.write(new Uint8Array(ev.payload as number[]))
  );
  await invoke("mark_session_ready", { sessionId: record.sessionId });
}
```

**Race handling.** The `mark_session_ready` AtomicBool from Plan 3 already gates the emitter thread. On Ctrl+R hydrate, the frontend's old listeners are gone but the backend `ready` flag stays `true` from the original spawn — we need to reset it. Fix: `commands::list_sessions` flips every record's `ready` flag back to `false` before returning. The backend emitter thread then spin-waits until the new frontend completes its hydrate cycle and re-flips `ready` to `true` via `mark_session_ready`. Snapshot bytes are written to xterm before the listener attaches; new bytes go through the listener after. No duplication, no loss.

**IPC cost.** Tauri's default JSON-array serialization of `Vec<u8>` is ~3-4× the byte count. At 1 MB scrollback that's ~3-4 MB IPC. Profile after wiring; switch to `tauri::ipc::Response` with raw bytes if hydrate visibly lags. Risk #2 below tracks this.

## 6. Tracing migration design

```rust
// tracing_init.rs
pub fn init() -> Result<WorkerGuard> {
    let log_dir = paths::log_dir()?;
    fs::create_dir_all(&log_dir)?;
    let file_appender = tracing_appender::rolling::daily(&log_dir, "claude-multiplex.log");
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);

    let env_filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info"));

    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(non_blocking)
        .with_ansi(false)
        .with_target(true);

    let registry = tracing_subscriber::registry()
        .with(env_filter)
        .with(file_layer);

    #[cfg(debug_assertions)]
    let registry = registry.with(
        tracing_subscriber::fmt::layer()
            .with_writer(io::stderr)
            .with_ansi(true)
    );

    registry.init();
    Ok(guard)
}
```

`lib.rs` calls `init()` in the Tauri `setup` callback and stores the `WorkerGuard` via `app.manage(guard)` so it lives for the app lifetime (drops the guard flushes pending non-blocking writes). `paths::log_dir()` returns `%LOCALAPPDATA%/claude-multiplex/logs/`.

Migration is mechanical — substitute every `eprintln!` with the matching `tracing::info!`/`warn!`/`error!`, adopting structured fields where they make sense:

```rust
// before
eprintln!("[hook_server] bound 127.0.0.1:{port}");
// after
tracing::info!(port, "hook server bound");
```

## 7. In-place sidebar updates design

Plan 3's `renderSidebar` inlines row construction. Plan 4 extracts a private `buildRow(record): HTMLElement` helper that creates and returns a single row (without inserting it). `buildRow` and the `Map<sessionId, HTMLElement>` cache are the foundation; the public API methods compose them.

```ts
const rowEls = new Map<string, HTMLElement>();

function buildRow(record: SessionInfo): HTMLElement {
  // Creates the .session-row div with .row-line-1 (.row-dot, .row-name, .row-time)
  // and .row-status-text. Adds click handler. Returns the element WITHOUT inserting it.
  // Sets row.dataset.sessionId. (data-uniq optional — see row-identity test below.)
  // ...
}

export function addSessionRow(record: SessionInfo) {
  const row = buildRow(record);
  rowEls.set(record.sessionId, row);
  document.getElementById("session-list")!.appendChild(row);
}

export function updateSessionRow(record: SessionInfo) {
  const row = rowEls.get(record.sessionId);
  if (!row) return;
  const dot = row.querySelector(".row-dot")!;
  dot.className = `row-dot state-${record.lastState}`;
  row.querySelector(".row-status-text")!.textContent =
    STATE_TITLES[record.lastState] ?? record.lastState;
  row.querySelector(".row-time")!.textContent =
    formatTimeSince(Date.now() - record.lastEventAtMs);

  if (record.sessionId === getActiveSessionId()) row.classList.add("active");
  else row.classList.remove("active");

  if (record.lastState === "closed" || record.lastState === "error") {
    requestAnimationFrame(() => row.classList.add("fading"));
  }
}

export function removeSessionRow(id: string) {
  const row = rowEls.get(id);
  if (!row) return;
  row.remove();
  rowEls.delete(id);
}

export function hydrateSidebar() {
  document.getElementById("session-list")!.innerHTML = "";
  rowEls.clear();
  for (const session of getAllSessions()) addSessionRow(session);
}
```

Wiring changes in `sessions.ts`:

- `session:added` → `addSessionRow(record)` (was: `renderSidebar()`).
- Every state change → `updateSessionRow(record)` (was: `renderSidebar()`).
- `session:removed` → `removeSessionRow(id)` (was: `renderSidebar()`).
- `setActiveSession(id)` updates the two affected rows (old active + new active) via `updateSessionRow`.
- The 1-second `setInterval` that refreshes `.row-time` iterates `rowEls.values()` and updates only the time text node.

`hydrateSidebar()` runs at app startup and on Ctrl+R reload. Plan 3's `renderSidebar` becomes this function — same logic, renamed to clarify purpose.

## 8. Open questions (resolved)

- **JobHandle Clone?** No. `Arc<JobHandle>` if shared ownership ever needed; today the SessionRecord is the sole owner.
- **Color contrast values?** Decide during implementation by side-by-side eyeball; not load-bearing.
- **Reset `ready` flag on Ctrl+R hydrate?** Yes — `list_sessions` flips every record's `ready` to `false` before returning; `mark_session_ready` re-flips it to `true` post-hydrate. Documented in §5.

## 9. Risks

1. **`AssignProcessToJobObject` failing on already-jobbed children.** ConPTY may wrap children in its own job. Mitigation: Win 11 supports nested jobs unconditionally; we surface the rare `ERROR_ACCESS_DENIED` as a clean spawn error rather than panic.
2. **Scrollback IPC cost at 1 MB.** Tauri's JSON-array serialization is ~3-4× over the wire. Mitigation: profile after wiring; switch to `tauri::ipc::Response` raw bytes if hydrate visibly lags.
3. **`tracing-appender` non-blocking guard lifetime.** The `WorkerGuard` must outlive the app or buffered writes get dropped. Mitigation: Tauri `app.manage(guard)` ties it to app state lifetime.
4. **Slow `term.write` causing scrollback growth.** `VecDeque<u8>` cap is the back-pressure release valve — bytes drop from the front automatically.
5. **Plan 2 carryover scope creep.** The five carryovers are mechanical; if any (especially the raw-pointer reborrow) reveals deeper structural rot, time-box at 1 day each and document residual debt rather than expanding the plan.

## 10. Testing strategy

### Unit (`#[cfg(test)] mod tests` colocated)

- `scrollback`: push under cap, push exactly cap, push over cap (drops front), push huge chunk exceeding cap, snapshot returns expected bytes, `len()` invariant.
- `dispatch::dispatch_event`: locks correctly, transitions state, emits StateChange, schedules removal on Closed/Error only, returns None for unknown session_id.
- `job_object::JobHandle`: `JobHandle::new()` succeeds and sets KILL_ON_JOB_CLOSE; `assign_pid` errors on bad PID; Drop closes the handle.

### Integration (`src-tauri/tests/`)

- `job_object_pipeline.rs` — spawn `cmd /c timeout 60` via real PTY → assert child running (`OpenProcess` non-null) → `job.terminate()` → assert child gone (`OpenProcess` returns null with `ERROR_INVALID_PARAMETER`).
- `scrollback_hydrate.rs` — spawn `cmd /c echo HELLO` → wait for emit → assert `get_scrollback` snapshot contains `HELLO`.
- `dispatch_pipeline.rs` — drives `dispatch_event` through all transitions today's `multi_session_pipeline.rs` covers (state + schedule_removal + emit), proving the refactor is behavior-equivalent.

### E2E (`claude-multiplex/e2e/specs/`)

- **`scrollback-rehydrate.e2e.ts`** (new) — spawn echo-then-sleep session → grab xterm content → reload → assert content preserved.
- **`process-tree-kill.e2e.ts`** (new) — spawn `cmd /c "start /b cmd /c timeout 60 & timeout 60"` (PTY child has a grandchild) → click Kill → `tasklist /fi "imagename eq cmd.exe"` → assert no orphans matching the spawn timestamp.
- **`row-identity.e2e.ts`** (new) — verify row DOM identity is preserved across a state change. Two equally-good approaches; pick one in implementation: (a) `buildRow` sets `row.dataset.uniq = crypto.randomUUID()` and the test asserts the value is unchanged after a hook fires on the *other* session, or (b) capture the WebDriver element handle (`element.elementId`) for session B's row, fire a hook on session A, re-query session B's row, assert the handle is identical. Today's full-repaint sidebar would fail either approach because both rows are replaced on every event.
- **`hook-state-change.e2e.ts`** (new) — spawn session → POST a `Notification` hook to the local hook server with the right bearer token → assert sidebar dot transitions to `state-attention` within timeout. Also asserts `fs.existsSync(logPath)` after the test runs (covers tracing). First E2E to drive the state machine over the wire.
- **`lifecycle.e2e.ts`** (amended) — existing Kill button test gains an assertion that `tasklist` shows no `cmd.exe` orphans matching the test PID after Kill. Validates §4 tree-kill end-to-end.
- **`list-sessions-rehydrate.e2e.ts`** (amended) — assert post-reload row text equals `cwd_basename(cwd)`, not the 8-char session-id slice. Catches §7.6 / §2 name-field regressions.
- **`spawn-multi.e2e.ts`** (existing) — unchanged.

Total Plan 4 E2E suite: 7 specs / ~10 tests. Runtime ~40-50s post-build.

### Manual smoke

`docs/superpowers/spike-results/<date>-plan-4-smoke.md` mirrors Plan 3's structure and explicitly covers the Task Manager–kill-`claude.exe` case the parent design Section 7 prescribed Job Objects for.

## 11. Concrete deliverables

### New files

- `src-tauri/src/job_object.rs`
- `src-tauri/src/scrollback.rs`
- `src-tauri/src/dispatch.rs`
- `src-tauri/src/tracing_init.rs`
- `src-tauri/tests/job_object_pipeline.rs`
- `src-tauri/tests/scrollback_hydrate.rs`
- `src-tauri/tests/dispatch_pipeline.rs`
- `claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts`
- `claude-multiplex/e2e/specs/process-tree-kill.e2e.ts`
- `claude-multiplex/e2e/specs/row-identity.e2e.ts`
- `claude-multiplex/e2e/specs/hook-state-change.e2e.ts`

### Modified files

- `src-tauri/Cargo.toml` — add `tracing`, `tracing-subscriber`, `tracing-appender`, `windows-sys` features.
- `src-tauri/src/state_store.rs` — `SessionRecord` adds `name`, `job`, `scrollback`.
- `src-tauri/src/pty.rs` — return `JobHandle`; assign root PID; pump pushes to scrollback.
- `src-tauri/src/commands.rs` — `get_scrollback` command; `pty_kill` uses `record.job.terminate()`; `mark_interrupt` and `pty_kill` use `dispatch::dispatch_event`; `list_sessions` resets `ready` flag; `SessionInfo` adds `name`.
- `src-tauri/src/hook_server.rs` — `handle_hook` uses `dispatch::dispatch_event`.
- `src-tauri/src/lib.rs` — `tracing_init::init()` at startup; `eprintln!` replaced; `WorkerGuard` managed; remove `verify_hooks` registration.
- `src-tauri/src/lifecycle.rs` — remove `verify_hooks` (consolidated into `hooks_health`).
- `src-tauri/src/settings_patcher.rs` — raw-pointer reborrow refactor.
- `src-tauri/src/paths.rs` — `config_local_dir(base: Option<&Path>)`; new `log_dir()`.
- `claude-multiplex/src/sessions.ts` — hydrate calls `get_scrollback` then listen then `mark_session_ready`; uses `addSessionRow`/`updateSessionRow`/`removeSessionRow`.
- `claude-multiplex/src/sidebar.ts` — refactor to `Map<sessionId, HTMLElement>` + new public API; `renderSidebar` becomes `hydrateSidebar`.
- `claude-multiplex/src/styles.css` — color contrast tweaks (idle vs waiting dot).
- `claude-multiplex/e2e/specs/lifecycle.e2e.ts` — append `tasklist` orphan-check assertion.
- `claude-multiplex/e2e/specs/list-sessions-rehydrate.e2e.ts` — assert row text equals `cwd_basename`.

## 12. Success criteria

- `cd claude-multiplex && cargo test --workspace` passes (no `--test-threads=1` needed — §7.4).
- `cd claude-multiplex && npx tsc --noEmit` clean.
- `cd claude-multiplex/e2e && npm run e2e` — all 7 specs pass.
- Manual smoke from `docs/superpowers/spike-results/<date>-plan-4-smoke.md` passes — explicitly including the Task Manager–kill-`claude.exe` case that was PARTIAL in Plan 3.
- Zero `eprintln!` calls remain in `hook_server.rs`, `commands.rs`, `lib.rs`.
- Log file present at `%LOCALAPPDATA%/claude-multiplex/logs/claude-multiplex.log.YYYY-MM-DD` after first hook fires.
- Ctrl+R reload preserves xterm scrollback up to 1 MB per session.
- Sidebar state changes don't replace row DOM elements (verified by `row-identity.e2e.ts`).
