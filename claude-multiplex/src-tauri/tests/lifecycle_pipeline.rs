//! Integration test: spawn one fake-claude, send SessionEnd, assert the state
//! transitions through Closed and that schedule_removal fires session:removed
//! after ~3 seconds.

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
        .join("..").join("target").join("debug").join("claude-multiplex-hook.exe")
}

fn fake_claude_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..").join("target").join("debug").join("fake-claude.exe")
}

#[tokio::test]
async fn session_end_triggers_removal_after_3s() {
    let temp = tempfile::TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", temp.path());

    let store = Arc::new(Store::new());
    let session_id = "lifecycle-session".to_string();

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
        session_id.clone(),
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

    let captured: Arc<Mutex<Vec<(String, State)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = captured.clone();
    let emit: hook_server::EmitFn = Arc::new(move |change| {
        captured_clone.lock().unwrap().push((change.session_id, change.state));
    });

    let removed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let removed_clone = removed.clone();
    let removed_emit: lifecycle::RemovedEmit = Arc::new(move |id| {
        removed_clone.lock().unwrap().push(id.to_string());
    });

    let _handle = hook_server::start(store.clone(), emit, removed_emit)
        .await
        .expect("start server");

    // Drive: SessionStart -> SessionEnd -> exit.
    tokio::task::spawn_blocking({
        let helper = helper_exe();
        let fake = fake_claude_exe();
        let session_id = session_id.clone();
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
                .expect("spawn fake-claude");
            {
                let stdin = child.stdin.as_mut().expect("stdin");
                writeln!(stdin, "emit-hook SessionStart").unwrap();
                writeln!(stdin, "emit-hook SessionEnd").unwrap();
                writeln!(stdin, "exit 0").unwrap();
            }
            let _ = child.wait();
        }
    })
    .await
    .expect("fake-claude task");

    // Wait for the state event + the 3-second removal timer.
    tokio::time::sleep(Duration::from_millis(3500)).await;

    let states: Vec<State> = captured
        .lock()
        .unwrap()
        .iter()
        .filter(|(id, _)| id == &session_id)
        .map(|(_, s)| *s)
        .collect();
    assert_eq!(states, vec![State::Idle, State::Closed]);

    let removed_ids = removed.lock().unwrap().clone();
    assert_eq!(removed_ids, vec![session_id.clone()], "expected removal emit");

    assert!(
        store.sessions.lock().unwrap().get(&session_id).is_none(),
        "expected record to be removed after 3s timer"
    );

    // Cleanup is implicit (record is gone). Nothing left to kill.
    let _ = session_id;
}
