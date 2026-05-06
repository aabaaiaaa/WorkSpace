use crate::job_object::JobHandle;
use crate::pty::PtySession;
use crate::scrollback::ScrollbackBuffer;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

/// Wall-clock Unix milliseconds. Used everywhere we need a serializable timestamp
/// (sidebar's "12s ago", session:added/state event payloads, list_sessions output).
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Spawning,
    Idle,
    Processing,
    Waiting,
    Attention,
    Closed,
    Error,
    Resumable,
}

/// PTY-bound resources held only while a session is actively running. Becomes
/// `None` (dropped) when the session ends — at which point the row in the
/// sidebar transitions to Closed/Error and is removed via lifecycle::schedule_removal.
/// Also `None` for sessions hydrated from disk on app start (state=Resumable).
pub struct LiveSession {
    pub pty: PtySession,
    /// Frontend signals true via mark_session_ready after subscribing to per-session
    /// listeners. The spawn_pty emitter thread spin-waits on this flag before pumping
    /// bytes — without this, early bytes (e.g., ConPTY DSR query) get dropped.
    pub ready: Arc<AtomicBool>,
    pub job: Arc<JobHandle>,
    pub scrollback: Arc<Mutex<ScrollbackBuffer>>,
    /// Captured at spawn for the watcher's pid-match check (suppresses
    /// dispatch when the live session has been replaced or removed).
    pub pid: u32,
}

pub struct SessionRecord {
    pub state: State,
    pub last_event_at_ms: i64,
    pub claude_session_id: Option<String>,
    pub name: String,
    /// Persisted spawn context — needed to resume the session.
    pub cwd: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// `Some` while running; `None` for Resumable rows hydrated from disk.
    pub live: Option<LiveSession>,
}

#[derive(Default)]
pub struct Store {
    pub sessions: Mutex<HashMap<String, SessionRecord>>,
}

impl Store {
    pub fn new() -> Self {
        Self::default()
    }

    /// Test-only: terminate all PTY child processes and clear in-memory state.
    /// Disk JSON files are NOT touched (intentional — caller wants hydrate to
    /// see the persisted sessions on next refresh, simulating cold-start).
    #[cfg(feature = "test-utils")]
    pub fn kill_all_ptys_and_clear(&self) -> anyhow::Result<()> {
        let mut sessions = self.sessions.lock().map_err(|e| anyhow::anyhow!("sessions lock poisoned: {e}"))?;
        for (_id, record) in sessions.drain() {
            if let Some(live) = record.live {
                let _ = live.job.terminate();
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HookEvent {
    SessionStart,
    UserPromptSubmit,
    Notification,
    PostToolUse,
    Stop,
    SessionEnd,
    ChildExitNonZero,
    /// Frontend-driven: user pressed Esc to interrupt while Claude was processing
    /// (typically a tool call). Claude itself does not fire a Stop hook in this
    /// scenario until the user submits a follow-up prompt, so the frontend
    /// dispatches this event directly via the `mark_interrupt` Tauri command.
    UserInterrupt,
    /// Frontend-driven: user body-clicked a Resumable row to resume the
    /// session via `claude --resume`. Triggers (Resumable, ResumeClicked) -> Spawning.
    ResumeClicked,
}

#[must_use = "transition() returns the next state; discarding it is a bug"]
pub fn transition(current: State, event: HookEvent) -> State {
    use HookEvent::*;
    use State::*;
    match (current, event) {
        (_, SessionEnd) => Closed,
        (_, ChildExitNonZero) => Error,
        (Spawning, SessionStart) => Idle,
        (Idle | Waiting | Attention, UserPromptSubmit) => Processing,
        (Processing, Notification) => Attention,
        // PostToolUse from Attention transitions to Processing (user approved permission).
        (Attention, PostToolUse) => Processing,
        // PostToolUse from Processing is a no-op (tool calls during a normal
        // turn fire PostToolUse; we're already Processing). Without this arm
        // the transition() warns spuriously per tool call. Plan 5 fix.
        (Processing, PostToolUse) => Processing,
        // Stop fires both on natural turn end (Processing) and after the user
        // resolves a permission prompt (Attention).
        (Processing | Attention, Stop) => Waiting,
        (Processing, UserInterrupt) => Attention,
        (Attention, UserInterrupt) => Waiting,
        // Notification while Waiting (e.g., permission prompt arrives while
        // user is mid-think after a Stop). Plan 5 fix.
        (Waiting, Notification) => Attention,
        // User body-clicked a Resumable row → start the resume spawn.
        (Resumable, ResumeClicked) => Spawning,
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
            (Attention, Stop, Waiting),
            (Spawning, SessionEnd, Closed),
            (Idle, SessionEnd, Closed),
            (Processing, SessionEnd, Closed),
            (Closed, SessionEnd, Closed),
            (Idle, ChildExitNonZero, Error),
            (Processing, ChildExitNonZero, Error),
            (Processing, UserInterrupt, Attention),
            (Attention, UserInterrupt, Waiting),
            // Plan 5 additions:
            (Processing, PostToolUse, Processing),
            (Waiting, Notification, Attention),
            (Resumable, ResumeClicked, Spawning),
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
    fn all_undefined_non_terminal_pairs_are_noops() {
        use HookEvent::*;
        use State::*;
        let states = [Spawning, Idle, Processing, Waiting, Attention, Closed, Error, Resumable];
        let events = [SessionStart, UserPromptSubmit, Notification, PostToolUse, Stop, UserInterrupt, ResumeClicked];
        // SessionEnd and ChildExitNonZero are intentionally excluded — they apply to all
        // states by spec ("any → Closed", "any → Error") and are exhaustively covered
        // by `defined_transitions_match_table` plus the `_, SessionEnd` / `_, ChildExitNonZero`
        // arms in transition().
        let defined: std::collections::HashSet<(State, HookEvent)> =
            cases().into_iter().map(|(s, e, _)| (s, e)).collect();
        for &s in &states {
            for &e in &events {
                if defined.contains(&(s, e)) { continue; }
                assert_eq!(
                    transition(s, e), s,
                    "expected ({:?}, {:?}) to no-op", s, e
                );
            }
        }
    }
}
