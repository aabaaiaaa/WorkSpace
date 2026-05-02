//! Integration test: JobHandle wrapping CreateJobObjectW + KILL_ON_JOB_CLOSE.
//! Spawns a real `cmd /c timeout 60` child, assigns it to a job, then
//! verifies TerminateJobObject and Drop both kill the child.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::job_object::JobHandle;
use std::process::{Command, Stdio};
use std::time::Duration;

fn proc_alive(pid: u32) -> bool {
    let out = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {}", pid), "/NH"])
        .output()
        .expect("tasklist");
    let stdout = String::from_utf8_lossy(&out.stdout);
    stdout.contains(&pid.to_string())
}

#[test]
fn terminate_kills_assigned_child() {
    // Use ping as a long-lived sleep-substitute. `timeout` fails immediately
    // when stdin is redirected, but ping just busy-waits between echoes
    // regardless of stdin. `-n 60 -w 1000` ≈ 60s of life.
    let mut child = Command::new("cmd.exe")
        .args(["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn");
    let pid = child.id();
    let job = JobHandle::new().expect("job");
    job.assign_pid(pid).expect("assign");
    assert!(proc_alive(pid), "child should be alive before terminate");
    job.terminate().expect("terminate");
    std::thread::sleep(Duration::from_millis(200));
    assert!(!proc_alive(pid), "child should be dead after terminate");
    let _ = child.wait();
}

#[test]
fn drop_kills_assigned_child_via_kill_on_close() {
    // Use ping as a long-lived sleep-substitute. `timeout` fails immediately
    // when stdin is redirected, but ping just busy-waits between echoes
    // regardless of stdin. `-n 60 -w 1000` ≈ 60s of life.
    let mut child = Command::new("cmd.exe")
        .args(["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn");
    let pid = child.id();
    {
        let job = JobHandle::new().expect("job");
        job.assign_pid(pid).expect("assign");
        assert!(proc_alive(pid), "child should be alive while job lives");
    } // job drops here → CloseHandle → KILL_ON_JOB_CLOSE fires
    std::thread::sleep(Duration::from_millis(200));
    assert!(!proc_alive(pid), "child should be dead after job dropped");
    let _ = child.wait();
}
