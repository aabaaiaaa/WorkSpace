use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::env;
use std::io::Read;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
struct RuntimeJson {
    port: u16,
    token: String,
}

#[derive(Deserialize)]
struct HookStdinPayload {
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    transcript_path: Option<String>,
}

#[derive(Serialize)]
struct OutgoingPayload<'a> {
    session_id: String,
    event: &'a str,
    claude_session_id: Option<String>,
    transcript_path: Option<String>,
    ts: i128,
}

fn main() -> ExitCode {
    if let Err(e) = run() {
        // Helper exits 0 silently on any failure so Claude's behavior is unaffected.
        eprintln!("hook helper non-fatal error: {e:#}");
    }
    ExitCode::from(0)
}

fn run() -> Result<()> {
    let event_arg = env::args()
        .nth(1)
        .ok_or_else(|| anyhow!("missing event argument"))?;

    // Silently no-op when invoked outside a managed session. Claude launched directly
    // by the user (not via our app) won't have CLAUDE_MULTIPLEX_SESSION_ID set; we must
    // not emit anything to stderr in that case.
    let Ok(our_session_id) = env::var("CLAUDE_MULTIPLEX_SESSION_ID") else {
        return Ok(());
    };

    let runtime_path = runtime_json_path()?;
    let runtime: RuntimeJson = {
        let bytes = std::fs::read(&runtime_path)
            .with_context(|| format!("read {}", runtime_path.display()))?;
        serde_json::from_slice(&bytes).context("parse runtime.json")?
    };

    let mut stdin_buf = String::new();
    std::io::stdin().read_to_string(&mut stdin_buf).ok();
    let parsed: HookStdinPayload = serde_json::from_str(&stdin_buf).unwrap_or(HookStdinPayload {
        session_id: None,
        transcript_path: None,
    });

    let payload = OutgoingPayload {
        session_id: our_session_id,
        event: &event_arg,
        claude_session_id: parsed.session_id,
        transcript_path: parsed.transcript_path,
        ts: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i128).unwrap_or(0),
    };

    // Bound the helper's runtime so a stuck server can never hang Claude's hook subprocess.
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_millis(500))
        .timeout(Duration::from_secs(2))
        .build();

    let url = format!("http://127.0.0.1:{}/hook", runtime.port);
    let _ = agent
        .post(&url)
        .set("Authorization", &format!("Bearer {}", runtime.token))
        .send_json(serde_json::to_value(&payload)?);

    Ok(())
}

fn runtime_json_path() -> Result<PathBuf> {
    let base = std::env::var("LOCALAPPDATA").context("LOCALAPPDATA not set")?;
    Ok(PathBuf::from(base).join("ClaudeMultiplex").join("runtime.json"))
}
