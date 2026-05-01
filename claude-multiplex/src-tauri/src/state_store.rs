use crate::pty::PtySession;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Spawning,
    Idle,
    Processing,
    Waiting,
    Attention,
    Closed,
    Error,
}

pub struct SessionRecord {
    pub state: State,
    pub last_event_at: Instant,
    pub claude_session_id: Option<String>,
    pub pty: PtySession,
}

#[derive(Default)]
pub struct Store {
    pub sessions: Mutex<HashMap<String, SessionRecord>>,
}

impl Store {
    pub fn new() -> Self {
        Self::default()
    }
}
