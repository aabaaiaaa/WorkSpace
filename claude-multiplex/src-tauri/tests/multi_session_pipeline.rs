//! Integration test: spawn the hook_server once, drive two fake-claude instances
//! concurrently with different CLAUDE_MULTIPLEX_SESSION_IDs, assert each session's
//! state machine transitions independently with no crosstalk.

use claude_multiplex_lib::hook_server;
use claude_multiplex_lib::pty;
use claude_multiplex_lib::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
use claude_multiplex_lib::state_store::{self, LiveSession, SessionRecord, State, Store};
use claude_multiplex_lib::lifecycle;

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn helper_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("target")
        .join("debug")
        .join("claude-multiplex-hook.exe")
}

fn fake_claude_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("target")
        .join("debug")
        .join("fake-claude.exe")
}

fn insert_placeholder_session(store: &Store, session_id: &str) {
    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let (pty_session, _rx, job) = pty::spawn(
        "cmd.exe",
        &["/c", "timeout", "30"],
        ".",
        &[],
        80,
        24,
        scrollback.clone(),
    )
    .expect("spawn placeholder PTY");
    let pid = pty_session.pid().unwrap_or(0);
    store.sessions.lock().unwrap().insert(
        session_id.to_string(),
        SessionRecord {
            state: State::Spawning,
            last_event_at_ms: state_store::now_ms(),
            claude_session_id: None,
            name: "placeholder".to_string(),
            cwd: ".".to_string(),
            cmd: "cmd.exe".to_string(),
            args: vec!["/c".to_string(), "timeout".to_string(), "30".to_string()],
            env: vec![],
            live: Some(LiveSession {
                pty: pty_session,
                ready: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
                job,
                scrollback,
                pid,
            }),
        },
    );
}

#[tokio::test]
async fn two_sessions_route_independently() {
    let temp = tempfile::TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", temp.path());

    let store = Arc::new(Store::new());
    let session_a = "session-a-uuid".to_string();
    let session_b = "session-b-uuid".to_string();
    insert_placeholder_session(&store, &session_a);
    insert_placeholder_session(&store, &session_b);

    let captured: Arc<Mutex<Vec<(String, State)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = captured.clone();
    let emit: hook_server::EmitFn = Arc::new(move |change| {
        captured_clone
            .lock()
            .unwrap()
            .push((change.session_id, change.state));
    });

    // Recording removed_emit so the test doesn't crash when SessionEnd transitions
    // schedule removals against a real (non-Tauri) Store.
    let removed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let removed_clone = removed.clone();
    let removed_emit: lifecycle::RemovedEmit = Arc::new(move |id| {
        removed_clone.lock().unwrap().push(id.to_string());
    });

    let _handle = hook_server::start(store.clone(), emit, removed_emit)
        .await
        .expect("start server");

    // Drive session A: SessionStart -> UserPromptSubmit -> Stop
    let mut fake_a = tokio::task::spawn_blocking({
        let helper = helper_exe();
        let fake = fake_claude_exe();
        let session_id = session_a.clone();
        let local = temp.path().to_path_buf();
        move || {
            let mut child = Command::new(fake)
                .env("CLAUDE_MULTIPLEX_SESSION_ID", &session_id)
                .env("FAKE_CLAUDE_HELPER", helper)
                .env("LOCALAPPDATA", local)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn fake-claude A");
            {
                let stdin = child.stdin.as_mut().expect("stdin A");
                writeln!(stdin, "emit-hook SessionStart").unwrap();
                writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
                writeln!(stdin, "emit-hook Stop").unwrap();
                writeln!(stdin, "exit 0").unwrap();
            }
            let _ = child.wait();
        }
    });

    // Drive session B: SessionStart -> UserPromptSubmit -> Notification
    let mut fake_b = tokio::task::spawn_blocking({
        let helper = helper_exe();
        let fake = fake_claude_exe();
        let session_id = session_b.clone();
        let local = temp.path().to_path_buf();
        move || {
            let mut child = Command::new(fake)
                .env("CLAUDE_MULTIPLEX_SESSION_ID", &session_id)
                .env("FAKE_CLAUDE_HELPER", helper)
                .env("LOCALAPPDATA", local)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn fake-claude B");
            {
                let stdin = child.stdin.as_mut().expect("stdin B");
                writeln!(stdin, "emit-hook SessionStart").unwrap();
                writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
                writeln!(stdin, "emit-hook Notification").unwrap();
                writeln!(stdin, "exit 0").unwrap();
            }
            let _ = child.wait();
        }
    });

    let _ = (&mut fake_a).await;
    let _ = (&mut fake_b).await;

    tokio::time::sleep(Duration::from_millis(500)).await;

    let states = captured.lock().unwrap().clone();
    let states_a: Vec<State> = states.iter().filter(|(id, _)| id == &session_a).map(|(_, s)| *s).collect();
    let states_b: Vec<State> = states.iter().filter(|(id, _)| id == &session_b).map(|(_, s)| *s).collect();

    use State::*;
    assert_eq!(states_a, vec![Idle, Processing, Waiting], "session A transitions");
    assert_eq!(states_b, vec![Idle, Processing, Attention], "session B transitions");

    // Cleanup placeholder PTYs.
    let mut sessions = store.sessions.lock().unwrap();
    if let Some(record) = sessions.remove(&session_a) {
        if let Some(live) = record.live {
            let _ = live.pty.kill();
        }
    }
    if let Some(record) = sessions.remove(&session_b) {
        if let Some(live) = record.live {
            let _ = live.pty.kill();
        }
    }
}
