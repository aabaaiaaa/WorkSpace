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
    let mut env_with_id: Vec<(String, String)> = env.clone();
    env_with_id.push(("CLAUDE_MULTIPLEX_SESSION_ID".to_string(), session_id.clone()));

    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let (session, rx, job) = pty::spawn(
        &cmd,
        &args_ref,
        &cwd,
        &env_with_id,
        cols,
        rows,
        scrollback.clone(),
    )
    .map_err(|e| format!("spawn failed: {e}"))?;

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

#[tauri::command]
pub fn pty_kill(
    state: tauri::State<'_, Arc<Store>>,
    removed_emit: tauri::State<'_, RemovedEmit>,
    emit: tauri::State<'_, hook_server::EmitFn>,
    session_id: String,
) -> Result<(), String> {
    // 1. Terminate the entire process tree atomically. JobHandle.terminate()
    //    fires TerminateJobObject(handle, 1) — no manual TerminateProcess walk.
    //    The previous `record.pty.kill()` only killed the immediate child
    //    (Plan 3 bug); descendants like cmd.exe / claude-tool.exe stayed
    //    orphaned. Job Objects bind the whole tree.
    {
        let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
        let Some(record) = sessions.get(&session_id) else {
            return Err(format!("unknown session_id: {session_id}"));
        };
        let Some(live) = record.live.as_ref() else {
            return Err(format!("session {session_id} is resumable; nothing to kill"));
        };
        live.job
            .terminate()
            .map_err(|e| format!("kill failed: {e}"))?;
    }

    // 2. Dispatch SessionEnd through the state machine — emits state change,
    //    schedules 3-second removal. dispatch_event handles all three.
    //
    // Note on dual-schedule + transient state flip: pty_kill schedules
    // removal at SessionEnd here, AND the spawn_pty emitter thread (after
    // the kill causes PTY EOF) also dispatches — but with ChildExitNonZero
    // because TerminateJobObject sets the child exit code to 1. So the
    // sequence the frontend sees is:
    //   1. session:state{state: Closed}      (this dispatch)
    //   2. session:state{state: Error}       (emitter thread, Closed→Error)
    //   3. session:removed                   (lifecycle timer #1, 3s later)
    //   4. session:removed                   (lifecycle timer #2)
    // The Error flip during the 3s fade is cosmetic — the frontend's
    // Map-based session tracking tolerates the duplicate session:removed
    // (idempotent removal). A future cleanup could add a `user_killed`
    // flag on SessionRecord so the emitter thread suppresses its dispatch
    // when the kill was user-initiated; until then, this is documented
    // pre-existing behavior, not a T14 regression.
    let _ = crate::dispatch::dispatch_event(
        state.inner(),
        &session_id,
        crate::state_store::HookEvent::SessionEnd,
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
