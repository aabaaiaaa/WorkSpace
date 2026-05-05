//! Dispatch helper: extracts the "lock store, run state-machine transition,
//! emit StateChange, schedule_removal on Closed/Error" block that today
//! lives triplicated in hook_server::handle_hook, commands::mark_interrupt,
//! and commands::pty_kill.

use crate::hook_server::{EmitFn, StateChange};
use crate::lifecycle::{self, RemovedEmit};
use crate::state_store::{self, HookEvent, State, Store};
use std::sync::Arc;

pub fn dispatch_event(
    store: &Arc<Store>,
    session_id: &str,
    event: HookEvent,
    claude_session_id_override: Option<String>,
    emit: &EmitFn,
    removed_emit: &RemovedEmit,
) -> Option<StateChange> {
    let mut sessions = store.sessions.lock().expect("store mutex");
    let record = sessions.get_mut(session_id)?;
    let new_state = state_store::transition(record.state, event);
    record.state = new_state;
    record.last_event_at_ms = state_store::now_ms();
    if record.claude_session_id.is_none() {
        if let Some(cs) = claude_session_id_override {
            record.claude_session_id = Some(cs);
        }
    }
    let change = StateChange {
        session_id: session_id.to_string(),
        state: new_state,
        claude_session_id: record.claude_session_id.clone(),
    };

    // Persistence: snapshot the record's persisted fields BEFORE dropping the lock.
    // For non-terminal states we'll write; for Closed/Error we'll delete instead.
    let persisted = if matches!(new_state, State::Closed | State::Error) {
        None  // signals delete below
    } else {
        Some(crate::persistence::PersistedSession {
            session_id: session_id.to_string(),
            claude_session_id: record.claude_session_id.clone(),
            name: record.name.clone(),
            cwd: record.cwd.clone(),
            cmd: record.cmd.clone(),
            args: record.args.clone(),
            env: record.env.clone(),
            last_event_at_ms: record.last_event_at_ms,
            state: format!("{:?}", new_state).to_lowercase(),
        })
    };

    drop(sessions);
    emit(change.clone());

    if matches!(new_state, State::Closed | State::Error) {
        if let Err(e) = crate::persistence::delete(session_id) {
            tracing::warn!(error = ?e, session = session_id, "persistence::delete failed");
        }
        lifecycle::schedule_removal(store.clone(), removed_emit.clone(), session_id.to_string());
    } else if let Some(p) = persisted {
        if let Err(e) = crate::persistence::write(&p) {
            tracing::warn!(error = ?e, session = session_id, "persistence::write failed");
        }
    }

    Some(change)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pty;
    use crate::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
    use crate::state_store::SessionRecord;
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let prev = std::env::var("LOCALAPPDATA").ok();
        std::env::set_var("LOCALAPPDATA", dir.path());
        f();
        match prev {
            Some(v) => std::env::set_var("LOCALAPPDATA", v),
            None => std::env::remove_var("LOCALAPPDATA"),
        }
    }

    fn placeholder_record() -> SessionRecord {
        let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
        let (pty_session, _rx, job) = pty::spawn(
            "cmd.exe",
            &["/c", "ping", "-n", "30", "-w", "1000", "127.0.0.1"],
            ".",
            &[],
            80,
            24,
            scrollback.clone(),
        )
        .expect("placeholder PTY");
        let pid = pty_session.pid().unwrap_or(0);
        SessionRecord {
            state: State::Idle,
            last_event_at_ms: state_store::now_ms(),
            claude_session_id: None,
            name: "placeholder".to_string(),
            cwd: ".".to_string(),
            cmd: "cmd.exe".to_string(),
            args: vec!["/c".to_string(), "ping".to_string(), "-n".to_string(), "30".to_string(), "-w".to_string(), "1000".to_string(), "127.0.0.1".to_string()],
            env: vec![],
            live: Some(crate::state_store::LiveSession {
                pty: pty_session,
                ready: Arc::new(AtomicBool::new(true)),
                job,
                scrollback,
                pid,
            }),
        }
    }

    #[test]
    fn dispatch_unknown_session_returns_none() {
        let store = Arc::new(Store::new());
        let emit: EmitFn = Arc::new(|_change| {});
        let removed_emit: RemovedEmit = Arc::new(|_id| {});
        let result = dispatch_event(
            &store,
            "ghost",
            HookEvent::Stop,
            None,
            &emit,
            &removed_emit,
        );
        assert!(result.is_none());
    }

    #[test]
    fn dispatch_emits_state_change_on_known_session() {
        with_tmp_local_appdata(|| {
            let store = Arc::new(Store::new());
            store.sessions.lock().unwrap().insert("s1".to_string(), placeholder_record());

            let recorded: Arc<Mutex<Vec<StateChange>>> = Arc::new(Mutex::new(Vec::new()));
            let recorded_clone = recorded.clone();
            let emit: EmitFn = Arc::new(move |c| recorded_clone.lock().unwrap().push(c));
            let removed_emit: RemovedEmit = Arc::new(|_id| {});

            let result = dispatch_event(
                &store,
                "s1",
                HookEvent::UserPromptSubmit,
                None,
                &emit,
                &removed_emit,
            );
            assert!(result.is_some());
            assert_eq!(result.unwrap().state, State::Processing);
            assert_eq!(recorded.lock().unwrap().len(), 1);

            // Cleanup
            let removed = store.sessions.lock().unwrap().remove("s1");
            if let Some(rec) = removed {
                if let Some(live) = rec.live {
                    let _ = live.pty.kill();
                }
            }
        });
    }

    #[test]
    fn dispatch_schedules_removal_on_closed() {
        with_tmp_local_appdata(|| {
            let store = Arc::new(Store::new());
            store.sessions.lock().unwrap().insert("s1".to_string(), placeholder_record());

            let removed_calls: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let removed_clone = removed_calls.clone();
            let emit: EmitFn = Arc::new(|_c| {});
            let removed_emit: RemovedEmit = Arc::new(move |id| {
                removed_clone.lock().unwrap().push(id.to_string());
            });

            let _ = dispatch_event(
                &store,
                "s1",
                HookEvent::SessionEnd,
                None,
                &emit,
                &removed_emit,
            );

            // schedule_removal fires after 3s; wait for it.
            std::thread::sleep(std::time::Duration::from_millis(3500));
            assert_eq!(*removed_calls.lock().unwrap(), vec!["s1".to_string()]);
        });
    }
}
