use anyhow::Result;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::thread;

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
) -> Result<(PtySession, Receiver<Vec<u8>>)> {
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
                    if tx.send(buf[..n].to_vec()).is_err() {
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    #[cfg(windows)]
    fn spawn_cmd_echo_emits_hello() {
        let (session, rx) = spawn("cmd.exe", &["/c", "echo hello"], ".", &[], 80, 24)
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
}
