use crate::paths;
use crate::pty::{self, PtySession};
use chrono::Utc;
use std::collections::HashMap;
use std::fs;
use std::sync::Mutex;
use std::thread;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

pub struct AppState {
    pub sessions: Mutex<HashMap<String, PtySession>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }
}

#[tauri::command]
pub fn spawn_pty(
    app: AppHandle,
    state: State<'_, AppState>,
    cmd: String,
    args: Vec<String>,
    cwd: String,
    env: Vec<(String, String)>,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
    let args_ref: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let (session, rx) = pty::spawn(&cmd, &args_ref, &cwd, &env, cols, rows)
        .map_err(|e| format!("spawn failed: {e}"))?;

    let session_id = Uuid::new_v4().to_string();
    let event_name = format!("pty:data:{}", session_id);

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

    state
        .sessions
        .lock()
        .map_err(|e| format!("lock failed: {e}"))?
        .insert(session_id.clone(), session);

    Ok(session_id)
}

#[tauri::command]
pub fn pty_write(state: State<'_, AppState>, session_id: String, data: Vec<u8>) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    session.write(&data).map_err(|e| format!("write failed: {e}"))
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    session.resize(cols, rows).map_err(|e| format!("resize failed: {e}"))
}

#[tauri::command]
pub fn pty_kill(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let session = sessions
        .remove(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    session.kill().map_err(|e| format!("kill failed: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn cache_pasted_image(
    session_id: String,
    bytes: Vec<u8>,
    ext: String,
) -> Result<String, String> {
    let allowed_ext = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp");
    if !allowed_ext {
        return Err(format!("rejected ext: {}", ext));
    }
    let dir = paths::paste_cache_for(&session_id).map_err(|e| format!("path: {e}"))?;
    let ts = Utc::now().format("%Y%m%dT%H%M%S%3f").to_string();
    let filename = format!("paste-{ts}.{ext}");
    let full = dir.join(&filename);
    fs::write(&full, &bytes).map_err(|e| format!("write: {e}"))?;
    Ok(full.to_string_lossy().to_string())
}
