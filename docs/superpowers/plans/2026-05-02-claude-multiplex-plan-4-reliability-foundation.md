# Claude Multiplex Plan 4 — Reliability Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden the Plan 3 foundation — Job Objects fix the Task Manager–kill bug, tracing replaces ad-hoc `eprintln!`, scrollback survives Ctrl+R, sidebar updates in-place, all five Plan 2 cleanup carryovers resolved.

**Architecture:** Four new isolated Rust modules (`job_object`, `scrollback`, `dispatch`, `tracing_init`), a new `name`/`job`/`scrollback` triplet on `SessionRecord`, refactored frontend `sidebar.ts` keyed by `Map<sessionId, HTMLElement>`, scrollback hydrate inserted into the existing `mark_session_ready` handshake.

**Tech Stack:** `windows-sys` v0.59 with features `Win32_Foundation` + `Win32_Security` + `Win32_System_JobObjects` + `Win32_System_Threading` (Job Objects), `tracing-subscriber` + `tracing-appender` (structured logging), `VecDeque<u8>` (ring buffer). All other deps already present.

**Spec:** `docs/superpowers/specs/2026-05-02-claude-multiplex-plan-4-reliability-foundation.md`

---

## Task 1: Feature branch and cargo deps

**Files:**
- Modify: `claude-multiplex/src-tauri/Cargo.toml`

- [ ] **Step 1: Create feature branch off master**

```bash
git -C C:/Users/jeastaugh/source/repos/Experiments/WorkSpace fetch origin master
git -C C:/Users/jeastaugh/source/repos/Experiments/WorkSpace checkout -b feat/plan-4-reliability-foundation origin/master
```

- [ ] **Step 2: Add new deps to `claude-multiplex/src-tauri/Cargo.toml`**

Append to the `[dependencies]` section (after `subtle = "2"`):

```toml
tracing-subscriber = { version = "0.3", features = ["env-filter", "fmt"] }
tracing-appender = "0.2"
windows-sys = { version = "0.59", features = ["Win32_Foundation", "Win32_Security", "Win32_System_JobObjects", "Win32_System_Threading"] }
```

- [ ] **Step 3: Verify cargo resolves**

Run: `cd claude-multiplex && cargo check --workspace` (with `CARGO_HTTP_CHECK_REVOKE=false` if behind corp SSL inspection).

Expected: clean check, deps download, no errors.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/Cargo.toml claude-multiplex/Cargo.lock
git commit -m "chore(plan-4): add tracing-subscriber, tracing-appender, windows-sys deps"
```

---

## Task 2: Scrollback ring buffer module

**Files:**
- Create: `claude-multiplex/src-tauri/src/scrollback.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs` (add `pub mod scrollback;`)

- [ ] **Step 1: Write the failing test**

Create `claude-multiplex/src-tauri/src/scrollback.rs`:

```rust
use std::collections::VecDeque;

pub const DEFAULT_CAP: usize = 1024 * 1024; // 1 MB

pub struct ScrollbackBuffer {
    buf: VecDeque<u8>,
    cap: usize,
}

impl ScrollbackBuffer {
    pub fn new(cap: usize) -> Self {
        Self { buf: VecDeque::with_capacity(cap.min(64 * 1024)), cap }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn push_under_cap_keeps_all_bytes() {
        let mut sb = ScrollbackBuffer::new(100);
        sb.push(b"hello");
        sb.push(b" world");
        assert_eq!(sb.snapshot(), b"hello world");
    }

    #[test]
    fn push_exactly_cap_keeps_all_bytes() {
        let mut sb = ScrollbackBuffer::new(11);
        sb.push(b"hello world");
        assert_eq!(sb.snapshot(), b"hello world");
    }

    #[test]
    fn push_over_cap_drops_front() {
        let mut sb = ScrollbackBuffer::new(5);
        sb.push(b"hello");
        sb.push(b" world");
        // Total 11 bytes pushed, cap 5 → keep last 5 = " world"[1..] = "world"
        assert_eq!(sb.snapshot(), b"world");
    }

    #[test]
    fn push_huge_single_chunk_keeps_tail() {
        let mut sb = ScrollbackBuffer::new(5);
        sb.push(b"abcdefghij");
        assert_eq!(sb.snapshot(), b"fghij");
    }

    #[test]
    fn snapshot_does_not_mutate() {
        let mut sb = ScrollbackBuffer::new(100);
        sb.push(b"hello");
        let _ = sb.snapshot();
        assert_eq!(sb.snapshot(), b"hello");
    }
}
```

- [ ] **Step 2: Run tests to verify they fail to compile**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib scrollback::tests --no-run`

Expected: compile error — `push` and `snapshot` methods don't exist.

- [ ] **Step 3: Implement push and snapshot**

Replace the `impl ScrollbackBuffer` block in `claude-multiplex/src-tauri/src/scrollback.rs`:

```rust
impl ScrollbackBuffer {
    pub fn new(cap: usize) -> Self {
        Self { buf: VecDeque::with_capacity(cap.min(64 * 1024)), cap }
    }

    pub fn push(&mut self, chunk: &[u8]) {
        if self.cap == 0 {
            return;
        }
        if chunk.len() >= self.cap {
            self.buf.clear();
            let tail = &chunk[chunk.len() - self.cap..];
            self.buf.extend(tail.iter().copied());
            return;
        }
        let overflow = (self.buf.len() + chunk.len()).saturating_sub(self.cap);
        for _ in 0..overflow {
            self.buf.pop_front();
        }
        self.buf.extend(chunk.iter().copied());
    }

    pub fn snapshot(&self) -> Vec<u8> {
        self.buf.iter().copied().collect()
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.buf.len()
    }
}
```

- [ ] **Step 4: Wire module into lib.rs**

Add `pub mod scrollback;` to `claude-multiplex/src-tauri/src/lib.rs` next to the other `pub mod` declarations (line ~7).

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib scrollback`

Expected: 5 passed.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/scrollback.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-4): add ScrollbackBuffer ring buffer module"
```

---

## Task 3: Job Object Windows wrapper module

**Files:**
- Create: `claude-multiplex/src-tauri/src/job_object.rs`
- Create: `claude-multiplex/src-tauri/tests/job_object_pipeline.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs` (add `pub mod job_object;`)

- [ ] **Step 1: Write the integration test (failing — module not implemented)**

Create `claude-multiplex/src-tauri/tests/job_object_pipeline.rs`:

```rust
//! Integration test: JobHandle wrapping CreateJobObjectW + KILL_ON_JOB_CLOSE.
//! Spawns a real `cmd /c timeout 60` child, assigns it to a job, then
//! verifies TerminateJobObject and Drop both kill the child.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::job_object::JobHandle;
use std::process::{Command, Stdio};
use std::time::Duration;

fn proc_alive(pid: u32) -> bool {
    let out = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {}", pid), "/NH"])
        .output()
        .expect("tasklist");
    let stdout = String::from_utf8_lossy(&out.stdout);
    stdout.contains(&pid.to_string())
}

#[test]
fn terminate_kills_assigned_child() {
    // Use ping as a long-lived sleep substitute. `timeout.exe` checks for a
    // console stdin and exits immediately under Stdio::null() — ping just
    // busy-waits between echoes regardless of stdin.
    let mut child = Command::new("cmd.exe")
        .args(["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn");
    let pid = child.id();
    let job = JobHandle::new().expect("job");
    job.assign_pid(pid).expect("assign");
    assert!(proc_alive(pid), "child should be alive before terminate");
    job.terminate().expect("terminate");
    std::thread::sleep(Duration::from_millis(200));
    assert!(!proc_alive(pid), "child should be dead after terminate");
    let _ = child.wait();
}

#[test]
fn drop_kills_assigned_child_via_kill_on_close() {
    let mut child = Command::new("cmd.exe")
        .args(["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn");
    let pid = child.id();
    {
        let job = JobHandle::new().expect("job");
        job.assign_pid(pid).expect("assign");
        assert!(proc_alive(pid), "child should be alive while job lives");
    } // job drops here → CloseHandle → KILL_ON_JOB_CLOSE fires
    std::thread::sleep(Duration::from_millis(200));
    assert!(!proc_alive(pid), "child should be dead after job dropped");
    let _ = child.wait();
}
```

- [ ] **Step 2: Run test to verify it fails to compile**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --test job_object_pipeline --no-run`

Expected: compile error — `claude_multiplex_lib::job_object` module does not exist.

- [ ] **Step 3: Create the JobHandle module**

Create `claude-multiplex/src-tauri/src/job_object.rs`:

```rust
//! Windows Job Objects wrapper. Each JobHandle creates a fresh Win32 job
//! configured with KILL_ON_JOB_CLOSE; assigning a process to the job binds
//! that process and any descendants it spawns. TerminateJobObject kills
//! the whole tree atomically; dropping the JobHandle closes the last handle
//! to the job, which fires KILL_ON_JOB_CLOSE — same effect, lazy semantics.
//!
//! This module is the fix for the Plan 3 smoke-test PARTIAL: Task Manager
//! killing claude.exe leaves descendant cmd.exe / claude-tool.exe processes
//! orphaned. Job Objects bind the entire process tree so a single
//! terminate-or-close kills everything.

#![cfg(target_os = "windows")]

use anyhow::{anyhow, Result};
use std::ffi::c_void;
use std::{io, mem, ptr};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

pub struct JobHandle {
    handle: HANDLE,
}

impl JobHandle {
    pub fn new() -> Result<Self> {
        let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if handle.is_null() {
            return Err(anyhow!("CreateJobObjectW: {}", io::Error::last_os_error()));
        }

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
            let err = io::Error::last_os_error();
            unsafe { CloseHandle(handle) };
            return Err(anyhow!("SetInformationJobObject: {}", err));
        }

        Ok(Self { handle })
    }

    pub fn assign_pid(&self, pid: u32) -> Result<()> {
        let proc = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
        if proc.is_null() {
            return Err(anyhow!("OpenProcess({pid}): {}", io::Error::last_os_error()));
        }
        let ok = unsafe { AssignProcessToJobObject(self.handle, proc) };
        let assign_err = io::Error::last_os_error();
        unsafe { CloseHandle(proc) };
        if ok == 0 {
            return Err(anyhow!("AssignProcessToJobObject: {}", assign_err));
        }
        Ok(())
    }

    pub fn terminate(&self) -> Result<()> {
        let ok = unsafe { TerminateJobObject(self.handle, 1) };
        if ok == 0 {
            return Err(anyhow!("TerminateJobObject: {}", io::Error::last_os_error()));
        }
        Ok(())
    }
}

impl Drop for JobHandle {
    fn drop(&mut self) {
        // Closing the last handle to a KILL_ON_JOB_CLOSE job terminates every
        // assigned process. Errors here are unactionable; ignore.
        unsafe { CloseHandle(self.handle) };
    }
}

// HANDLE is a kernel handle (kernel object manager guards thread safety).
// Sending or sharing across threads is safe.
unsafe impl Send for JobHandle {}
unsafe impl Sync for JobHandle {}
```

- [ ] **Step 4: Wire module into lib.rs**

Add `pub mod job_object;` to `claude-multiplex/src-tauri/src/lib.rs` next to the other `pub mod` declarations.

- [ ] **Step 5: Run integration test**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --test job_object_pipeline`

Expected: 2 passed.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/job_object.rs claude-multiplex/src-tauri/tests/job_object_pipeline.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-4): add JobHandle wrapper with KILL_ON_JOB_CLOSE for process-tree termination"
```

---

## Task 4: Dispatch helper module

**Files:**
- Create: `claude-multiplex/src-tauri/src/dispatch.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs` (add `pub mod dispatch;`)

- [ ] **Step 1: Write the failing test**

Create `claude-multiplex/src-tauri/src/dispatch.rs`:

```rust
//! Dispatch helper: extracts the "lock store, run state-machine transition,
//! emit StateChange, schedule_removal on Closed/Error" block that today
//! lives triplicated in hook_server::handle_hook, commands::mark_interrupt,
//! and commands::pty_kill.

use crate::hook_server::{EmitFn, StateChange};
use crate::lifecycle::{self, RemovedEmit};
use crate::state_store::{self, HookEvent, State, Store};
use std::sync::Arc;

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
    drop(sessions);
    emit(change.clone());

    if matches!(new_state, State::Closed | State::Error) {
        lifecycle::schedule_removal(store.clone(), removed_emit.clone(), session_id.to_string());
    }
    Some(change)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pty;
    use crate::state_store::SessionRecord;
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    fn placeholder_record() -> SessionRecord {
        let (pty_session, _rx) = pty::spawn(
            "cmd.exe",
            &["/c", "timeout", "30"],
            ".",
            &[],
            80,
            24,
        )
        .expect("placeholder PTY");
        SessionRecord {
            state: State::Idle,
            last_event_at_ms: state_store::now_ms(),
            claude_session_id: None,
            pty: pty_session,
            ready: Arc::new(AtomicBool::new(true)),
        }
    }

    #[test]
    fn dispatch_unknown_session_returns_none() {
        let store = Arc::new(Store::new());
        let emit: EmitFn = Arc::new(|_change| {});
        let removed_emit: RemovedEmit = Arc::new(|_id| {});
        let result = dispatch_event(
            &store,
            "ghost",
            HookEvent::Stop,
            None,
            &emit,
            &removed_emit,
        );
        assert!(result.is_none());
    }

    #[test]
    fn dispatch_emits_state_change_on_known_session() {
        let store = Arc::new(Store::new());
        store.sessions.lock().unwrap().insert("s1".to_string(), placeholder_record());

        let recorded: Arc<Mutex<Vec<StateChange>>> = Arc::new(Mutex::new(Vec::new()));
        let recorded_clone = recorded.clone();
        let emit: EmitFn = Arc::new(move |c| recorded_clone.lock().unwrap().push(c));
        let removed_emit: RemovedEmit = Arc::new(|_id| {});

        let result = dispatch_event(
            &store,
            "s1",
            HookEvent::UserPromptSubmit,
            None,
            &emit,
            &removed_emit,
        );
        assert!(result.is_some());
        assert_eq!(result.unwrap().state, State::Processing);
        assert_eq!(recorded.lock().unwrap().len(), 1);

        // Cleanup
        if let Some(rec) = store.sessions.lock().unwrap().remove("s1") {
            let _ = rec.pty.kill();
        }
    }

    #[test]
    fn dispatch_schedules_removal_on_closed() {
        let store = Arc::new(Store::new());
        store.sessions.lock().unwrap().insert("s1".to_string(), placeholder_record());

        let removed_calls: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let removed_clone = removed_calls.clone();
        let emit: EmitFn = Arc::new(|_c| {});
        let removed_emit: RemovedEmit = Arc::new(move |id| {
            removed_clone.lock().unwrap().push(id.to_string());
        });

        let _ = dispatch_event(
            &store,
            "s1",
            HookEvent::SessionEnd,
            None,
            &emit,
            &removed_emit,
        );

        // schedule_removal fires after 3s; wait for it.
        std::thread::sleep(std::time::Duration::from_millis(3500));
        assert_eq!(*removed_calls.lock().unwrap(), vec!["s1".to_string()]);
    }
}
```

- [ ] **Step 2: Run tests to verify they fail to compile**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib dispatch::tests --no-run`

Expected: compile error — module not yet wired into lib.rs.

- [ ] **Step 3: Wire module into lib.rs**

Add `pub mod dispatch;` to `claude-multiplex/src-tauri/src/lib.rs`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib dispatch -- --test-threads=1`

(Single-threaded because `placeholder_record` spawns real PTYs and the existing tests already require it.)

Expected: 3 passed.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/dispatch.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-4): add dispatch_event helper to dedupe state-machine + emit + removal block"
```

---

## Task 5: Tracing init module + paths::log_dir

**Files:**
- Create: `claude-multiplex/src-tauri/src/tracing_init.rs`
- Modify: `claude-multiplex/src-tauri/src/paths.rs` (add `log_dir()`)
- Modify: `claude-multiplex/src-tauri/src/lib.rs` (add `pub mod tracing_init;`)

- [ ] **Step 1: Write the paths::log_dir failing test**

Append to `claude-multiplex/src-tauri/src/paths.rs` inside the existing `#[cfg(test)] mod tests`:

```rust
    #[test]
    fn log_dir_creates_logs_subdirectory() {
        let path = log_dir().expect("resolves");
        assert!(path.is_dir(), "expected directory: {}", path.display());
        assert!(path.ends_with("logs"));
    }
```

- [ ] **Step 2: Run test to verify failure**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib paths::tests::log_dir_creates_logs_subdirectory`

Expected: FAIL with "function `log_dir` not found".

- [ ] **Step 3: Implement log_dir in paths.rs**

Append after `runtime_json_path` in `claude-multiplex/src-tauri/src/paths.rs`:

```rust
/// Returns %LOCALAPPDATA%\ClaudeMultiplex\logs (creating it if needed).
pub fn log_dir() -> Result<PathBuf> {
    let path = local_app_dir()?.join("logs");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib paths::tests::log_dir_creates_logs_subdirectory`

Expected: PASS.

- [ ] **Step 5: Create tracing_init module**

Create `claude-multiplex/src-tauri/src/tracing_init.rs`:

```rust
//! Tracing subscriber bootstrap. Layered subscriber:
//!   - File layer (always on): %LOCALAPPDATA%/ClaudeMultiplex/logs/claude-multiplex.log
//!     with daily rotation via tracing-appender, ANSI off.
//!   - Stderr layer (debug builds only): visible in `npm run tauri dev` console.
//! EnvFilter honors `RUST_LOG`; defaults to `info`.
//!
//! Returns the WorkerGuard from `tracing_appender::non_blocking` — the caller
//! (lib.rs `setup`) must keep it alive for the app lifetime via app.manage()
//! so buffered writes flush on app exit.

use anyhow::Result;
use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

pub fn init() -> Result<WorkerGuard> {
    let log_dir = crate::paths::log_dir()?;
    let file_appender = tracing_appender::rolling::daily(&log_dir, "claude-multiplex.log");
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);

    let env_filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(non_blocking)
        .with_ansi(false)
        .with_target(true);

    #[cfg(debug_assertions)]
    let stderr_layer = Some(
        tracing_subscriber::fmt::layer()
            .with_writer(std::io::stderr)
            .with_ansi(true),
    );
    #[cfg(not(debug_assertions))]
    let stderr_layer: Option<tracing_subscriber::fmt::Layer<_>> = None;

    tracing_subscriber::registry()
        .with(env_filter)
        .with(file_layer)
        .with(stderr_layer)
        .init();

    Ok(guard)
}
```

- [ ] **Step 6: Wire module into lib.rs**

Add `pub mod tracing_init;` to `claude-multiplex/src-tauri/src/lib.rs`.

- [ ] **Step 7: Verify the new module compiles**

Run: `cd claude-multiplex && cargo check --package claude-multiplex`

Expected: clean check.

- [ ] **Step 8: Commit**

```bash
git add claude-multiplex/src-tauri/src/tracing_init.rs claude-multiplex/src-tauri/src/paths.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-4): add tracing_init module + paths::log_dir helper"
```

---

## Task 6: settings_patcher home_dir parameterization (Plan 2 carryover #1)

**Why:** Tests today call `std::env::set_var("USERPROFILE", …)` to redirect the home directory. The env var is process-wide, so tests must run with `--test-threads=1`. Refactor `install`/`verify`/`uninstall` to take an explicit `home_dir: &Path` parameter — tests pass per-test tempdirs; production callers in `commands.rs` resolve `USERPROFILE` once and pass it through. After this, `--test-threads=1` is no longer needed for `settings_patcher` tests.

**Files:**
- Modify: `claude-multiplex/src-tauri/src/settings_patcher.rs`
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Update settings_patcher signatures to take `home_dir`**

Edit `claude-multiplex/src-tauri/src/settings_patcher.rs`:

Replace the existing `home_dir()` and `ensure_within_home` functions:

```rust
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
```

Update `install`/`verify`/`uninstall` signatures:

```rust
pub fn install(settings_path: &Path, helper_path: &Path, home_dir: &Path) -> Result<()> {
    ensure_within_home(settings_path, home_dir)?;
    // …rest unchanged…
}

pub fn uninstall(settings_path: &Path, home_dir: &Path) -> Result<()> {
    ensure_within_home(settings_path, home_dir)?;
    // …rest unchanged…
}

pub fn verify(settings_path: &Path, helper_path: &Path) -> Result<HookHealth> {
    // No home check — verify is read-only, used during health probes.
    // …rest unchanged…
}
```

- [ ] **Step 2: Update test helpers to pass tempdirs explicitly**

In `claude-multiplex/src-tauri/src/settings_patcher.rs`, replace the test module's `copy_fixture_to_tmp` and `write_to_tmp`:

```rust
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
```

Update each test body: pattern-match all three return values and pass `&home` to `install` / `uninstall`. Example for `empty_install_uninstall_round_trip`:

```rust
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
```

Apply the same pattern to `unrelated_hooks_left_alone`, `ours_present_install_is_idempotent`, `drifted_is_detected_and_repaired`, `malformed_json_returns_err`, and `target_outside_home_is_refused`. For `target_outside_home_is_refused`:

```rust
    #[test]
    fn target_outside_home_is_refused() {
        let (_dir, path, _home) = write_to_tmp("{}");
        let other = TempDir::new().unwrap();
        let other_home = other.path().to_path_buf();
        let result = install(&path, &helper_path(), &other_home);
        assert!(result.is_err(), "install should refuse path outside home");
    }
```

Remove the `// NOTE: These tests mutate the process-wide USERPROFILE env var…` comment block above the `mod tests` line.

- [ ] **Step 3: Update production callers in commands.rs**

Edit `claude-multiplex/src-tauri/src/commands.rs`:

```rust
fn settings_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE").map_err(|_| "USERPROFILE not set".to_string())?;
    Ok(Path::new(&home).join(".claude").join("settings.json"))
}

fn home_dir_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE").map_err(|_| "USERPROFILE not set".to_string())?;
    Ok(PathBuf::from(home))
}

#[tauri::command]
pub fn install_hooks(app: tauri::AppHandle) -> Result<(), String> {
    let s = settings_path()?;
    let h = helper_exe_path(&app)?;
    let home = home_dir_path()?;
    settings_patcher::install(&s, &h, &home).map_err(|e| format!("install: {e}"))
}

#[tauri::command]
pub fn uninstall_hooks() -> Result<(), String> {
    let s = settings_path()?;
    let home = home_dir_path()?;
    settings_patcher::uninstall(&s, &home).map_err(|e| format!("uninstall: {e}"))
}
```

(`verify_hooks` is unchanged — `verify` doesn't touch home_dir anymore.)

- [ ] **Step 4: Run settings_patcher tests without --test-threads=1**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib settings_patcher`

Expected: 6 passed (default thread count). No env-var mutations remain.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/settings_patcher.rs claude-multiplex/src-tauri/src/commands.rs
git commit -m "refactor(plan-2-carryover): pass home_dir explicitly to settings_patcher; remove process-env-var mutation in tests"
```

---

## Task 7: settings_patcher raw-pointer reborrow refactor (Plan 2 carryover #2)

**Why:** The `install` function uses an `as *mut serde_json::Map` cast and an `unsafe { &mut *hooks_obj }` reborrow to satisfy the borrow checker for a JSON-patch loop. Replace with `serde_json::Value::pointer_mut` + scoped borrows; eliminate the `unsafe` block. Behavior unchanged; verified by existing fixture tests.

**Files:**
- Modify: `claude-multiplex/src-tauri/src/settings_patcher.rs`

- [ ] **Step 1: Refactor install() to use pointer_mut**

Replace the body of `pub fn install` after the initial `value` parsing:

```rust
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
```

- [ ] **Step 2: Run settings_patcher tests to verify behavior unchanged**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib settings_patcher`

Expected: 6 passed (same as Task 6 baseline).

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/settings_patcher.rs
git commit -m "refactor(plan-2-carryover): replace raw-pointer reborrow in settings_patcher::install with pointer_mut"
```

---

## Task 8: hooks_health/verify_hooks consolidation (Plan 2 carryover #3)

**Why:** `commands::hooks_health` literally just calls `commands::verify_hooks`. Frontend uses only `hooks_health` (verified by `grep -r verify_hooks src/`). Remove `verify_hooks` to eliminate the redundant API surface.

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Inline verify_hooks into hooks_health and delete verify_hooks**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Delete the existing `verify_hooks` function (lines ~264-275). Replace `hooks_health` with:

```rust
#[tauri::command]
pub fn hooks_health(app: tauri::AppHandle) -> Result<String, String> {
    let s = settings_path()?;
    let h = helper_exe_path(&app)?;
    let result = settings_patcher::verify(&s, &h).map_err(|e| format!("verify: {e}"))?;
    Ok(match result {
        HookHealth::Healthy => "healthy".into(),
        HookHealth::Missing => "missing".into(),
        HookHealth::Drifted { .. } => "drifted".into(),
    })
}
```

- [ ] **Step 2: Remove verify_hooks from invoke_handler in lib.rs**

Edit `claude-multiplex/src-tauri/src/lib.rs`. Delete the `commands::verify_hooks,` line (~line 25) inside `tauri::generate_handler![…]`.

- [ ] **Step 3: Verify clean compile + tests still pass**

Run: `cd claude-multiplex && cargo test --workspace`

Expected: all existing tests pass; no references to `verify_hooks`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "refactor(plan-2-carryover): consolidate verify_hooks into hooks_health (single command)"
```

---

## Task 9: SessionRecord adds name + job + scrollback fields

**Files:**
- Modify: `claude-multiplex/src-tauri/src/state_store.rs`
- Modify: `claude-multiplex/src-tauri/tests/multi_session_pipeline.rs`
- Modify: `claude-multiplex/src-tauri/tests/lifecycle_pipeline.rs`
- Modify: `claude-multiplex/src-tauri/src/dispatch.rs` (test helper)
- Modify: `claude-multiplex/src-tauri/src/lifecycle.rs` (test helper)

- [ ] **Step 1: Update SessionRecord struct**

Edit `claude-multiplex/src-tauri/src/state_store.rs`:

```rust
use crate::job_object::JobHandle;
use crate::pty::PtySession;
use crate::scrollback::ScrollbackBuffer;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

// …now_ms, State, HookEvent, transition unchanged…

pub struct SessionRecord {
    pub state: State,
    pub last_event_at_ms: i64,
    pub claude_session_id: Option<String>,
    pub pty: PtySession,
    pub ready: Arc<AtomicBool>,
    pub job: JobHandle,
    pub scrollback: Arc<Mutex<ScrollbackBuffer>>,
    pub name: String,
}
```

- [ ] **Step 2: Update test placeholder helpers**

In `claude-multiplex/src-tauri/tests/multi_session_pipeline.rs`, update `insert_placeholder_session`:

```rust
fn insert_placeholder_session(store: &Store, session_id: &str) {
    use claude_multiplex_lib::job_object::JobHandle;
    use claude_multiplex_lib::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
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
            ready: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
            job: JobHandle::new().expect("job"),
            scrollback: std::sync::Arc::new(std::sync::Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP))),
            name: "placeholder".to_string(),
        },
    );
}
```

Apply the same field additions in `claude-multiplex/src-tauri/tests/lifecycle_pipeline.rs` and any other place that constructs `SessionRecord` directly. Search:

```bash
grep -rn "SessionRecord {" claude-multiplex/src-tauri/
```

Update every match. The `lifecycle.rs` test (`removal_timer_fires_and_calls_emit`) already constructs a SessionRecord — add the three new fields there too. The `dispatch.rs::tests::placeholder_record()` (created in Task 4) also needs updating:

```rust
    fn placeholder_record() -> SessionRecord {
        use crate::job_object::JobHandle;
        use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
        let (pty_session, _rx) = pty::spawn(
            "cmd.exe",
            &["/c", "timeout", "30"],
            ".",
            &[],
            80,
            24,
        )
        .expect("placeholder PTY");
        SessionRecord {
            state: State::Idle,
            last_event_at_ms: state_store::now_ms(),
            claude_session_id: None,
            pty: pty_session,
            ready: Arc::new(AtomicBool::new(true)),
            job: JobHandle::new().expect("job"),
            scrollback: Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP))),
            name: "placeholder".to_string(),
        }
    }
```

- [ ] **Step 3: Verify all existing tests still pass**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass (no behavior change yet — fields are added but not used).

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/state_store.rs claude-multiplex/src-tauri/tests/ claude-multiplex/src-tauri/src/dispatch.rs claude-multiplex/src-tauri/src/lifecycle.rs
git commit -m "feat(plan-4): add name/job/scrollback fields to SessionRecord"
```

---

## Task 10: pty::spawn returns JobHandle; pump pushes to scrollback

**Files:**
- Modify: `claude-multiplex/src-tauri/src/pty.rs`
- Modify: `claude-multiplex/src-tauri/src/commands.rs::spawn_pty`
- Modify: test placeholders that call `pty::spawn` (drop the new third tuple element with `_`)

- [ ] **Step 1: Modify pty::spawn to return JobHandle and accept scrollback**

Edit `claude-multiplex/src-tauri/src/pty.rs`. Update `spawn`:

```rust
use crate::job_object::JobHandle;
use crate::scrollback::ScrollbackBuffer;

pub fn spawn(
    cmd: &str,
    args: &[&str],
    cwd: &str,
    env: &[(String, String)],
    cols: u16,
    rows: u16,
    scrollback: Arc<Mutex<ScrollbackBuffer>>,
) -> Result<(PtySession, Receiver<Vec<u8>>, JobHandle)> {
    let pty_system = native_pty_system();
    let pair = pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })?;

    let mut command = CommandBuilder::new(cmd);
    for a in args {
        command.arg(a);
    }
    if !cwd.is_empty() {
        command.cwd(cwd);
    }
    for (k, v) in env {
        command.env(k, v);
    }

    let child = pair.slave.spawn_command(command)?;
    drop(pair.slave);

    let pid = child
        .process_id()
        .ok_or_else(|| anyhow::anyhow!("could not get PTY child PID"))?;
    let job = JobHandle::new()?;
    job.assign_pid(pid)?;

    let writer = pair.master.take_writer()?;
    let mut reader = pair.master.try_clone_reader()?;
    let master_box = pair.master;

    let (tx, rx) = channel::<Vec<u8>>();
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = buf[..n].to_vec();
                    // Capture into scrollback BEFORE the channel send so a slow
                    // receiver (or one that drops the channel) doesn't lose the
                    // bytes from the snapshot history.
                    if let Ok(mut sb) = scrollback.lock() {
                        sb.push(&chunk);
                    }
                    if tx.send(chunk).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    Ok((
        PtySession {
            master: Arc::new(Mutex::new(master_box)),
            writer: Arc::new(Mutex::new(writer)),
            child: Arc::new(Mutex::new(child)),
        },
        rx,
        job,
    ))
}
```

- [ ] **Step 2: Update commands::spawn_pty to thread JobHandle and scrollback through**

Edit `claude-multiplex/src-tauri/src/commands.rs`, replacing the body of `spawn_pty` (focus on the changed sections — the rest stays the same):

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
    use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
    use std::sync::Mutex;

    let args_ref: Vec<&str> = args.iter().map(|s| s.as_str()).collect();

    let session_id = Uuid::new_v4().to_string();
    let mut env_with_id: Vec<(String, String)> = env.clone();
    env_with_id.push(("CLAUDE_MULTIPLEX_SESSION_ID".to_string(), session_id.clone()));

    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let (session, rx, job) = pty::spawn(&cmd, &args_ref, &cwd, &env_with_id, cols, rows, scrollback.clone())
        .map_err(|e| format!("spawn failed: {e}"))?;

    let spawn_ts = state_store::now_ms();
    let ready_flag = Arc::new(AtomicBool::new(false));
    let session_name = cwd_basename(&cwd);

    state
        .sessions
        .lock()
        .map_err(|e| format!("lock failed: {e}"))?
        .insert(
            session_id.clone(),
            SessionRecord {
                state: State::Spawning,
                last_event_at_ms: spawn_ts,
                claude_session_id: None,
                pty: session,
                ready: ready_flag.clone(),
                job,
                scrollback: scrollback.clone(),
                name: session_name.clone(),
            },
        );

    let info = SessionInfo {
        session_id: session_id.clone(),
        name: session_name,
        state: State::Spawning,
        claude_session_id: None,
        last_event_at_ms: spawn_ts,
    };
    if let Err(e) = app.emit("session:added", &info) {
        tracing::warn!(error = ?e, session_id = %session_id, "session:added emit failed");
    }

    // …existing thread::spawn emitter block stays unchanged for now;
    // it'll be cleaned up in Task 11 (eprintln→tracing) and Task 14 (dispatch refactor).
    let app_clone = app.clone();
    let session_id_for_thread = session_id.clone();
    let store_for_thread: Arc<Store> = state.inner().clone();
    let removed_emit_for_thread: RemovedEmit = removed_emit.inner().clone();
    let pty_data_topic = format!("pty:data:{}", session_id_for_thread);
    let pty_exit_topic = format!("pty:exit:{}", session_id_for_thread);
    let ready_for_thread = ready_flag.clone();

    thread::spawn(move || {
        // existing emitter body — no changes here in Task 10.
        // (replaced in Task 14 to use dispatch_event.)
        // …
    });

    Ok(session_id)
}
```

Keep the existing emitter thread body (with the `eprintln!` lines) as-is for now — Task 11 swaps `eprintln!` for `tracing!`, and Task 14 refactors the dispatch block. Plan 4 changes are layered to keep each commit small.

- [ ] **Step 3: Update test callers of pty::spawn**

Search for `pty::spawn` callers and update each to pass a fresh scrollback and consume the new tuple:

```bash
grep -rn "pty::spawn(" claude-multiplex/src-tauri/
```

Existing callers:
- `claude-multiplex/src-tauri/src/lifecycle.rs::tests::removal_timer_fires_and_calls_emit`
- `claude-multiplex/src-tauri/src/dispatch.rs::tests::placeholder_record`
- `claude-multiplex/src-tauri/tests/multi_session_pipeline.rs::insert_placeholder_session`
- `claude-multiplex/src-tauri/tests/lifecycle_pipeline.rs` (search for it)

Update each call site:

```rust
let scrollback = std::sync::Arc::new(std::sync::Mutex::new(
    claude_multiplex_lib::scrollback::ScrollbackBuffer::new(claude_multiplex_lib::scrollback::DEFAULT_CAP)
));
let (pty_session, _rx, _job) = pty::spawn(
    "cmd.exe",
    &["/c", "timeout", "30"],
    ".",
    &[],
    80,
    24,
    scrollback.clone(),
)
.expect("spawn placeholder PTY");
```

For library callers in `dispatch.rs` and `lifecycle.rs` use `crate::scrollback::…` instead of `claude_multiplex_lib::scrollback::…`.

When constructing the SessionRecord in tests, reuse the `scrollback` and pass `_job` back (rename to `job`) so SessionRecord receives both:

```rust
let job = JobHandle::new().expect("job");
let (pty_session, _rx, _pty_job) = pty::spawn(/* ... */, scrollback.clone()).expect("…");
// Discard the per-spawn job here and use the manually-built one — placeholder
// SessionRecords don't have a real spawned process to assign.
```

Or keep the spawn-returned job for tests that need the real PID:

```rust
let (pty_session, _rx, job) = pty::spawn(/*...*/, scrollback.clone()).expect("…");
```

- [ ] **Step 4: Verify tests still pass**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/pty.rs claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lifecycle.rs claude-multiplex/src-tauri/src/dispatch.rs claude-multiplex/src-tauri/tests/
git commit -m "feat(plan-4): pty::spawn returns JobHandle and pushes bytes to scrollback in pump thread"
```

---

## Task 11: tracing_init in lib.rs + eprintln! → tracing

**Files:**
- Modify: `claude-multiplex/src-tauri/src/lib.rs`
- Modify: `claude-multiplex/src-tauri/src/hook_server.rs`
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Wire tracing_init into lib.rs setup**

Edit `claude-multiplex/src-tauri/src/lib.rs` `setup` callback. Replace the existing setup body:

```rust
        .setup(|app| {
            // Initialize tracing first so subsequent setup work logs through it.
            let guard = match crate::tracing_init::init() {
                Ok(g) => g,
                Err(e) => {
                    eprintln!("[setup] tracing_init failed: {e:?} — continuing without log file");
                    // Construct a minimal stderr-only fallback subscriber so
                    // tracing macros still produce output.
                    tracing_subscriber::fmt::try_init().ok();
                    return Ok(());
                }
            };
            app.manage(crate::tracing_init::HeldGuard(guard));

            tracing::info!("setup: tracing subscriber initialized");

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

            let removed_emit_handle = app_handle.clone();
            let removed_emit: lifecycle::RemovedEmit = Arc::new(move |session_id: &str| {
                let payload = serde_json::json!({ "session_id": session_id });
                if let Err(e) = removed_emit_handle.emit("session:removed", &payload) {
                    tracing::warn!(error = ?e, session_id = %session_id, "session:removed emit failed");
                }
            });
            let removed_emit_for_server = removed_emit.clone();
            app.manage(removed_emit);

            tracing::info!("setup: spawning hook_server::start task");
            tauri::async_runtime::spawn(async move {
                tracing::info!("hook_server::start task entering");
                match hook_server::start(store_arc, emit, removed_emit_for_server).await {
                    Ok(handle) => tracing::info!(port = handle.port, "hook_server started"),
                    Err(e) => tracing::error!(error = ?e, "hook_server FAILED to start"),
                }
            });

            Ok(())
        })
```

- [ ] **Step 2: Add HeldGuard newtype to tracing_init.rs**

Append to `claude-multiplex/src-tauri/src/tracing_init.rs`:

```rust
/// Newtype wrapper so we can `app.manage(HeldGuard(guard))` — Tauri's manage
/// requires the type to implement `Send + Sync + 'static`, which the bare
/// WorkerGuard does, but newtype-wrapping keeps the type alias intentional
/// and lets us add Drop logging later if needed.
pub struct HeldGuard(pub WorkerGuard);
```

- [ ] **Step 3: Replace eprintln! in hook_server.rs**

Edit `claude-multiplex/src-tauri/src/hook_server.rs`. Replace each `eprintln!`:

```rust
// line ~58
tracing::info!(port, "hook_server bound 127.0.0.1");
// line ~61-64
tracing::info!(port, token_len = token.len(), "wrote runtime.json");
// line ~78
tracing::info!("axum::serve task starting");
// line ~80
tracing::error!(error = ?e, "hook_server CRASHED");
// line ~82
tracing::info!("axum::serve task ended");
// line ~85
tracing::info!("start() returning Ok");
// line ~119-122
tracing::info!(event = %payload.event, session = %payload.session_id, claude_session = ?payload.claude_session_id, "hook received");
// line ~125
tracing::warn!(event = %payload.event, "rejected: unknown event");
// line ~131
tracing::warn!(session = %payload.session_id, "dropped: unknown session_id");
// line ~137
tracing::info!(prev = ?prev_state, event = ?event, new = ?new_state, "transition");
```

- [ ] **Step 4: Replace eprintln! in commands.rs**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Replace each `eprintln!`:

- spawn_pty emitter thread (`[pty]` lines): `tracing::info!(session = %session_id_for_thread, "emitter thread start (waiting for frontend ready)")`, etc.
- mark_interrupt: `tracing::info!(session = %session_id, "mark_interrupt")` and warn on unknown.
- mark_session_ready: `tracing::info!(session = %session_id, "mark_session_ready")`.

Concretely, replace this block in spawn_pty's thread::spawn body:

```rust
    thread::spawn(move || {
        tracing::info!(session = %session_id_for_thread, "emitter thread start (waiting for frontend ready)");
        while !ready_for_thread.load(Ordering::Acquire) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        tracing::info!(session = %session_id_for_thread, "emitter thread frontend-ready, beginning byte pump");

        let mut total_bytes: usize = 0;
        let mut chunks: usize = 0;
        while let Ok(chunk) = rx.recv() {
            chunks += 1;
            total_bytes += chunk.len();
            if chunks <= 3 || chunks.is_power_of_two() {
                tracing::debug!(
                    session = %session_id_for_thread,
                    chunk = chunks,
                    bytes = chunk.len(),
                    total = total_bytes,
                    "emitter chunk"
                );
            }
            let _ = app_clone.emit(&pty_data_topic, &chunk);
        }

        tracing::info!(
            session = %session_id_for_thread,
            total_bytes,
            chunks,
            "emitter thread EOF"
        );
        // …rest of body unchanged for Task 11; Task 14 will refactor it…
    });
```

And in mark_interrupt:

```rust
#[tauri::command]
pub fn mark_interrupt(
    app: AppHandle,
    state: tauri::State<'_, Arc<Store>>,
    session_id: String,
) -> Result<(), String> {
    tracing::info!(session = %session_id, "mark_interrupt");
    let mut sessions = state.sessions.lock().map_err(|e| format!("lock: {e}"))?;
    let Some(record) = sessions.get_mut(&session_id) else {
        tracing::warn!(session = %session_id, "mark_interrupt dropped: unknown session_id");
        return Err(format!("unknown session_id: {session_id}"));
    };
    let prev_state = record.state;
    let new_state = state_store::transition(record.state, HookEvent::UserInterrupt);
    record.state = new_state;
    record.last_event_at_ms = state_store::now_ms();
    tracing::info!(session = %session_id, prev = ?prev_state, new = ?new_state, "mark_interrupt transition");

    let change = StateChange {
        session_id: session_id.clone(),
        state: new_state,
        claude_session_id: record.claude_session_id.clone(),
    };
    drop(sessions);

    let event_name = format!("session:state:{}", session_id);
    if let Err(e) = app.emit(&event_name, &change) {
        tracing::warn!(error = ?e, event = %event_name, "emit failed");
    }
    Ok(())
}
```

And in mark_session_ready:

```rust
#[tauri::command]
pub fn mark_session_ready(
    state: tauri::State<'_, Arc<Store>>,
    session_id: String,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    if let Some(record) = sessions.get(&session_id) {
        record.ready.store(true, Ordering::Release);
        tracing::info!(session = %session_id, "mark_session_ready");
    } else {
        return Err(format!("unknown session_id: {session_id}"));
    }
    Ok(())
}
```

- [ ] **Step 5: Verify zero `eprintln!` calls remain**

Run:

```bash
grep -rn "eprintln!" claude-multiplex/src-tauri/src/
```

Expected: zero matches outside test code.

- [ ] **Step 6: Run tests + launch dev to verify the log file appears**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass. Then launch `npm run tauri dev` briefly and check that `%LOCALAPPDATA%\ClaudeMultiplex\logs\claude-multiplex.log.YYYY-MM-DD` exists.

- [ ] **Step 7: Commit**

```bash
git add claude-multiplex/src-tauri/src/
git commit -m "refactor(plan-4): replace eprintln! with tracing; init tracing-subscriber on app startup"
```

---

## Task 12: list_sessions returns name; resets ready flag on rehydrate

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Update list_sessions**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Replace `list_sessions`:

```rust
#[tauri::command]
pub fn list_sessions(state: tauri::State<'_, Arc<Store>>) -> Result<Vec<SessionInfo>, String> {
    let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let mut infos: Vec<SessionInfo> = sessions
        .iter_mut()
        .map(|(session_id, record)| {
            // Webview reload — frontend listeners are gone. Reset ready flag
            // so the emitter thread spin-waits until the new frontend
            // re-subscribes via mark_session_ready post-hydrate.
            record.ready.store(false, std::sync::atomic::Ordering::Release);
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

Delete the now-unused `short_session_id` fn (was the Plan 3 fallback when name wasn't stored).

- [ ] **Step 2: Verify tests still pass**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs
git commit -m "feat(plan-4): list_sessions returns SessionRecord.name and resets ready flag for hydrate handshake"
```

---

## Task 13: hook_server uses dispatch::dispatch_event

**Files:**
- Modify: `claude-multiplex/src-tauri/src/hook_server.rs`

- [ ] **Step 1: Refactor handle_hook to call dispatch_event**

Edit `claude-multiplex/src-tauri/src/hook_server.rs`. Wrap the `Arc<Store>` access (today the `state.store` is already an `Arc<Store>` per the existing code), then call `dispatch::dispatch_event`:

```rust
async fn handle_hook(
    AxumState(state): AxumState<ServerState>,
    headers: HeaderMap,
    Json(payload): Json<HookPayload>,
) -> StatusCode {
    if !valid_token(&headers, &state.token) {
        tracing::warn!("hook rejected: invalid bearer token");
        return StatusCode::UNAUTHORIZED;
    }

    tracing::info!(
        event = %payload.event,
        session = %payload.session_id,
        claude_session = ?payload.claude_session_id,
        "hook received"
    );

    let Some(event) = parse_event(&payload.event) else {
        tracing::warn!(event = %payload.event, "rejected: unknown event");
        return StatusCode::BAD_REQUEST;
    };

    let result = crate::dispatch::dispatch_event(
        &state.store,
        &payload.session_id,
        event,
        payload.claude_session_id.clone(),
        &state.emit,
        &state.removed_emit,
    );

    match result {
        Some(_change) => StatusCode::OK,
        None => {
            tracing::warn!(session = %payload.session_id, "hook dropped: unknown session_id");
            // 200 so helper doesn't retry / surface to user
            StatusCode::OK
        }
    }
}
```

- [ ] **Step 2: Run hook_pipeline + multi_session_pipeline integration tests**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --test hook_pipeline --test multi_session_pipeline -- --test-threads=1`

Expected: all tests pass — behavior is identical, just refactored.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/hook_server.rs
git commit -m "refactor(plan-4): hook_server::handle_hook uses dispatch::dispatch_event"
```

---

## Task 14: commands::pty_kill uses job.terminate() + dispatch refactor for mark_interrupt

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Refactor pty_kill to use JobHandle.terminate() and dispatch_event**

Edit `claude-multiplex/src-tauri/src/commands.rs`. Replace `pty_kill`:

```rust
#[tauri::command]
pub fn pty_kill(
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    emit: tauri::State<'_, hook_server::EmitFn>,
    session_id: String,
) -> Result<(), String> {
    // 1. Terminate the entire process tree atomically. JobHandle.terminate()
    //    fires TerminateJobObject(handle, 1) — no manual TerminateProcess walk.
    {
        let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
        let Some(record) = sessions.get(&session_id) else {
            return Err(format!("unknown session_id: {session_id}"));
        };
        record
            .job
            .terminate()
            .map_err(|e| format!("kill failed: {e}"))?;
    }

    // 2. Dispatch SessionEnd through the state machine — emits state change,
    //    schedules 3-second removal. dispatch_event handles all three.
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

- [ ] **Step 2: Refactor mark_interrupt to use dispatch_event**

```rust
#[tauri::command]
pub fn mark_interrupt(
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    emit: tauri::State<'_, hook_server::EmitFn>,
    session_id: String,
) -> Result<(), String> {
    tracing::info!(session = %session_id, "mark_interrupt");
    let result = crate::dispatch::dispatch_event(
        state.inner(),
        &session_id,
        HookEvent::UserInterrupt,
        None,
        emit.inner(),
        removed_emit.inner(),
    );
    if result.is_none() {
        return Err(format!("unknown session_id: {session_id}"));
    }
    Ok(())
}
```

Both commands now require `tauri::State<'_, hook_server::EmitFn>` — the EmitFn must be managed in `lib.rs::setup`. Add it there:

In `claude-multiplex/src-tauri/src/lib.rs::setup`, after the `let emit: hook_server::EmitFn = Arc::new(...)` line, add:

```rust
            app.manage(emit.clone());
```

- [ ] **Step 3: Refactor spawn_pty's emitter thread to use dispatch_event**

Edit `claude-multiplex/src-tauri/src/commands.rs::spawn_pty`. Replace the emitter thread's "Step 3-4" block (capture exit code → manual lock + transition + emit + schedule_removal) with a single `dispatch_event` call. Keep step 1 (byte pump) and step 2 (`pty:exit` emit):

Replace the body of `thread::spawn(move || { ... })` with:

```rust
    thread::spawn(move || {
        tracing::info!(session = %session_id_for_thread, "emitter thread start (waiting for frontend ready)");
        while !ready_for_thread.load(Ordering::Acquire) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        tracing::info!(session = %session_id_for_thread, "emitter thread frontend-ready, beginning byte pump");

        let mut total_bytes: usize = 0;
        let mut chunks: usize = 0;
        while let Ok(chunk) = rx.recv() {
            chunks += 1;
            total_bytes += chunk.len();
            if chunks <= 3 || chunks.is_power_of_two() {
                tracing::debug!(
                    session = %session_id_for_thread,
                    chunk = chunks,
                    bytes = chunk.len(),
                    total = total_bytes,
                    "emitter chunk"
                );
            }
            let _ = app_clone.emit(&pty_data_topic, &chunk);
        }

        tracing::info!(
            session = %session_id_for_thread,
            total_bytes,
            chunks,
            "emitter thread EOF"
        );

        let _ = app_clone.emit(&pty_exit_topic, ());

        // Capture exit code, then dispatch through state machine.
        let exit_code = {
            let sessions = match store_for_thread.sessions.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            sessions
                .get(&session_id_for_thread)
                .and_then(|record| record.pty.wait_exit_code())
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
```

This requires capturing `EmitFn` in spawn_pty. Add at the top of spawn_pty (with the other captures):

```rust
    let emit_for_thread: hook_server::EmitFn = app
        .state::<hook_server::EmitFn>()
        .inner()
        .clone();
```

- [ ] **Step 4: Verify all tests still pass**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass; the dispatch refactor is behavior-equivalent.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "refactor(plan-4): pty_kill via JobHandle.terminate(); commands use dispatch_event"
```

---

## Task 15: get_scrollback Tauri command

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`
- Create: `claude-multiplex/src-tauri/tests/scrollback_hydrate.rs`

- [ ] **Step 1: Write the failing integration test**

Create `claude-multiplex/src-tauri/tests/scrollback_hydrate.rs`:

```rust
//! Integration test for the scrollback ring buffer + get_scrollback command.
//! Spawns `cmd /c echo HELLO` via the real PTY pipeline, waits for emit,
//! then asserts get_scrollback's snapshot contains "HELLO".

#![cfg(target_os = "windows")]

use claude_multiplex_lib::pty;
use claude_multiplex_lib::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[test]
fn scrollback_captures_pty_output() {
    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let (_session, rx, _job) = pty::spawn(
        "cmd.exe",
        &["/c", "echo", "HELLO"],
        ".",
        &[],
        80,
        24,
        scrollback.clone(),
    )
    .expect("spawn");

    // Drain the channel — pump thread is also writing to scrollback.
    let mut total = Vec::new();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while std::time::Instant::now() < deadline {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(chunk) => total.extend(chunk),
            Err(_) => break,
        }
    }

    let snapshot = scrollback.lock().unwrap().snapshot();
    let snap_str = String::from_utf8_lossy(&snapshot);
    assert!(snap_str.contains("HELLO"), "snapshot missing HELLO: {:?}", snap_str);
}
```

- [ ] **Step 2: Run the test to verify it passes (Tasks 9-10 already wired scrollback into pty::spawn)**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --test scrollback_hydrate`

Expected: PASS.

- [ ] **Step 3: Add the get_scrollback Tauri command**

Append to `claude-multiplex/src-tauri/src/commands.rs`:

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
    let scrollback = record
        .scrollback
        .lock()
        .map_err(|e| format!("scrollback lock: {e}"))?;
    Ok(scrollback.snapshot())
}
```

- [ ] **Step 4: Register get_scrollback in lib.rs**

Edit `claude-multiplex/src-tauri/src/lib.rs`. Add `commands::get_scrollback,` to the `tauri::generate_handler![…]` list.

- [ ] **Step 5: Verify test + workspace builds**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs claude-multiplex/src-tauri/tests/scrollback_hydrate.rs
git commit -m "feat(plan-4): get_scrollback Tauri command + integration test"
```

---

## Task 16: sidebar.ts in-place row updates

**Files:**
- Modify: `claude-multiplex/src/sidebar.ts`
- Modify: `claude-multiplex/src/sessions.ts`
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Refactor sidebar.ts to in-place updates**

Replace the entire contents of `claude-multiplex/src/sidebar.ts`:

```ts
import { getAllSessions, getActiveSessionId, setActiveSession, type SessionEntry } from "./sessions";

const STATE_TITLES: Record<string, string> = {
  spawning: "starting",
  idle: "idle",
  processing: "processing",
  waiting: "waiting",
  attention: "needs input",
  closed: "closed",
  error: "exited with error",
};

const rowEls = new Map<string, HTMLElement>();

function buildRow(session: SessionEntry): HTMLElement {
  const row = document.createElement("div");
  row.className = "session-row";
  row.dataset.sessionId = session.sessionId;
  // Unique-per-creation token so tests can verify row identity is preserved
  // across state changes (in-place update vs full repaint).
  row.dataset.uniq = crypto.randomUUID();
  row.addEventListener("click", () => setActiveSession(session.sessionId));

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

  row.appendChild(line1);

  const statusText = document.createElement("div");
  statusText.className = "row-status-text";
  statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;
  row.appendChild(statusText);

  return row;
}

function applyState(row: HTMLElement, session: SessionEntry, active: string | null) {
  const dot = row.querySelector(".row-dot")!;
  dot.className = `row-dot state-${session.lastState}`;

  const statusText = row.querySelector(".row-status-text")!;
  statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;

  const time = row.querySelector(".row-time")!;
  time.textContent = formatTimeSince(Date.now() - session.lastEventAtMs);

  if (session.sessionId === active) row.classList.add("active");
  else row.classList.remove("active");

  if (session.lastState === "closed" || session.lastState === "error") {
    requestAnimationFrame(() => row.classList.add("fading"));
  }
}

export function addSessionRow(session: SessionEntry): void {
  const list = document.getElementById("session-list");
  if (!list) return;
  const row = buildRow(session);
  rowEls.set(session.sessionId, row);
  list.appendChild(row);
  applyState(row, session, getActiveSessionId());
}

export function updateSessionRow(session: SessionEntry): void {
  const row = rowEls.get(session.sessionId);
  if (!row) return;
  applyState(row, session, getActiveSessionId());
}

export function removeSessionRow(sessionId: string): void {
  const row = rowEls.get(sessionId);
  if (!row) return;
  row.remove();
  rowEls.delete(sessionId);
}

export function refreshActiveHighlight(): void {
  // After setActiveSession, the two affected rows need their .active class updated.
  const active = getActiveSessionId();
  for (const [id, row] of rowEls) {
    if (id === active) row.classList.add("active");
    else row.classList.remove("active");
  }
}

export function tickTimes(): void {
  // Periodic refresh of the "12s ago" labels — touches only the .row-time text.
  const now = Date.now();
  for (const session of getAllSessions()) {
    const row = rowEls.get(session.sessionId);
    if (!row) continue;
    const time = row.querySelector(".row-time")!;
    time.textContent = formatTimeSince(now - session.lastEventAtMs);
  }
}

export function hydrateSidebar(): void {
  const list = document.getElementById("session-list");
  if (!list) return;
  list.innerHTML = "";
  rowEls.clear();
  for (const session of getAllSessions()) {
    addSessionRow(session);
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

- [ ] **Step 2: Update sessions.ts to call new sidebar API instead of onChange()**

Edit `claude-multiplex/src/sessions.ts`. Replace the existing `setOnChange` mechanism (which triggers full repaint) with explicit row-level calls.

Replace the change-callback declaration with sidebar imports:

```ts
import {
  addSessionRow,
  updateSessionRow,
  removeSessionRow,
  refreshActiveHighlight,
} from "./sidebar";
```

Delete the `let onChange: () => void = () => {};` declaration and the `setOnChange` export.

In `addSession`: insert `addSessionRow(entry);` immediately after `sessions.set(payload.session_id, entry);` (so the row appears in the DOM before the `mark_session_ready` invoke). Remove the trailing `onChange();` at the end of the function (the work it was doing — full repaint — is replaced by the explicit `addSessionRow` + the `setActiveSession`-triggered `refreshActiveHighlight`).

In the `session:state` listener inside `addSession`, replace `onChange();` with `updateSessionRow(entry);`:

```ts
  const unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${payload.session_id}`,
    e => {
      console.log("[session:state]", payload.session_id, e.payload);
      const entry = sessions.get(payload.session_id);
      if (!entry) return;
      entry.lastState = e.payload.state;
      entry.claudeSessionId = e.payload.claude_session_id;
      entry.lastEventAtMs = Date.now();
      updateSessionRow(entry);
    },
  );
```

In `setActiveSession`, replace the trailing `onChange();` with `refreshActiveHighlight();`.

In `removeSession`: insert `removeSessionRow(sessionId);` immediately after `sessions.delete(sessionId);`. Then delete the `else { onChange(); }` branch entirely — `removeSessionRow` already removed the DOM row, and the active-fallback path's `setActiveSession` triggers `refreshActiveHighlight` for the survivor swap. The branch becomes:

```ts
  if (activeSessionId === sessionId) {
    const survivors = getAllSessions();
    setActiveSession(survivors.length > 0 ? survivors[0].sessionId : null);
  }
```

- [ ] **Step 3: Update main.ts to call hydrateSidebar + tickTimes**

Edit `claude-multiplex/src/main.ts`. Replace `import { renderSidebar } from "./sidebar";` with:

```ts
import { hydrateSidebar, tickTimes } from "./sidebar";
```

Delete the `setOnChange(() => renderSidebar());` line.

After `await hydrateFromBackend(panes);`, add:

```ts
  hydrateSidebar();
```

Replace `setInterval(renderSidebar, 10_000);` with `setInterval(tickTimes, 10_000);`.

- [ ] **Step 4: Run tsc --noEmit**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/sidebar.ts claude-multiplex/src/sessions.ts claude-multiplex/src/main.ts
git commit -m "refactor(plan-4): sidebar.ts in-place row updates (Map<id, HTMLElement>)"
```

---

## Task 17: sessions.ts hydrate flow with get_scrollback

**Files:**
- Modify: `claude-multiplex/src/sessions.ts`

- [ ] **Step 1: Insert get_scrollback into addSession before listener subscription**

Edit `claude-multiplex/src/sessions.ts::addSession`. Find the section that subscribes per-session listeners (`const unlistenData = await listen<number[]>(...)`). Before that block, insert the scrollback hydrate:

```ts
  // Hydrate from backend scrollback BEFORE subscribing to pty:data so:
  //  - snapshot bytes are written into xterm first (correct visual order)
  //  - then we listen so any new chunks appear after the snapshot
  //  - then we mark_session_ready so the emitter thread starts pumping
  // This mirrors the spawn-time race fix from Plan 3 (mark_session_ready
  // gates the backend pump until listeners are wired).
  try {
    const snapshot: number[] = await invoke("get_scrollback", { sessionId: payload.session_id });
    if (snapshot.length > 0) {
      termHandle.term.write(new Uint8Array(snapshot));
    }
  } catch (e) {
    console.warn("get_scrollback failed:", e);
  }

  // Subscribe per-session listeners.
  const unlistenData = await listen<number[]>(
    /* …existing body… */
  );
```

- [ ] **Step 2: Run tsc --noEmit**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/sessions.ts
git commit -m "feat(plan-4): hydrate xterm from get_scrollback before listener subscription"
```

---

## Task 18: styles.css color contrast tweak

**Files:**
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Increase saturation gap between idle and waiting dots**

Edit `claude-multiplex/src/styles.css`. Find the `.row-dot.state-*` block (~line 121). Replace:

```css
.row-dot.state-idle       { background: #3a3; }
.row-dot.state-waiting    { background: #3f3; }
```

with:

```css
.row-dot.state-idle       { background: #2a7d2a; }
.row-dot.state-waiting    { background: #5fff5f; }
```

(Idle: muted forest-green = "stable, not currently doing anything". Waiting: bright lime = "ready for input, look at me".)

- [ ] **Step 2: Commit**

```bash
git add claude-multiplex/src/styles.css
git commit -m "style(plan-2-carryover): increase contrast between idle (#2a7d2a) and waiting (#5fff5f) dots"
```

---

## Task 19: scrollback-rehydrate.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts`

- [ ] **Step 1: Write the E2E spec**

Create `claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("scrollback rehydrate after WebView reload", () => {
  it("xterm content survives Ctrl+R reload via get_scrollback", async () => {
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 15000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    // Spawn a session that emits a known marker then sleeps.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c echo HYDRATE_MARKER & timeout 60");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    // Wait for the marker to land in the xterm. The viewport renders
    // <span> nodes per char; check the active pane's textContent.
    await browser.waitUntil(
      async () => {
        const active = await $(".pane[style*='display: block']");
        if (!(await active.isExisting())) return false;
        const text = await active.getText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER in xterm pre-reload" },
    );

    // Reload the WebView. The Rust backend stays alive — scrollback is in-memory there.
    await browser.refresh();
    await wait(2000);

    // After reload, the active pane's xterm should be re-populated from get_scrollback.
    await browser.waitUntil(
      async () => {
        const active = await $(".pane[style*='display: block']");
        if (!(await active.isExisting())) return false;
        const text = await active.getText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER restored after reload" },
    );
  });
});
```

- [ ] **Step 2: Run E2E**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/scrollback-rehydrate.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts
git commit -m "test(plan-4): e2e — scrollback survives WebView reload via get_scrollback"
```

---

## Task 20: process-tree-kill.e2e.ts + lifecycle.e2e amendment

**Files:**
- Create: `claude-multiplex/e2e/specs/process-tree-kill.e2e.ts`
- Modify: `claude-multiplex/e2e/specs/lifecycle.e2e.ts`

- [ ] **Step 1: Write the new process-tree-kill spec**

Create `claude-multiplex/e2e/specs/process-tree-kill.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { execSync } from "node:child_process";

describe("Job Object kills entire process tree on Kill button", () => {
  it("descendant cmd.exe processes are gone after Kill", async () => {
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 15000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    // Marker so we can identify this test's children in tasklist.
    const marker = `PLAN4_TEST_${Date.now()}`;

    // Spawn cmd that has a grandchild — `start /b` launches a detached cmd.exe
    // whose tree only Job Objects can kill. Title the windows with our marker
    // so we can find them in tasklist.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue(`/c title ${marker} & start /b cmd /c "title ${marker}_child & timeout 120" & timeout 120`);
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    // Wait for the row to appear and give the child time to start.
    await $(".session-row").waitForExist({ timeout: 10000 });
    await wait(1500);

    // Check that at least one cmd.exe process with our marker exists.
    function findChildren(): string[] {
      const out = execSync('tasklist /v /fo csv /fi "imagename eq cmd.exe"', { encoding: "utf8" });
      return out
        .split(/\r?\n/)
        .filter(line => line.includes(marker))
        .map(line => line.split('","')[1]?.replace(/"/g, "") ?? "");
    }
    const before = findChildren();
    expect(before.length).to.be.greaterThan(0, "expected at least one tagged cmd.exe child");

    // Kill the session. JobHandle.terminate() should kill the entire tree.
    await $("#kill").click();

    // Wait long enough for kill + Windows process teardown.
    await wait(2000);

    const after = findChildren();
    expect(after.length).to.equal(0, `expected zero tagged cmd.exe orphans, got ${after}`);
  });
});
```

- [ ] **Step 2: Amend lifecycle.e2e.ts to assert no orphans after kill**

Edit `claude-multiplex/e2e/specs/lifecycle.e2e.ts`. After the existing assertions inside the `it()` block, append:

```ts
    // Plan 4: also verify Job Object killed the entire tree — no orphan cmd.exe
    // matching the `timeout 60` started earlier.
    const { execSync } = await import("node:child_process");
    const out = execSync('tasklist /v /fo csv /fi "imagename eq cmd.exe"', { encoding: "utf8" });
    const orphans = out
      .split(/\r?\n/)
      .filter(line => line.includes("timeout") && line.includes("60"));
    expect(orphans.length, `unexpected orphan cmd.exe processes: ${orphans}`).to.equal(0);
```

(This assertion is best-effort — other tests in the same harness might leave stragglers; keep an eye on flakiness in Step 4.)

- [ ] **Step 3: Run both specs**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/process-tree-kill.e2e.ts ./specs/lifecycle.e2e.ts`

Expected: 2/2 pass.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/e2e/specs/process-tree-kill.e2e.ts claude-multiplex/e2e/specs/lifecycle.e2e.ts
git commit -m "test(plan-4): e2e — Job Objects kill entire process tree (new spec + lifecycle amendment)"
```

---

## Task 21: row-identity.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/row-identity.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/row-identity.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("sidebar row identity preserved across state changes", () => {
  it("row's data-uniq is unchanged after state change on a different row", async () => {
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 15000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    // Spawn two sessions.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c timeout 60");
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
    const uniqB = await rows[1].getAttribute("data-uniq");
    expect(uniqB).to.be.a("string").and.match(/[0-9a-f-]{36}/i);

    // Trigger a state change on session A by clicking it (active-highlight swap).
    await rows[0].click();
    await wait(500);

    // Session B's row should still be present with the same data-uniq —
    // proving in-place update rather than full repaint.
    const rowsAfter = await $$(".session-row");
    expect(rowsAfter.length).to.equal(2);

    const refreshedB = await $(`.session-row[data-session-id="${idB}"]`);
    const uniqB2 = await refreshedB.getAttribute("data-uniq");
    expect(uniqB2).to.equal(uniqB, "row B's data-uniq should be unchanged after click on row A");
  });
});
```

- [ ] **Step 2: Run E2E**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/row-identity.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/row-identity.e2e.ts
git commit -m "test(plan-4): e2e — sidebar row DOM identity preserved across state changes"
```

---

## Task 22: hook-state-change.e2e.ts (drives state machine over the wire + tracing log file)

**Files:**
- Create: `claude-multiplex/e2e/specs/hook-state-change.e2e.ts`

- [ ] **Step 1: Write the spec**

The spec needs to read `runtime.json` from `%LOCALAPPDATA%\ClaudeMultiplex\runtime.json` (port + token), POST a hook directly to the local hook server, then assert the sidebar dot transitions.

Create `claude-multiplex/e2e/specs/hook-state-change.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

interface RuntimeJson { port: number; token: string; }

function readRuntimeJson(): RuntimeJson {
  const candidates = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "ClaudeMultiplex", "runtime.json"),
    path.join(os.homedir(), "AppData", "Local", "ClaudeMultiplex", "runtime.json"),
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const txt = fs.readFileSync(p, "utf8");
      return JSON.parse(txt);
    }
  }
  throw new Error(`runtime.json not found in: ${candidates.join(", ")}`);
}

function logFileExists(): boolean {
  const dir = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "ClaudeMultiplex", "logs")
    : path.join(os.homedir(), "AppData", "Local", "ClaudeMultiplex", "logs");
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir).some(f => f.startsWith("claude-multiplex.log"));
}

describe("hook drives state machine over the wire", () => {
  it("Notification hook flips sidebar dot to state-attention", async () => {
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 15000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    // Spawn a session.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c timeout 120");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");

    // Drive Idle → Processing first (Notification only fires from Processing).
    const rt = readRuntimeJson();
    const url = `http://127.0.0.1:${rt.port}/hook`;
    const baseHeaders = {
      authorization: `Bearer ${rt.token}`,
      "content-type": "application/json",
    };

    let res = await fetch(url, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ session_id: sessionId, event: "SessionStart" }),
    });
    expect(res.status).to.equal(200);
    res = await fetch(url, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ session_id: sessionId, event: "UserPromptSubmit" }),
    });
    expect(res.status).to.equal(200);
    res = await fetch(url, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ session_id: sessionId, event: "Notification" }),
    });
    expect(res.status).to.equal(200);

    // Sidebar dot should transition to state-attention.
    await browser.waitUntil(
      async () => {
        const dot = await $(`.session-row[data-session-id="${sessionId}"] .row-dot`);
        if (!(await dot.isExisting())) return false;
        const cls = (await dot.getAttribute("class")) ?? "";
        return cls.includes("state-attention");
      },
      { timeout: 5000, timeoutMsg: "expected dot to transition to state-attention" },
    );

    // And tracing produced a log file.
    expect(logFileExists()).to.equal(true, "expected tracing log file under %LOCALAPPDATA%\\ClaudeMultiplex\\logs");
  });
});
```

- [ ] **Step 2: Run E2E**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/hook-state-change.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/hook-state-change.e2e.ts
git commit -m "test(plan-4): e2e — hooks drive state machine over the wire + tracing log file present"
```

---

## Task 23: list-sessions-rehydrate.e2e.ts cwd_basename amendment

**Files:**
- Modify: `claude-multiplex/e2e/specs/list-sessions-rehydrate.e2e.ts`

- [ ] **Step 1: Append cwd_basename assertion**

Edit `claude-multiplex/e2e/specs/list-sessions-rehydrate.e2e.ts`. After the existing `expect(idsAfter.sort()).to.deep.equal(idsBefore.sort());` assertion, append:

```ts
    // Plan 4: list_sessions returns SessionRecord.name (cwd basename), not the
    // 8-char session_id slice. Verify the row text matches the cwd basename.
    for (const row of rowsAfter) {
      const id = (await row.getAttribute("data-session-id")) ?? "";
      const nameEl = await row.$(".row-name");
      const text = await nameEl.getText();
      // We spawned with cwds C:\Windows and C:\Windows\System32 — basenames are
      // "Windows" and "System32".
      expect(text).to.match(/^(Windows|System32)$/, `row ${id} name was "${text}"`);
    }
```

- [ ] **Step 2: Run E2E**

Run: `cd claude-multiplex/e2e && npm run e2e -- --spec ./specs/list-sessions-rehydrate.e2e.ts`

Expected: 1/1 pass.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/list-sessions-rehydrate.e2e.ts
git commit -m "test(plan-4): assert list_sessions rehydration uses cwd_basename, not short session_id"
```

---

## Task 24: Pre-flight verification (full suite)

**Files:** none (verification only)

- [ ] **Step 1: Cargo workspace test (no --test-threads=1 needed)**

Run: `cd claude-multiplex && cargo test --workspace`

Expected: all unit + integration tests pass with default thread count. Plan 2 carryover #1 (Task 6) eliminated the env-var mutation that required serial execution. If anything fails with "USERPROFILE", verify Task 6 was applied correctly.

If any specific test still requires single-threaded execution (e.g., something else mutating shared state), fix that test in this task — don't fall back to `--test-threads=1` globally.

- [ ] **Step 2: TypeScript clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: zero errors.

- [ ] **Step 3: Build the self-contained debug binary**

Run: `cd claude-multiplex && npm run tauri build -- --debug --no-bundle`

Expected: produces `claude-multiplex/target/debug/claude-multiplex.exe` with the frontend bundled in.

- [ ] **Step 4: Run full E2E suite**

Run: `cd claude-multiplex/e2e && npm run e2e`

Expected: 7 specs / ~10 tests pass in ~40-50s total. Specs:
- spawn-multi.e2e.ts (existing, unchanged)
- lifecycle.e2e.ts (amended in Task 20)
- list-sessions-rehydrate.e2e.ts (amended in Task 23)
- scrollback-rehydrate.e2e.ts (new, Task 19)
- process-tree-kill.e2e.ts (new, Task 20)
- row-identity.e2e.ts (new, Task 21)
- hook-state-change.e2e.ts (new, Task 22)

- [ ] **Step 5: Verify zero `eprintln!` calls remain in src-tauri**

Run:

```bash
grep -rn "eprintln!" claude-multiplex/src-tauri/src/
```

Expected: zero matches outside test code.

- [ ] **Step 6: Commit if any verification work introduced fixes**

If Step 1-5 were all clean, no commit needed. If any test-fix work was done, commit with `chore(plan-4): pre-flight test fixes` style message.

---

## Task 25: Manual smoke + spike-results doc

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-02-plan-4-smoke.md` (today's date — adjust if smoke happens later)

- [ ] **Step 1: Pre-flight already covered by Task 24. Confirm dev launch works**

Run: `cd claude-multiplex && npm run tauri dev`

Verify: app launches; `[hooks: healthy]` label appears (via existing `hooks_health` invocation); tracing log file appears at `%LOCALAPPDATA%\ClaudeMultiplex\logs\claude-multiplex.log.YYYY-MM-DD`.

- [ ] **Step 2: Manual smoke checklist execution**

Walk through the smoke checklist in the spike-results doc structure (mirroring Plan 3's). Cover at minimum:
- **Job Objects external kill case** (the headline). Spawn a session via the app. From Task Manager, kill the immediate `cmd.exe` (or `claude.exe` if claude is installed). Confirm: descendant processes also die (visible in Task Manager → no orphans), the row transitions to `error`/`closed`, the session:state event fires, the row fades and is removed in 3s.
- **Kill button**: same teardown via `pty_kill` (test from Plan 3 already covered, but reverify).
- **Reload preserves scrollback**: spawn → emit some content → Ctrl+R → confirm xterm content is restored.
- **Sidebar in-place updates**: spawn 2 sessions, switch active, confirm the inactive row's element identity is preserved (browser devtools — element reference unchanged after click).
- **Tracing log file**: open the daily log, confirm structured lines for each hook event.
- **Color contrast**: visually inspect idle dot vs waiting dot — should now be distinguishable at a glance.

- [ ] **Step 3: Write the spike-results doc**

Create `docs/superpowers/spike-results/2026-05-02-plan-4-smoke.md` mirroring Plan 3's structure (`docs/superpowers/spike-results/2026-05-02-plan-3-smoke.md`):

```markdown
# Plan 4 Smoke Verification — 2026-05-02

**Spec:** `docs/superpowers/specs/2026-05-02-claude-multiplex-plan-4-reliability-foundation.md`
**Plan:** `docs/superpowers/plans/2026-05-02-claude-multiplex-plan-4-reliability-foundation.md`
**Tester:** jeastaugh
**Branch / HEAD:** `feat/plan-4-reliability-foundation` / `<commit>`

## Summary

PASS | PARTIAL | FAIL — <one-paragraph summary of what worked, what didn't,
what residual debt rolls into Plan 5>.

## Test Environment

- OS: <…>
- Node: <…>
- Rust: <…>
- Tauri CLI: <…>

## Pre-flight

- [x] `cd claude-multiplex && cargo test --workspace` — N passed
- [x] `cd claude-multiplex && npx tsc --noEmit` clean
- [x] `cd claude-multiplex && npm run tauri dev` launches the app
- [x] tracing log file at `%LOCALAPPDATA%\ClaudeMultiplex\logs\` after first hook

## Step 1: External Task-Manager kill propagates (Plan 3 PARTIAL → PASS)
…

## Step 2: Kill button kills tree atomically
…

## Step 3: Scrollback survives Ctrl+R
…

## Step 4: Sidebar in-place updates (no DOM thrash)
…

## Step 5: Tracing logs structured to file
…

## Step 6: Color contrast visibly improved
…

## Step 7: E2E suite

- [x] `cd claude-multiplex/e2e && npm run e2e` — 7 specs / ~10 tests passing in ~Ns

## Plan 5 follow-ups

Carrying forward:
- Multi-pane grid + layout modes (Auto, 1×2, 2×2 fixed)
- Repo discovery / dev-roots scan / onboarding wizard
- Settings UI / consent dialog / OS toast notifications
- SQLite + resume picker
- Tauri sidecar bundling for release
- Disk-based scrollback persistence (alongside resume in Plan 6)
- Rename UI for `SessionRecord::name`

## Residual debt (from Plan 4 itself)

<anything that came up during smoke that wasn't in the original plan>
```

- [ ] **Step 4: Commit smoke doc**

```bash
git add docs/superpowers/spike-results/2026-05-02-plan-4-smoke.md
git commit -m "docs(plan-4): smoke verification — <PASS|PARTIAL|FAIL>"
```

- [ ] **Step 5: Push branch and open PR**

```bash
git push -u origin feat/plan-4-reliability-foundation
```

Open PR with title `feat(plan-4): reliability foundation — Job Objects, tracing, scrollback, sidebar perf`.

---

## Plan complete

All six work items shipped:
1. Job Objects with kill-on-job-close → process-tree kill works
2. Tracing migration → structured logs to stderr (debug) + file (always)
3. SessionRecord.name field → Ctrl+R rehydration shows real names
4. Plan 2 carryovers (5 of 5) → dispatch dedup, color contrast, raw-pointer reborrow gone, USERPROFILE test isolation, hooks_health/verify_hooks consolidated
5. In-place sidebar updates → row DOM identity preserved
6. Scrollback ring buffer → Ctrl+R restores xterm content

Plan 5 picks up multi-pane grid, onboarding, settings UI.
