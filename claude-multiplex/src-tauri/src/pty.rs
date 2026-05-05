use anyhow::Result;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::thread;

use crate::job_object::JobHandle;
use crate::scrollback::ScrollbackBuffer;

pub struct PtySession {
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>,
}

pub fn spawn(
    cmd: &str,
    args: &[&str],
    cwd: &str,
    env: &[(String, String)],
    cols: u16,
    rows: u16,
    scrollback: Arc<Mutex<ScrollbackBuffer>>,
) -> Result<(PtySession, Receiver<Vec<u8>>, Arc<JobHandle>)> {
    let pty_system = native_pty_system();
    let pair = pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })?;

    let mut command = CommandBuilder::new(cmd);
    for a in args {
        command.arg(a);
    }
    if !cwd.is_empty() {
        command.cwd(cwd);
    }
    for (k, v) in env {
        command.env(k, v);
    }

    let child = pair.slave.spawn_command(command)?;
    drop(pair.slave); // closes the slave end on the parent side

    // Acquire the child's PID and bind it to a fresh JobHandle BEFORE the
    // child has a chance to spawn descendants. KILL_ON_JOB_CLOSE then
    // ensures dropping the JobHandle (or terminate()) tears down the entire
    // process tree atomically.
    let pid = child
        .process_id()
        .ok_or_else(|| anyhow::anyhow!("could not get PTY child PID"))?;
    tracing::info!(pid, cmd = %cmd, "pty child spawned");
    let job = Arc::new(JobHandle::new()?);
    job.assign_pid(pid)?;

    // Spawn a watcher thread that blocks on the child's exit handle. When the
    // immediate PTY child dies (clean exit OR external Task Manager kill OR
    // any other reason), the watcher calls job.terminate() to reap any
    // descendants still in the job. That in turn closes their handles to the
    // PTY's slave, the master's reader sees EOF, the pump thread exits, and
    // the spawn_pty emitter thread's post-EOF logic dispatches the state
    // change. Without this watcher, an external kill of the immediate child
    // leaves descendants alive holding the slave open, blocking PTY EOF and
    // stranding the row in its previous state.
    {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
        };
        let job_for_watcher = Arc::clone(&job);
        thread::spawn(move || {
            let h = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            if h.is_null() {
                tracing::warn!(pid, "child watcher: OpenProcess failed");
                return;
            }
            let result = unsafe { WaitForSingleObject(h, INFINITE) };
            unsafe { CloseHandle(h) };
            if result == WAIT_OBJECT_0 {
                tracing::info!(
                    pid,
                    "child watcher: child exited; terminating job to reap survivors"
                );
                if let Err(e) = job_for_watcher.terminate() {
                    tracing::warn!(pid, error = ?e, "child watcher: job.terminate failed");
                }
            } else {
                tracing::warn!(pid, result, "child watcher: WaitForSingleObject unexpected result");
            }
        });
    }

    let writer = pair.master.take_writer()?;
    let mut reader = pair.master.try_clone_reader()?;
    let master_box = pair.master;

    let (tx, rx) = channel::<Vec<u8>>();
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break, // EOF
                Ok(n) => {
                    let chunk = buf[..n].to_vec();
                    // Capture into scrollback BEFORE the channel send so a slow
                    // receiver (or one that drops the channel) doesn't lose the
                    // bytes from the snapshot history.
                    match scrollback.lock() {
                        Ok(mut sb) => sb.push(&chunk),
                        Err(_) => {
                            tracing::warn!("scrollback mutex poisoned; dropping chunk from history");
                        }
                    }
                    if tx.send(chunk).is_err() {
                        break; // receiver dropped
                    }
                }
                Err(_) => break,
            }
        }
    });

    Ok((
        PtySession {
            master: Arc::new(Mutex::new(master_box)),
            writer: Arc::new(Mutex::new(writer)),
            child: Arc::new(Mutex::new(child)),
        },
        rx,
        job,
    ))
}

impl PtySession {
    pub fn write(&self, bytes: &[u8]) -> Result<()> {
        let mut w = self.writer.lock().unwrap();
        w.write_all(bytes)?;
        w.flush()?;
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        let m = self.master.lock().unwrap();
        m.resize(PtySize {
            cols,
            rows,
            pixel_width: 0,
            pixel_height: 0,
        })?;
        Ok(())
    }

    pub fn kill(&self) -> Result<()> {
        let mut c = self.child.lock().unwrap();
        c.kill()?;
        Ok(())
    }

    /// Block until the child process exits, returning its exit code (0 for clean
    /// exit, non-zero for crash/kill). Returns `None` if the underlying mutex is
    /// poisoned or the child handle is gone — callers treat that as "unknown,
    /// assume non-zero".
    pub fn wait_exit_code(&self) -> Option<i32> {
        let mut child = self.child.lock().ok()?;
        let status = child.wait().ok()?;
        Some(status.exit_code() as i32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scrollback::DEFAULT_CAP;
    use std::time::Duration;

    #[test]
    #[cfg(windows)]
    fn spawn_cmd_echo_emits_hello() {
        let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
        let (session, rx, _job) = spawn(
            "cmd.exe",
            &["/c", "echo hello"],
            ".",
            &[],
            80,
            24,
            scrollback,
        )
        .expect("spawn cmd");
        // ConPTY emits a Device Status Report query (`\x1b[6n`) at startup
        // and blocks the child until it receives a cursor-position reply.
        // A real terminal emulator (xterm.js in the app) responds
        // automatically; in this unit test we synthesize the reply.
        session
            .write(b"\x1b[1;1R")
            .expect("write DSR response");
        // Drain output until we see "hello" or the deadline passes. Don't
        // break on a single timeout — the DSR response and the actual
        // stdout arrive in separate chunks with a small gap between.
        let mut all = Vec::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while std::time::Instant::now() < deadline {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                all.extend(chunk);
                if String::from_utf8_lossy(&all).to_lowercase().contains("hello") {
                    break;
                }
            }
        }
        let s = String::from_utf8_lossy(&all);
        assert!(
            s.to_lowercase().contains("hello"),
            "expected 'hello' in output, got: {:?}",
            s
        );
    }

    #[test]
    #[cfg(windows)]
    fn child_exit_code_captured() {
        // Spawn a process that exits with a known non-zero code.
        let scrollback = Arc::new(Mutex::new(ScrollbackBuffer::new(DEFAULT_CAP)));
        let (session, rx, _job) = spawn(
            "cmd.exe",
            &["/c", "exit 7"],
            ".",
            &[],
            80,
            24,
            scrollback,
        )
        .expect("spawn cmd /c exit 7");

        // ConPTY sends a DSR probe (\x1b[6n) at startup and blocks the child
        // until it receives a cursor-position reply. Reply immediately so the
        // child can proceed to execute `exit 7`.
        session.write(b"\x1b[1;1R").expect("write DSR response");

        // Drain stdout until EOF so the child has actually exited.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while std::time::Instant::now() < deadline {
            if rx.recv_timeout(std::time::Duration::from_millis(200)).is_err() {
                break;
            }
        }

        let code = session.wait_exit_code();
        assert_eq!(code, Some(7), "expected exit code 7, got {code:?}");
    }
}
