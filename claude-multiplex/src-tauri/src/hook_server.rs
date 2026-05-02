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
    removed_emit: crate::lifecycle::RemovedEmit,
}

pub struct ServerHandle {
    pub port: u16,
    pub token: String,
}

/// Starts the hook server on a random localhost port. Writes runtime.json and returns a handle.
pub async fn start(
    store: Arc<Store>,
    emit: EmitFn,
    removed_emit: crate::lifecycle::RemovedEmit,
) -> Result<ServerHandle> {
    let token = generate_token();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    eprintln!("[hook_server] bound 127.0.0.1:{port}");

    paths::write_runtime_json(&RuntimeJson { port, token: token.clone() })?;
    eprintln!(
        "[hook_server] wrote runtime.json (port={port}, token-len={})",
        token.len()
    );

    let server_state = ServerState {
        store,
        token: Arc::new(token.clone()),
        emit,
        removed_emit,
    };

    let app = Router::new()
        .route("/hook", post(handle_hook))
        .with_state(server_state);

    tokio::spawn(async move {
        eprintln!("[hook_server] axum::serve task starting");
        if let Err(e) = axum::serve(listener, app).await {
            eprintln!("[hook_server] CRASHED: {e:?}");
        }
        eprintln!("[hook_server] axum::serve task ended");
    });

    eprintln!("[hook_server] start() returning Ok");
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

    // Log every incoming hook to stderr (visible in `npm run tauri dev` console).
    // This is debug instrumentation for Plan 2; replace with proper tracing in Plan 3.
    eprintln!(
        "[hook] event={} session={} claude_session={:?}",
        payload.event, payload.session_id, payload.claude_session_id
    );

    let Some(event) = parse_event(&payload.event) else {
        eprintln!("[hook]   rejected: unknown event {}", payload.event);
        return StatusCode::BAD_REQUEST;
    };

    let mut sessions = state.store.sessions.lock().expect("store mutex");
    let Some(record) = sessions.get_mut(&payload.session_id) else {
        eprintln!("[hook]   dropped: unknown session_id");
        return StatusCode::OK; // 200 so helper doesn't retry / surface to user
    };

    let prev_state = record.state;
    let new_state = crate::state_store::transition(record.state, event);
    eprintln!("[hook]   {:?} + {:?} -> {:?}", prev_state, event, new_state);
    record.state = new_state;
    record.last_event_at_ms = crate::state_store::now_ms();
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

fn valid_token(headers: &HeaderMap, expected: &str) -> bool {
    let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Some(provided) = auth.strip_prefix("Bearer ") else { return false; };
    provided.as_bytes().ct_eq(expected.as_bytes()).into()
}
