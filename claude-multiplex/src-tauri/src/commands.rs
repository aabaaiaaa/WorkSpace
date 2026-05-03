use crate::hook_server::StateChange;
use crate::lifecycle::{self, RemovedEmit};
use crate::pty;
use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
use crate::settings_patcher::{self, HookHealth};
use crate::state_store::{self, HookEvent, SessionRecord, State, Store};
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
            pty: session,
            ready: ready_flag.clone(),
            job,
            scrollback: scrollback.clone(),
            name: session_name.clone(),
        });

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

    let app_clone = app.clone();
    let session_id_for_thread = session_id.clone();
    let store_for_thread: Arc<Store> = state.inner().clone();
    let removed_emit_for_thread: RemovedEmit = removed_emit.inner().clone();
    let pty_data_topic = format!("pty:data:{}", session_id_for_thread);
    let pty_exit_topic = format!("pty:exit:{}", session_id_for_thread);
    let ready_for_thread = ready_flag.clone();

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

    Ok(session_id)
}

#[tauri::command]
pub fn pty_write(state: tauri::State<'_, Arc<Store>>, session_id: String, data: Vec<u8>) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let record = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    record.pty.write(&data).map_err(|e| format!("write failed: {e}"))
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
    record.pty.resize(cols, rows).map_err(|e| format!("resize failed: {e}"))
}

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
pub fn list_sessions(state: tauri::State<'_, Arc<Store>>) -> Result<Vec<SessionInfo>, String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let mut infos: Vec<SessionInfo> = sessions
        .iter()
        .map(|(session_id, record)| SessionInfo {
            session_id: session_id.clone(),
            // We don't store the original cwd on SessionRecord today; fall back to
            // the session_id prefix as a name. Plan 4 will add a `name` field to
            // SessionRecord populated at spawn time. For Plan 3, the
            // session:added event already carries the correct name; this fallback
            // only matters if the WebView reloads — at which point the user can
            // re-spawn with the correct cwd if needed.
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
    if session_id.len() > 8 {
        format!("{}…", &session_id[..8])
    } else {
        session_id.to_string()
    }
}
