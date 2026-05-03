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
    tracing::info!(port, "hook_server bound 127.0.0.1");

    paths::write_runtime_json(&RuntimeJson { port, token: token.clone() })?;
    tracing::info!(port, token_len = token.len(), "wrote runtime.json");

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
        tracing::info!("axum::serve task starting");
        if let Err(e) = axum::serve(listener, app).await {
            tracing::error!(error = ?e, "hook_server CRASHED");
        }
        tracing::info!("axum::serve task ended");
    });

    tracing::info!("start() returning Ok");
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

fn valid_token(headers: &HeaderMap, expected: &str) -> bool {
    let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Some(provided) = auth.strip_prefix("Bearer ") else { return false; };
    provided.as_bytes().ct_eq(expected.as_bytes()).into()
}
