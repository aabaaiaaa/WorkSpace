use crate::hook_server;
use crate::lifecycle::RemovedEmit;
use crate::pty;
use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
use crate::settings_patcher::{self, HookHealth};
use crate::state_store::{self, HookEvent, LiveSession, SessionRecord, State, Store};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

#[cfg(feature = "test-utils")]
#[derive(Debug, Clone, Serialize)]
pub struct LastSpawn {
    pub cmd: String,
    pub args: Vec<String>,
    pub cwd: String,
}

#[cfg(feature = "test-utils")]
static LAST_SPAWN: Mutex<Option<LastSpawn>> = Mutex::new(None);

#[cfg(feature = "test-utils")]
fn record_spawn(cmd: &str, args: &[String], cwd: &str) {
    *LAST_SPAWN.lock().unwrap() = Some(LastSpawn {
        cmd: cmd.to_string(),
        args: args.to_vec(),
        cwd: cwd.to_string(),
    });
}

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_spawn_args_for_test() -> Option<LastSpawn> {
    LAST_SPAWN.lock().unwrap().clone()
}

/// Resolve the cmd a spawn should run. If `passed` is empty, load
/// `Settings::default_cmd` (falling back to `"claude"` if settings can't be
/// read). Otherwise pass through `passed`. Extracted from `spawn_pty` so the
/// branch can be unit-tested without Tauri scaffolding.
pub fn resolve_cmd(passed: &str) -> String {
    if passed.is_empty() {
        crate::settings::load()
            .map(|s| s.default_cmd)
            .unwrap_or_else(|_| "claude".to_string())
    } else {
        passed.to_string()
    }
}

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
    let args_ref: Vec<&str> = args.iter().map(|s| s.as_str()).collect();

    let session_id = Uuid::new_v4().to_string();

    // Plan 6 T6 + Plan 7 B4: empty-cmd resolution lives in resolve_cmd helper
    // (unit-tested directly).
    let resolved_cmd = resolve_cmd(&cmd);

    #[cfg(feature = "test-utils")]
    record_spawn(&resolved_cmd, &args, &cwd);

    let mut env_with_id: Vec<(String, String)> = env.clone();
    env_with_id.push(("CLAUDE_MULTIPLEX_SESSION_ID".to_string(), session_id.clone()));

    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let (session, rx, job) = pty::spawn(
        &resolved_cmd,
        &args_ref,
        &cwd,
        &env_with_id,
        cols,
        rows,
        scrollback.clone(),
    )
    .map_err(|e| {
        tracing::error!(error = %e, cmd = %resolved_cmd, cwd = %cwd, "spawn_pty failed");
        format!("spawn failed: {e}")
    })?;

    // Capture PID + clone the JobHandle Arc before the session moves into the
    // SessionRecord literal below — the watcher thread needs both.
    let child_pid = session
        .pid()
        .ok_or_else(|| "could not capture child PID for watcher".to_string())?;
    let job_for_watcher = Arc::clone(&job);

    // Single timestamp shared between the SessionRecord and the session:added
    // payload so the frontend's SessionEntry and the rehydrated value from
    // list_sessions match exactly.
    let spawn_ts = state_store::now_ms();

    let ready_flag = Arc::new(AtomicBool::new(false));
    let session_name = cwd_basename(&cwd);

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
            cmd: resolved_cmd.clone(),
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

    // Persist immediately so a crash before the first hook still leaves a
    // record on disk that hydrates as Resumable on next launch.
    let persisted = crate::persistence::PersistedSession {
        session_id: session_id.clone(),
        claude_session_id: None,
        name: session_name.clone(),
        cwd: cwd.clone(),
        cmd: resolved_cmd.clone(),
        args: args.clone(),
        env: env.clone(),
        last_event_at_ms: spawn_ts,
        state: "spawning".to_string(),
    };
    if let Err(e) = crate::persistence::write(&persisted) {
        tracing::warn!(error = ?e, session = %session_id, "persistence::write at spawn failed");
    }

    // session:added — frontend creates a SessionEntry for this session.
    let info = SessionInfo {
        session_id: session_id.clone(),
        name: session_name.clone(),
        state: State::Spawning,
        claude_session_id: None,
        last_event_at_ms: spawn_ts,
    };
    if let Err(e) = app.emit("session:added", &info) {
        tracing::warn!(error = ?e, session_id = %session_id, "session:added emit failed");
    }

    // Watcher thread: detects external child-process exit (Task Manager kill,
    // crash, clean exit before claude has run) and drives the state machine
    // directly via dispatch_event. Without this watcher, ConPTY's master pipe
    // does not EOF when descendant processes die, so the emitter thread's
    // post-EOF dispatch never runs and the row stays in its previous state.
    //
    // The watcher uses Win32 WaitForSingleObject(child_pid, INFINITE) to block
    // until the immediate child terminates. On exit it (a) terminates the job
    // to reap any in-tree survivors and (b) dispatches ChildExitNonZero so the
    // row transitions to Error and schedule_removal kicks off the 3s fade.
    {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
        };
        let watcher_session_id = session_id.clone();
        let watcher_store: Arc<Store> = state.inner().clone();
        let watcher_removed_emit: RemovedEmit = removed_emit.inner().clone();
        let watcher_emit: hook_server::EmitFn = app
            .state::<hook_server::EmitFn>()
            .inner()
            .clone();
        thread::spawn(move || {
            let h = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, child_pid) };
            if h.is_null() {
                tracing::warn!(pid = child_pid, "child watcher: OpenProcess failed");
                return;
            }
            let result = unsafe { WaitForSingleObject(h, INFINITE) };
            unsafe { CloseHandle(h) };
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
            // Drive the state machine even if the PTY pump stays blocked
            // (ConPTY's master doesn't always EOF when slave processes die).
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

    let app_clone = app.clone();
    let session_id_for_thread = session_id.clone();
    let store_for_thread: Arc<Store> = state.inner().clone();
    let removed_emit_for_thread: RemovedEmit = removed_emit.inner().clone();
    let pty_data_topic = format!("pty:data:{}", session_id_for_thread);
    let pty_exit_topic = format!("pty:exit:{}", session_id_for_thread);
    let ready_for_thread = ready_flag.clone();

    // Capture EmitFn for the emitter thread to dispatch state changes.
    // Tauri's app.state() returns the same Arc; cloning is cheap.
    let emit_for_thread: hook_server::EmitFn = app
        .state::<hook_server::EmitFn>()
        .inner()
        .clone();

    thread::spawn(move || {
        tracing::info!(session = %session_id_for_thread, "emitter thread start (waiting for frontend ready)");
        while !ready_for_thread.load(Ordering::Acquire) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        tracing::info!(session = %session_id_for_thread, "emitter thread frontend-ready, beginning byte pump");

        let mut total_bytes: usize = 0;
        let mut chunks: usize = 0;
        // 1. Pump bytes from the PTY's mpsc channel into the per-session pty:data topic.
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

        // 2. Reader closed (PTY EOF). Emit the existing pty:exit signal first.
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
                .and_then(|r| r.live.as_ref())
                .and_then(|l| l.pty.wait_exit_code())
        };
        let event = match exit_code {
            Some(0) => HookEvent::SessionEnd,
            _ => HookEvent::ChildExitNonZero,
        };

        // 4. Dispatch through the state machine — emits session:state:<id>
        //    and schedules the 3-second removal in one call.
        //
        // Note on dual-schedule: when pty_kill is the trigger that caused
        // this PTY EOF, pty_kill ALSO dispatches SessionEnd and schedules
        // its own removal, leading to two `session:removed` events for
        // the same session_id. lifecycle::schedule_removal is idempotent
        // on store removal but always emits; the frontend tolerates the
        // duplicate via Map-based idempotent removal.
        let _ = crate::dispatch::dispatch_event(
            &store_for_thread,
            &session_id_for_thread,
            event,
            None,
            &emit_for_thread,
            &removed_emit_for_thread,
        );
    });

    Ok(session_id)
}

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
    cols: Option<u16>,
    rows: Option<u16>,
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

    // Spawn the PTY (and Job Object). Plan 11 fix: take cols/rows from the
    // frontend so claude's welcome banner is emitted at the actual pane
    // width (otherwise it's frozen at 80 cols and fit.fit() can only widen
    // the canvas — the historical lines stay narrow).
    let initial_cols = cols.unwrap_or(80);
    let initial_rows = rows.unwrap_or(24);
    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let resume_args_ref: Vec<&str> = resume_args.iter().map(|s| s.as_str()).collect();
    let (session, rx, job) = pty::spawn(
        &cmd,
        &resume_args_ref,
        &cwd,
        &env_with_id,
        initial_cols,
        initial_rows,
        scrollback.clone(),
    )
    .map_err(|e| {
        tracing::error!(error = %e, cmd = %cmd, cwd = %cwd, "resume_session spawn failed");
        format!("spawn failed: {e}")
    })?;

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
                tracing::info!(pid = child_pid, session = %watcher_session_id, "resume watcher: skipping dispatch (live mismatch)");
                return;
            }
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

fn settings_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE").map_err(|_| "USERPROFILE not set".to_string())?;
    Ok(Path::new(&home).join(".claude").join("settings.json"))
}

fn home_dir_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE").map_err(|_| "USERPROFILE not set".to_string())?;
    Ok(PathBuf::from(home))
}

fn helper_exe_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // 1. Tauri sidecar / resource resolution (production bundle path).
    let resource = app
        .path()
        .resource_dir()
        .map_err(|e| format!("resource_dir: {e}"))?
        .join("claude-multiplex-hook.exe");
    if resource.exists() {
        return Ok(resource);
    }
    // 2. Plan 11 portable build: helper binary sits next to the main exe.
    if let Ok(main_exe) = std::env::current_exe() {
        if let Some(dir) = main_exe.parent() {
            let next_to = dir.join("claude-multiplex-hook.exe");
            if next_to.exists() {
                return Ok(next_to);
            }
        }
    }
    // 3. Dev fallback: workspace target/debug. Layout assumption: CARGO_MANIFEST_DIR is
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
    let home = home_dir_path()?;
    settings_patcher::install(&s, &h, &home).map_err(|e| format!("install: {e}"))
}

#[tauri::command]
pub fn uninstall_hooks() -> Result<(), String> {
    let s = settings_path()?;
    let home = home_dir_path()?;
    settings_patcher::uninstall(&s, &home).map_err(|e| format!("uninstall: {e}"))
}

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

/// Frontend-driven event: user pressed Esc to interrupt while Claude was
/// processing. Routes through the same state-machine + emit path as the hook
/// server so the dot is always a pure projection of the state_store.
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
        crate::state_store::HookEvent::UserInterrupt,
        None,
        emit.inner(),
        removed_emit.inner(),
    );
    if result.is_none() {
        tracing::warn!(session = %session_id, "mark_interrupt dropped: unknown session_id");
        return Err(format!("unknown session_id: {session_id}"));
    }
    Ok(())
}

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

#[derive(Serialize, Clone, Debug)]
pub struct SessionInfo {
    pub session_id: String,
    pub name: String,
    pub state: State,
    pub claude_session_id: Option<String>,
    pub last_event_at_ms: i64,
}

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

#[tauri::command]
pub fn get_settings() -> Result<crate::settings::Settings, String> {
    crate::settings::load().map_err(|e| format!("load: {e}"))
}

#[tauri::command]
pub fn save_settings(settings: crate::settings::Settings) -> Result<(), String> {
    crate::settings::save(&settings).map_err(|e| format!("save: {e}"))
}

#[tauri::command]
pub fn get_layout_state() -> Result<crate::layout_state::LayoutState, String> {
    crate::layout_state::load().map_err(|e| format!("load: {e}"))
}

#[tauri::command]
pub fn save_layout_state(layout: crate::layout_state::LayoutState) -> Result<(), String> {
    crate::layout_state::save(&layout).map_err(|e| format!("save: {e}"))
}

/// Test-only: kill all live PTYs, clear in-memory session state, then re-hydrate
/// from disk so persisted sessions reappear as Resumable rows. Mimics what
/// happens at app cold-start (lib.rs setup) — the next refresh's `list_sessions`
/// returns the persisted sessions in `Resumable` state.
///
/// Gated behind `test-utils` Cargo feature — release builds without that
/// feature won't compile this code.
#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn reset_session_state_for_test(
    app: AppHandle,
    state: tauri::State<'_, Arc<Store>>,
) -> Result<(), String> {
    *LAST_SPAWN.lock().unwrap() = None;
    state.kill_all_ptys_and_clear().map_err(|e| format!("reset: {e}"))?;
    // Settle: dispatch threads watching the killed PTYs may still emit a final
    // SessionEnd / ChildExitNonZero. We drained the sessions map, so they'll
    // find no record and no-op — but we want to win the race against any
    // delayed event, so a brief sleep before re-hydrate is belt-and-braces.
    std::thread::sleep(std::time::Duration::from_millis(500));
    // Re-hydrate from disk into in-memory store + emit session:added so the
    // sidebar repopulates without needing a WebView refresh + cold-start path.
    let records = crate::persistence::load_all().map_err(|e| format!("load_all: {e}"))?;
    let mut sessions = state.sessions.lock().map_err(|e| format!("sessions lock: {e}"))?;
    for p in records {
        let info = SessionInfo {
            session_id: p.session_id.clone(),
            name: p.name.clone(),
            state: state_store::State::Resumable,
            claude_session_id: p.claude_session_id.clone(),
            last_event_at_ms: p.last_event_at_ms,
        };
        let record = SessionRecord {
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
        let _ = app.emit("session:added", &info);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn resolve_cmd_empty_with_settings_returns_default_cmd() {
        with_tmp_local_appdata(|| {
            let s = crate::settings::Settings {
                default_cmd: "fake-claude.exe".to_string(),
                default_model: String::new(),
                default_effort: String::new(),
                default_args: Vec::new(),
                default_cwd: None,
                default_auto_grid: "3x3".to_string(),
                notify_mode: "unfocused".to_string(),
                terminal_cmd: "cmd.exe".to_string(),
                terminal_args: Vec::new(),
                wizard_completed: false,
                tutorial_completed: false,
            };
            crate::settings::save(&s).expect("save settings");
            assert_eq!(resolve_cmd(""), "fake-claude.exe");
        });
    }

    #[test]
    fn resolve_cmd_empty_with_no_settings_returns_claude() {
        with_tmp_local_appdata(|| {
            // No settings.json on disk → settings::load returns Settings::default()
            // whose default_cmd is "claude".
            assert_eq!(resolve_cmd(""), "claude");
        });
    }

    #[test]
    fn resolve_cmd_non_empty_passes_through() {
        // Doesn't touch settings — non-empty branch never reads.
        assert_eq!(resolve_cmd("powershell.exe"), "powershell.exe");
    }
}
