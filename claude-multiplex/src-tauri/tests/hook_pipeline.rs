//! End-to-end pipeline test: spawns hook_server + fake-claude, drives the script,
//! and asserts state_store transitions match the table.

use claude_multiplex_lib::hook_server;
use claude_multiplex_lib::pty;
use claude_multiplex_lib::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
use claude_multiplex_lib::state_store::{LiveSession, SessionRecord, State, Store};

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

#[tokio::test]
async fn full_pipeline_transitions_match() {
    // Isolate LOCALAPPDATA so we don't touch the user's real runtime.json.
    let temp = tempfile::TempDir::new().expect("tempdir");
    std::env::set_var("LOCALAPPDATA", temp.path());

    let store = Arc::new(Store::new());
    let session_id = "test-session-1".to_string();

    // Spawn a trivial long-running PTY child so SessionRecord has a real pty.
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
    {
        let mut sessions = store.sessions.lock().unwrap();
        sessions.insert(
            session_id.clone(),
            SessionRecord {
                state: State::Spawning,
                last_event_at_ms: claude_multiplex_lib::state_store::now_ms(),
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

    let captured: Arc<Mutex<Vec<(String, State)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = captured.clone();
    let emit: hook_server::EmitFn = Arc::new(move |change| {
        captured_clone
            .lock()
            .unwrap()
            .push((change.session_id, change.state));
    });

    let removed_emit: claude_multiplex_lib::lifecycle::RemovedEmit =
        std::sync::Arc::new(|_id: &str| {});
    let _handle = hook_server::start(store.clone(), emit, removed_emit)
        .await
        .expect("start server");

    let localappdata_path = temp.path().to_path_buf();
    let session_id_clone = session_id.clone();

    // Run fake-claude in a spawn_blocking so we don't block the tokio executor
    // (axum needs it to accept incoming hook connections from the helper).
    tokio::task::spawn_blocking(move || {
        let mut fake = Command::new(fake_claude_exe())
            .env("CLAUDE_MULTIPLEX_SESSION_ID", &session_id_clone)
            .env("FAKE_CLAUDE_HELPER", helper_exe())
            .env("LOCALAPPDATA", &localappdata_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn fake-claude");

        {
            let stdin = fake.stdin.as_mut().expect("stdin");
            writeln!(stdin, "emit-hook SessionStart").unwrap();
            writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
            writeln!(stdin, "emit-hook Notification").unwrap();
            writeln!(stdin, "emit-hook UserPromptSubmit").unwrap();
            writeln!(stdin, "emit-hook Stop").unwrap();
            writeln!(stdin, "emit-hook SessionEnd").unwrap();
            writeln!(stdin, "exit 0").unwrap();
        }

        let _ = fake.wait().expect("fake exits");
    })
    .await
    .expect("spawn_blocking");

    // Allow the final hook to flush through axum + emit callback.
    tokio::time::sleep(Duration::from_millis(300)).await;

    let states: Vec<State> = captured
        .lock()
        .unwrap()
        .iter()
        .map(|(_id, s)| *s)
        .collect();

    use State::*;
    assert_eq!(
        states,
        vec![Idle, Processing, Attention, Processing, Waiting, Closed],
        "transition sequence mismatch (got {states:?})"
    );

    // Cleanup: kill the placeholder PTY.
    let mut sessions = store.sessions.lock().unwrap();
    if let Some(record) = sessions.remove(&session_id) {
        if let Some(live) = record.live {
            let _ = live.pty.kill();
        }
    }
}
