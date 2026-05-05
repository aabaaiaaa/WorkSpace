//! Integration test for the scrollback ring buffer + get_scrollback command.
//! Spawns `cmd /c echo HELLO` via the real PTY pipeline, waits for emit,
//! then asserts get_scrollback's snapshot contains "HELLO".

#![cfg(target_os = "windows")]

use claude_multiplex_lib::pty;
use claude_multiplex_lib::scrollback::{ScrollbackBuffer, DEFAULT_CAP};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[test]
fn scrollback_captures_pty_output() {
    let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
    let (session, rx, _job) = pty::spawn(
        "cmd.exe",
        &["/c", "echo", "HELLO"],
        ".",
        &[],
        80,
        24,
        scrollback.clone(),
    )
    .expect("spawn");

    // ConPTY emits a Device Status Report query (`\x1b[6n`) at startup
    // and blocks the child until it receives a cursor-position reply.
    // Reply immediately so the child can proceed to execute `echo HELLO`.
    session.write(b"\x1b[1;1R").expect("DSR reply");

    // Drain the channel — pump thread is also writing to scrollback.
    let mut total = Vec::new();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while std::time::Instant::now() < deadline {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(chunk) => total.extend(chunk),
            Err(_) => break,
        }
    }

    let snapshot = scrollback.lock().unwrap().snapshot();
    let snap_str = String::from_utf8_lossy(&snapshot);
    assert!(snap_str.contains("HELLO"), "snapshot missing HELLO: {:?}", snap_str);
}
