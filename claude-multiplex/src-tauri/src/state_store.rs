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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookEvent {
    SessionStart,
    UserPromptSubmit,
    Notification,
    PostToolUse,
    Stop,
    SessionEnd,
    ChildExitNonZero,
}

pub fn transition(current: State, event: HookEvent) -> State {
    use HookEvent::*;
    use State::*;
    match (current, event) {
        (_, SessionEnd) => Closed,
        (_, ChildExitNonZero) => Error,
        (Spawning, SessionStart) => Idle,
        (Idle | Waiting | Attention, UserPromptSubmit) => Processing,
        (Processing, Notification) => Attention,
        (Attention, PostToolUse | UserPromptSubmit) => Processing,
        (Processing, Stop) => Waiting,
        _ => {
            tracing::warn!(?current, ?event, "no transition defined; staying put");
            current
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> Vec<(State, HookEvent, State)> {
        use HookEvent::*;
        use State::*;
        vec![
            (Spawning, SessionStart, Idle),
            (Idle, UserPromptSubmit, Processing),
            (Waiting, UserPromptSubmit, Processing),
            (Attention, UserPromptSubmit, Processing),
            (Processing, Notification, Attention),
            (Attention, PostToolUse, Processing),
            (Processing, Stop, Waiting),
            (Spawning, SessionEnd, Closed),
            (Idle, SessionEnd, Closed),
            (Processing, SessionEnd, Closed),
            (Closed, SessionEnd, Closed),
            (Idle, ChildExitNonZero, Error),
            (Processing, ChildExitNonZero, Error),
        ]
    }

    #[test]
    fn defined_transitions_match_table() {
        for (from, event, expected_to) in cases() {
            let actual = transition(from, event);
            assert_eq!(actual, expected_to, "transition({:?}, {:?}) -> {:?}, expected {:?}", from, event, actual, expected_to);
        }
    }

    #[test]
    fn undefined_pair_is_a_noop() {
        // Notification fired in Idle is undefined; current state must be returned unchanged.
        assert_eq!(transition(State::Idle, HookEvent::Notification), State::Idle);
        // Stop fired in Idle is undefined.
        assert_eq!(transition(State::Idle, HookEvent::Stop), State::Idle);
    }
}
