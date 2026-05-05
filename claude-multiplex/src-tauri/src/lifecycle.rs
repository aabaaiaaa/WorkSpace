use crate::state_store::Store;
use std::sync::Arc;
use std::time::Duration;

/// Callback invoked after a session is removed from the store. Production wiring
/// passes a closure that emits a Tauri `session:removed` event; tests pass a
/// recording closure that pushes session_ids into a `Vec`.
pub type RemovedEmit = Arc<dyn Fn(&str) + Send + Sync>;

/// Schedule a session record for removal 3 seconds from now. Idempotent: if the
/// record is already gone (e.g., concurrent `pty_kill` already removed it), the
/// emit callback still fires once (with the session_id) so the frontend's
/// `session:removed` listener consistently runs.
///
/// The 3-second delay matches the spec's "Row fades out and is removed from the
/// sidebar after ~3s" behavior — backend keeps the record around long enough
/// for the frontend to play its fade animation.
///
/// Implementation note: uses `std::thread::spawn` rather than `tokio::spawn` so
/// it can be called from any context. The original `tokio::spawn` version
/// panicked when invoked from `spawn_pty`'s emitter thread (a std::thread, not
/// in a tokio runtime) on PTY EOF.
pub fn schedule_removal(store: Arc<Store>, emit: RemovedEmit, session_id: String) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let _was_present = store
            .sessions
            .lock()
            .map(|mut sessions| sessions.remove(&session_id).is_some())
            .unwrap_or(false);
        // Defensive: dispatch_event already deleted the file when state went
        // Closed/Error, but a crash window between dispatch and timer fire
        // would leave the file around. Idempotent — no-op if already gone.
        if let Err(e) = crate::persistence::delete(&session_id) {
            tracing::warn!(error = ?e, session = %session_id, "persistence::delete in schedule_removal failed");
        }
        emit(&session_id);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
    use crate::state_store::{SessionRecord, State, Store};
    use std::sync::Mutex;

    #[tokio::test]
    async fn removal_timer_fires_and_calls_emit() {
        // Spawn a real (cheap) PTY so SessionRecord has a valid pty field.
        let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
        let (pty_session, _rx, job) = crate::pty::spawn(
            "cmd.exe",
            &["/c", "timeout", "30"],
            ".",
            &[],
            80,
            24,
            scrollback.clone(),
        )
        .expect("spawn placeholder PTY");

        let store = Arc::new(Store::new());
        let session_id = "test-removal".to_string();
        let pid = pty_session.pid().unwrap_or(0);
        store.sessions.lock().unwrap().insert(
            session_id.clone(),
            SessionRecord {
                state: State::Closed,
                last_event_at_ms: crate::state_store::now_ms(),
                claude_session_id: None,
                name: "placeholder".to_string(),
                cwd: ".".to_string(),
                cmd: "cmd.exe".to_string(),
                args: vec!["/c".to_string(), "timeout".to_string(), "30".to_string()],
                env: vec![],
                live: Some(crate::state_store::LiveSession {
                    pty: pty_session,
                    ready: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
                    job,
                    scrollback,
                    pid,
                }),
            },
        );

        let recorded: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let recorded_clone = recorded.clone();
        let emit: RemovedEmit = Arc::new(move |id| {
            recorded_clone.lock().unwrap().push(id.to_string());
        });

        schedule_removal(store.clone(), emit, session_id.clone());

        // Wait long enough for the 3-second timer to fire plus a margin.
        tokio::time::sleep(Duration::from_millis(3500)).await;

        // Cleanup: kill the PTY in case it's still in the store (it shouldn't be).
        if let Some(record) = store.sessions.lock().unwrap().remove(&session_id) {
            if let Some(live) = record.live {
                let _ = live.pty.kill();
            }
        }

        assert_eq!(*recorded.lock().unwrap(), vec![session_id.clone()]);
        assert!(store.sessions.lock().unwrap().get(&session_id).is_none());
    }

    #[tokio::test]
    async fn removal_emit_fires_even_if_already_removed() {
        let store = Arc::new(Store::new());
        let session_id = "phantom".to_string();
        // Don't insert anything — we simulate a record that was already removed
        // by a concurrent `pty_kill`. emit should still fire once.

        let recorded: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let recorded_clone = recorded.clone();
        let emit: RemovedEmit = Arc::new(move |id| {
            recorded_clone.lock().unwrap().push(id.to_string());
        });

        schedule_removal(store, emit, session_id.clone());
        tokio::time::sleep(Duration::from_millis(3500)).await;

        assert_eq!(*recorded.lock().unwrap(), vec![session_id]);
    }
}
