use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

fn main() {
    let helper = std::env::var("FAKE_CLAUDE_HELPER")
        .ok()
        .map(PathBuf::from)
        .expect("FAKE_CLAUDE_HELPER must be set to the helper exe path");

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let line = match line { Ok(l) => l, Err(_) => break };
        let line = line.trim();
        if line.is_empty() { continue; }
        if let Some(event) = line.strip_prefix("emit-hook ") {
            let payload = serde_json::json!({
                "session_id": "claude-uuid-fixed",
                "transcript_path": "C:\\fake\\transcript.jsonl"
            });
            let mut child = Command::new(&helper)
                .arg(event)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn helper");
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(payload.to_string().as_bytes());
            }
            let _ = child.wait();
        } else if let Some(code) = line.strip_prefix("exit ") {
            let n: i32 = code.parse().unwrap_or(0);
            std::process::exit(n);
        } else {
            eprintln!("fake-claude: unknown command: {line}");
        }
    }
}
