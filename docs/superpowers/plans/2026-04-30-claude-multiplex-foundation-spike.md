# Claude Multiplex — Plan 1: Foundation & Day-1 Spike

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the minimum Tauri app needed to validate that xterm.js + ConPTY + `claude.exe` interoperate correctly, and run a manual verification checklist confirming the spec's core assumptions about TUI behavior, image paste via `@<path>`, and `claude --resume` output.

**Architecture:** Tauri 2 desktop app. Rust backend hosts a PTY manager built on `portable-pty` (which uses Windows ConPTY natively). Frontend is vanilla TypeScript + Vite + xterm.js (WebGL renderer + fit addon) — no UI framework yet, to keep the spike lean. Backend exposes Tauri commands for spawning, writing to, and resizing a PTY; emits events for stdout bytes. Frontend wires one xterm pane to one PTY session via a tiny control bar (cwd + args + Spawn).

**Tech Stack:** Tauri 2 · Rust 1.82+ · `portable-pty` 0.9 · `tokio` 1 · `anyhow` 1 · `uuid` 1 · TypeScript 5 · Vite 5 · `@xterm/xterm` 5 · `@xterm/addon-fit` 0.10 · `@xterm/addon-webgl` 0.18

**Spec reference:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`

**Scope of this plan:**
- **In:** Tauri scaffold, PTY manager, single-session spawn loop with control bar (cwd + args), image paste handler, manual spike checklist with documented results.
- **Out:** Hooks, state machine, sidebar, multi-pane grid, repo discovery, settings, onboarding, persistence, resume picker. (Plans 2–4.)

---

## File Structure

This plan creates a new directory `claude-multiplex/` under the workspace root containing the Tauri project.

```
claude-multiplex/
├── package.json                  Frontend deps + Tauri scripts
├── tsconfig.json
├── vite.config.ts
├── index.html
├── src/                          Frontend
│   ├── main.ts                   Entry; mounts xterm; wires control bar + IPC
│   ├── terminal.ts               xterm.js setup helper
│   ├── paste.ts                  Image paste detection
│   └── styles.css
└── src-tauri/                    Rust backend
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── build.rs
    ├── icons/                    Standard Tauri icon set
    └── src/
        ├── main.rs               Thin entry: calls run()
        ├── lib.rs                run(): app builder, command registration
        ├── pty.rs                PTY manager: spawn, read, write, resize, kill
        ├── commands.rs           Tauri commands (thin wrappers over pty + paths)
        └── paths.rs              Resolve %LOCALAPPDATA%\ClaudeMultiplex paths
```

**Responsibilities:**
- `pty.rs` owns the PTY abstraction. Pure logic, unit-testable against a fake command.
- `commands.rs` is the Tauri command surface. Thin orchestration; depends on `pty` and `paths`.
- `paths.rs` is pure path resolution + directory creation.
- `lib.rs` is app initialization and dependency injection; no business logic.
- `main.ts` wires everything together; small and readable.
- `terminal.ts` and `paste.ts` are reusable helpers, kept out of `main.ts` so each file has one job.

---

## Task 1: Initialize Tauri 2 project

**Files:**
- Create: `claude-multiplex/` (entire scaffold via `npm create`)

- [ ] **Step 1: Create the Tauri project via the official scaffold (non-interactive)**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
npm create tauri-app@latest -- claude-multiplex -m npm -t vanilla-ts --identifier com.claudemultiplex.app -y
```

Expected: a new directory `claude-multiplex/` is created with the standard Tauri 2 vanilla-ts scaffold (frontend in `src/`, Rust in `src-tauri/`).

- [ ] **Step 2: Install frontend dependencies**

```bash
cd claude-multiplex
npm install
```

Expected: completes without errors. `node_modules/` and `package-lock.json` appear.

- [ ] **Step 3: Verify Rust toolchain and Tauri CLI work**

```bash
cd claude-multiplex
npm run tauri info
```

Expected output includes:
- `Rust` version `1.82+`
- `tauri-cli` version `2.x`
- No red errors. (If WebView2 is missing, the message will say so — install Microsoft Edge WebView2 Runtime and re-run.)

- [ ] **Step 4: Add a project-local cargo config**

Create `claude-multiplex/.cargo/config.toml` with:

```toml
[http]
# Disable certificate revocation checking. Required when building behind
# corporate SSL inspection that blocks OCSP/CRL traffic; without this,
# cargo fails with CRYPT_E_NO_REVOCATION_CHECK on Windows. This is a
# build-time-only setting and does not affect the resulting binary.
check-revoke = false
```

This is harmless on networks where revocation checking would have worked, and necessary on enterprise-managed Windows machines with SSL inspection. Skipping this step typically causes `cargo check`/`cargo build` to fail when fetching crates from `crates.io`.

- [ ] **Step 5: Verify the Rust side compiles**

**IMPORTANT — do NOT run `npm run tauri dev`.** That opens an interactive window and will hang in non-interactive shells. Verify the build with `cargo check` instead:

```bash
cd claude-multiplex
cargo check --manifest-path src-tauri/Cargo.toml
```

Expected: completes with no errors. (Compile warnings are fine; errors are not.) First run will fetch and compile all transitive Tauri dependencies and may take 2–3 minutes. Subsequent runs are seconds.

- [ ] **Step 6: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex
git commit -m "scaffold: tauri 2 vanilla-ts app"
```

---

## Task 2: Strip default template down to a blank window

**Files:**
- Modify: `claude-multiplex/src/main.ts`
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/styles.css`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Replace `claude-multiplex/src/main.ts` with a minimal stub**

```ts
window.addEventListener("DOMContentLoaded", () => {
  const app = document.getElementById("app");
  if (app) app.textContent = "Claude Multiplex (spike)";
});
```

- [ ] **Step 2: Replace `claude-multiplex/index.html` with minimal markup**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Claude Multiplex</title>
    <link rel="stylesheet" href="/src/styles.css" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

- [ ] **Step 3: Replace `claude-multiplex/src/styles.css` with a dark base**

```css
html, body {
  margin: 0;
  height: 100%;
  background: #1e1e1e;
  color: #d4d4d4;
  font-family: system-ui, sans-serif;
}
#app { padding: 16px; }
```

- [ ] **Step 4: Remove the `greet` command from `claude-multiplex/src-tauri/src/lib.rs`**

Replace the entire file contents with:

```rust
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 5: Run dev mode and verify**

```bash
cd claude-multiplex
npm run tauri dev
```

Expected: window shows "Claude Multiplex (spike)" on a dark background. No greet input present. No console errors.

- [ ] **Step 6: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex
git commit -m "strip: remove default greet sample, set minimal dark theme"
```

---

## Task 3: Mount xterm.js with local echo

**Files:**
- Modify: `claude-multiplex/package.json` (via npm install)
- Create: `claude-multiplex/src/terminal.ts`
- Modify: `claude-multiplex/src/main.ts`
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Install xterm dependencies**

```bash
cd claude-multiplex
npm install --save @xterm/xterm @xterm/addon-fit @xterm/addon-webgl
```

Expected: three packages installed. `package.json` shows them under `dependencies`.

- [ ] **Step 2: Create `claude-multiplex/src/terminal.ts`**

```ts
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

export interface TerminalHandle {
  term: Terminal;
  fit: FitAddon;
}

export function mountTerminal(container: HTMLElement): TerminalHandle {
  const term = new Terminal({
    fontFamily: "Cascadia Mono, Consolas, monospace",
    fontSize: 13,
    theme: { background: "#1e1e1e", foreground: "#d4d4d4" },
    cursorBlink: true,
    convertEol: false,
    scrollback: 100_000,
  });

  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(container);

  try {
    term.loadAddon(new WebglAddon());
  } catch (e) {
    console.warn("WebGL addon failed; falling back to canvas/dom renderer", e);
  }

  fit.fit();
  window.addEventListener("resize", () => fit.fit());

  return { term, fit };
}
```

- [ ] **Step 3: Replace `claude-multiplex/src/main.ts` to mount the terminal with local echo**

```ts
import { mountTerminal } from "./terminal";

window.addEventListener("DOMContentLoaded", () => {
  const container = document.getElementById("term");
  if (!container) throw new Error("missing #term");
  const { term } = mountTerminal(container);
  term.writeln("Claude Multiplex spike — terminal mounted.");
  term.writeln("Local echo only (no PTY connected yet). Type to test.");
  term.write("$ ");
  term.onData(data => term.write(data));
});
```

- [ ] **Step 4: Update `claude-multiplex/index.html` to provide the term container**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Claude Multiplex</title>
    <link rel="stylesheet" href="/src/styles.css" />
  </head>
  <body>
    <div id="term"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

- [ ] **Step 5: Update `claude-multiplex/src/styles.css`**

```css
html, body {
  margin: 0;
  height: 100%;
  background: #1e1e1e;
  color: #d4d4d4;
  font-family: system-ui, sans-serif;
  overflow: hidden;
}
#term {
  height: 100vh;
  padding: 8px;
  box-sizing: border-box;
}
```

- [ ] **Step 6: Run and verify**

```bash
npm run tauri dev
```

Expected: window shows the xterm terminal with "Claude Multiplex spike — terminal mounted." and a `$ ` prompt. Typing letters echoes them locally. No console errors. Window resize causes the terminal to reflow.

- [ ] **Step 7: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex
git commit -m "feat: mount xterm.js with WebGL renderer and local echo"
```

---

## Task 4: PTY manager (Rust) with unit test

**Files:**
- Modify: `claude-multiplex/src-tauri/Cargo.toml`
- Create: `claude-multiplex/src-tauri/src/pty.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add Rust dependencies in `claude-multiplex/src-tauri/Cargo.toml`**

Add the following to the `[dependencies]` section (keeping existing entries untouched):

```toml
portable-pty = "0.9"
anyhow = "1"
uuid = { version = "1", features = ["v4"] }
```

- [ ] **Step 2: Create `claude-multiplex/src-tauri/src/pty.rs` with the PTY manager**

```rust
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
```

- [ ] **Step 3: Wire `pty` module into `claude-multiplex/src-tauri/src/lib.rs`**

Replace the file contents with:

```rust
mod pty;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 4: Run the unit test**

```bash
cd claude-multiplex/src-tauri
cargo test --lib pty::tests::spawn_cmd_echo_emits_hello -- --nocapture
```

Expected: `test pty::tests::spawn_cmd_echo_emits_hello ... ok`. The test spawns `cmd.exe /c echo hello`, reads output via the channel, and asserts the bytes contain "hello".

- [ ] **Step 5: Run the full test suite to make sure nothing else broke**

```bash
cargo test
```

Expected: all tests pass.

- [ ] **Step 6: Run the Tauri app once to confirm the new module compiles into the app build**

```bash
cd ..
npm run tauri dev
```

Expected: window still shows the local-echo terminal as in Task 3. No new behavior yet, but the build succeeds with the `pty` module included.

- [ ] **Step 7: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex
git commit -m "feat(pty): add portable-pty-based PTY manager with cmd.exe round-trip test"
```

---

## Task 5: Tauri commands and events for PTY

**Files:**
- Create: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `claude-multiplex/src-tauri/src/commands.rs`**

```rust
use crate::pty::{self, PtySession};
use std::collections::HashMap;
use std::sync::Mutex;
use std::thread;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

pub struct AppState {
    pub sessions: Mutex<HashMap<String, PtySession>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }
}

#[tauri::command]
pub fn spawn_pty(
    app: AppHandle,
    state: State<'_, AppState>,
    cmd: String,
    args: Vec<String>,
    cwd: String,
    env: Vec<(String, String)>,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
    let args_ref: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let (session, rx) = pty::spawn(&cmd, &args_ref, &cwd, &env, cols, rows)
        .map_err(|e| format!("spawn failed: {e}"))?;

    let session_id = Uuid::new_v4().to_string();
    let event_name = format!("pty:data:{}", session_id);

    let app_clone = app.clone();
    let event_name_clone = event_name.clone();
    thread::spawn(move || {
        while let Ok(chunk) = rx.recv() {
            let _ = app_clone.emit(&event_name_clone, &chunk);
        }
        let _ = app_clone.emit(
            &format!("pty:exit:{}", event_name_clone.split(':').last().unwrap_or("")),
            (),
        );
    });

    state
        .sessions
        .lock()
        .map_err(|e| format!("lock failed: {e}"))?
        .insert(session_id.clone(), session);

    Ok(session_id)
}

#[tauri::command]
pub fn pty_write(state: State<'_, AppState>, session_id: String, data: Vec<u8>) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    session.write(&data).map_err(|e| format!("write failed: {e}"))
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    session.resize(cols, rows).map_err(|e| format!("resize failed: {e}"))
}

#[tauri::command]
pub fn pty_kill(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(|e| format!("lock failed: {e}"))?;
    let session = sessions
        .remove(&session_id)
        .ok_or_else(|| format!("unknown session_id: {session_id}"))?;
    session.kill().map_err(|e| format!("kill failed: {e}"))?;
    Ok(())
}

```

- [ ] **Step 2: Register commands in `claude-multiplex/src-tauri/src/lib.rs`**

Replace the file contents with:

```rust
mod commands;
mod pty;

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 3: Verify the Rust code compiles**

```bash
cd claude-multiplex/src-tauri
cargo check
```

Expected: completes without errors.

- [ ] **Step 4: Run the existing tests to confirm nothing regressed**

```bash
cargo test
```

Expected: all tests still pass.

- [ ] **Step 5: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex
git commit -m "feat(commands): expose spawn_pty, pty_write, pty_resize, pty_kill Tauri commands"
```

---

## Task 6: Wire xterm to PTY in the frontend with a control bar

**Files:**
- Modify: `claude-multiplex/src/main.ts`
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Replace `claude-multiplex/src/main.ts` to wire spawn + IO**

```ts
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { mountTerminal, TerminalHandle } from "./terminal";

interface SpawnArgs {
  cmd: string;
  args: string[];
  cwd: string;
  env: [string, string][];
  cols: number;
  rows: number;
}

let sessionId: string | null = null;
let unlistenData: UnlistenFn | null = null;
let unlistenExit: UnlistenFn | null = null;
let termHandle: TerminalHandle | null = null;

async function spawnSession(args: SpawnArgs): Promise<void> {
  if (sessionId) {
    await killSession();
  }
  sessionId = await invoke<string>("spawn_pty", args);

  unlistenData = await listen<number[]>(`pty:data:${sessionId}`, e => {
    if (!termHandle) return;
    termHandle.term.write(new Uint8Array(e.payload));
  });

  unlistenExit = await listen(`pty:exit:${sessionId}`, () => {
    if (termHandle) {
      termHandle.term.writeln("\r\n[process exited]");
    }
    sessionId = null;
  });
}

async function killSession(): Promise<void> {
  if (!sessionId) return;
  try {
    await invoke("pty_kill", { sessionId });
  } catch (e) {
    console.warn("kill failed (process may have already exited):", e);
  }
  if (unlistenData) { unlistenData(); unlistenData = null; }
  if (unlistenExit) { unlistenExit(); unlistenExit = null; }
  sessionId = null;
}

function getCols(): number { return termHandle?.term.cols ?? 80; }
function getRows(): number { return termHandle?.term.rows ?? 24; }

window.addEventListener("DOMContentLoaded", () => {
  const termContainer = document.getElementById("term");
  if (!termContainer) throw new Error("missing #term");
  termHandle = mountTerminal(termContainer);
  termHandle.term.writeln("Claude Multiplex spike");
  termHandle.term.writeln('Use the bar above to spawn a command. Try "claude" with a working directory.');

  const cmdInput = document.getElementById("cmd") as HTMLInputElement;
  const argsInput = document.getElementById("args") as HTMLInputElement;
  const cwdInput = document.getElementById("cwd") as HTMLInputElement;
  const spawnBtn = document.getElementById("spawn") as HTMLButtonElement;
  const killBtn = document.getElementById("kill") as HTMLButtonElement;

  spawnBtn.addEventListener("click", async () => {
    const cmd = cmdInput.value.trim();
    if (!cmd) return;
    const argList = argsInput.value.trim().length
      ? argsInput.value.trim().split(/\s+/)
      : [];
    const cwd = cwdInput.value.trim();
    const env: [string, string][] = [
      ["CLAUDE_MULTIPLEX_SESSION_ID", "spike-session"],
    ];
    try {
      await spawnSession({
        cmd,
        args: argList,
        cwd,
        env,
        cols: getCols(),
        rows: getRows(),
      });
      termHandle!.term.focus();
    } catch (e) {
      termHandle!.term.writeln(`\r\n[spawn failed: ${e}]`);
    }
  });

  killBtn.addEventListener("click", async () => {
    await killSession();
    termHandle!.term.writeln("\r\n[killed]");
  });

  termHandle.term.onData(async data => {
    if (!sessionId) return;
    const bytes = Array.from(new TextEncoder().encode(data));
    try {
      await invoke("pty_write", { sessionId, data: bytes });
    } catch (e) {
      console.warn("pty_write failed:", e);
    }
  });

  window.addEventListener("resize", async () => {
    if (!sessionId) return;
    try {
      await invoke("pty_resize", { sessionId, cols: getCols(), rows: getRows() });
    } catch (e) {
      console.warn("pty_resize failed:", e);
    }
  });
});
```

- [ ] **Step 2: Update `claude-multiplex/index.html` to include a control bar**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Claude Multiplex</title>
    <link rel="stylesheet" href="/src/styles.css" />
  </head>
  <body>
    <div id="bar">
      <label>cmd <input id="cmd" type="text" value="claude" /></label>
      <label>args <input id="args" type="text" placeholder="(optional, e.g. --resume &lt;id&gt;)" /></label>
      <label>cwd <input id="cwd" type="text" placeholder="C:\path\to\repo" /></label>
      <button id="spawn">Spawn</button>
      <button id="kill">Kill</button>
    </div>
    <div id="term"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

- [ ] **Step 3: Update `claude-multiplex/src/styles.css`**

```css
html, body {
  margin: 0;
  height: 100%;
  background: #1e1e1e;
  color: #d4d4d4;
  font-family: system-ui, sans-serif;
  overflow: hidden;
}
#bar {
  display: flex;
  gap: 8px;
  align-items: center;
  background: #2a2a2a;
  border-bottom: 1px solid #444;
  padding: 6px 10px;
  font-size: 12px;
}
#bar label {
  display: flex;
  gap: 4px;
  align-items: center;
}
#bar input {
  background: #1a1a1a;
  color: #d4d4d4;
  border: 1px solid #444;
  border-radius: 3px;
  padding: 3px 6px;
  font-size: 12px;
}
#bar input#cmd { width: 80px; }
#bar input#args { width: 220px; }
#bar input#cwd { width: 280px; }
#bar button {
  background: #0a5; color: #fff; border: 0; border-radius: 3px; padding: 4px 10px; cursor: pointer;
}
#bar button#kill { background: #a33; }
#term {
  height: calc(100vh - 44px);
  padding: 8px;
  box-sizing: border-box;
}
```

- [ ] **Step 4: Verify `@tauri-apps/api` is installed (it is by default, but confirm)**

```bash
cd claude-multiplex
npm ls @tauri-apps/api
```

Expected: shows `@tauri-apps/api@2.x.x`. If missing, run `npm install --save @tauri-apps/api`.

- [ ] **Step 5: Run dev mode and smoke-test with `cmd.exe`**

```bash
npm run tauri dev
```

In the running app:
1. Set `cmd` to `cmd.exe`, leave `args` blank, leave `cwd` blank.
2. Click `Spawn`. Expected: terminal shows the Windows command prompt header (e.g., `Microsoft Windows [Version ...]`) and a prompt like `C:\path>`.
3. Type `dir`, press Enter. Expected: directory listing prints.
4. Type `exit`, press Enter. Expected: shell exits and you see `[process exited]`.

If any step fails, debug before continuing — Task 7 depends on this.

- [ ] **Step 6: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex
git commit -m "feat: control bar + xterm wired to PTY via Tauri commands and events"
```

---

## Task 7: Image paste handler

**Files:**
- Modify: `claude-multiplex/src-tauri/Cargo.toml`
- Create: `claude-multiplex/src-tauri/src/paths.rs`
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`
- Create: `claude-multiplex/src/paste.ts`
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Add `dirs` and `chrono` to `claude-multiplex/src-tauri/Cargo.toml`**

Add to `[dependencies]`:

```toml
dirs = "5"
chrono = "0.4"
```

- [ ] **Step 2: Create `claude-multiplex/src-tauri/src/paths.rs`**

```rust
use anyhow::{anyhow, Result};
use std::path::PathBuf;

/// Returns %LOCALAPPDATA%\ClaudeMultiplex (creating it if needed).
pub fn local_app_dir() -> Result<PathBuf> {
    let base = dirs::data_local_dir()
        .ok_or_else(|| anyhow!("could not resolve %LOCALAPPDATA%"))?;
    let path = base.join("ClaudeMultiplex");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

/// Returns %LOCALAPPDATA%\ClaudeMultiplex\paste-cache\<session_id> (creating it if needed).
pub fn paste_cache_for(session_id: &str) -> Result<PathBuf> {
    let path = local_app_dir()?.join("paste-cache").join(session_id);
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_app_dir_creates_directory() {
        let path = local_app_dir().expect("resolves");
        assert!(path.is_dir(), "expected directory: {}", path.display());
        assert!(path.ends_with("ClaudeMultiplex"));
    }

    #[test]
    fn paste_cache_for_creates_session_dir() {
        let id = "test-session-paste-cache";
        let path = paste_cache_for(id).expect("resolves");
        assert!(path.is_dir());
        assert!(path.ends_with(format!("paste-cache\\{}", id)) || path.ends_with(format!("paste-cache/{}", id)));
        // cleanup
        let _ = std::fs::remove_dir_all(&path);
    }
}
```

- [ ] **Step 3: Add a `cache_pasted_image` command in `claude-multiplex/src-tauri/src/commands.rs`**

Append (do not replace) the following after the existing `pty_kill` command:

```rust
use crate::paths;
use chrono::Utc;
use std::fs;

#[tauri::command]
pub fn cache_pasted_image(
    session_id: String,
    bytes: Vec<u8>,
    ext: String,
) -> Result<String, String> {
    let allowed_ext = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp");
    if !allowed_ext {
        return Err(format!("rejected ext: {}", ext));
    }
    let dir = paths::paste_cache_for(&session_id).map_err(|e| format!("path: {e}"))?;
    let ts = Utc::now().format("%Y%m%dT%H%M%S%3f").to_string();
    let filename = format!("paste-{ts}.{ext}");
    let full = dir.join(&filename);
    fs::write(&full, &bytes).map_err(|e| format!("write: {e}"))?;
    Ok(full.to_string_lossy().to_string())
}
```

The top of the file should now have:

```rust
use crate::paths;
use crate::pty::{self, PtySession};
use chrono::Utc;
use std::collections::HashMap;
use std::fs;
use std::sync::Mutex;
use std::thread;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;
```

- [ ] **Step 4: Register `cache_pasted_image` and `paths` module in `claude-multiplex/src-tauri/src/lib.rs`**

Replace contents with:

```rust
mod commands;
mod paths;
mod pty;

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::cache_pasted_image,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 5: Run Rust tests to verify path resolution and create-dir logic**

```bash
cd claude-multiplex/src-tauri
cargo test
```

Expected: all tests pass, including the two new `paths::tests`.

- [ ] **Step 6: Create `claude-multiplex/src/paste.ts`**

```ts
import { invoke } from "@tauri-apps/api/core";

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

export interface PasteImageResult {
  path: string;
  filename: string;
}

/**
 * Inspects a ClipboardEvent for image data. If found, sends it to the backend
 * which writes a temp file and returns the path.
 */
export async function tryHandleImagePaste(
  event: ClipboardEvent,
  sessionId: string
): Promise<PasteImageResult | null> {
  const items = event.clipboardData?.items;
  if (!items) return null;

  for (const item of Array.from(items)) {
    if (item.kind !== "file") continue;
    const ext = MIME_TO_EXT[item.type];
    if (!ext) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const path: string = await invoke("cache_pasted_image", {
      sessionId,
      bytes: Array.from(bytes),
      ext,
    });
    const filename = path.split(/[\\/]/).pop() ?? path;
    return { path, filename };
  }
  return null;
}
```

- [ ] **Step 7: Wire paste handler into `claude-multiplex/src/main.ts`**

Add an import at the top:

```ts
import { tryHandleImagePaste } from "./paste";
```

After the existing `termHandle.term.onData(...)` block, add:

```ts
  // Image paste: intercept on the term container (where xterm receives focus events).
  termContainer.addEventListener("paste", async (ev) => {
    if (!sessionId) return;
    const result = await tryHandleImagePaste(ev as ClipboardEvent, sessionId);
    if (!result) return; // not an image; let xterm handle text paste normally
    ev.preventDefault();
    // Inject @<path> + space into the PTY as if the user had typed it.
    const text = `@${result.path} `;
    const bytes = Array.from(new TextEncoder().encode(text));
    try {
      await invoke("pty_write", { sessionId, data: bytes });
      termHandle!.term.writeln(`\r\n[paste: ${result.filename} attached as @<path>]`);
    } catch (e) {
      console.warn("paste injection failed:", e);
    }
  });
```

- [ ] **Step 8: Run dev mode and verify paste plumbing works without claude**

```bash
cd claude-multiplex
npm run tauri dev
```

Test:
1. In the app, set `cmd` to `cmd.exe`, click Spawn. Type `more` and press Enter (so `cmd` waits for input).
2. Take a screenshot (Win+Shift+S, copy to clipboard).
3. Paste into the terminal pane (Ctrl+V).
4. Expected: a line like `[paste: paste-20260430T140000123.png attached as @<path>]` and the `@C:\Users\...\paste-20260430T140000123.png ` text appearing in the `more` input.
5. Verify the file exists at `%LOCALAPPDATA%\ClaudeMultiplex\paste-cache\spike-session\` and contains the screenshot bytes.

- [ ] **Step 9: Commit**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add claude-multiplex
git commit -m "feat: image paste handler writes temp file and injects @<path> into PTY"
```

---

## Task 8: Spike verification checklist with real `claude.exe`

**Files:**
- Create: `docs/superpowers/spike-results/2026-04-30-day-1-spike.md`

This task is the actual spike — it answers the questions the spec flagged as risks. Each box below is a separate verification with a clear pass/fail answer recorded in the results doc. Anything that fails or surprises gets a follow-up note.

- [ ] **Step 1: Create the results document scaffold**

Create `docs/superpowers/spike-results/2026-04-30-day-1-spike.md`:

```markdown
# Day-1 Spike Results — 2026-04-30

**Spec:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`
**Plan:** `docs/superpowers/plans/2026-04-30-claude-multiplex-foundation-spike.md`
**Tester:** [your name]
**Claude Code version:** [run `claude --version` and paste here]

## Summary

[Fill in once all tests are done: PASS / PARTIAL / FAIL with one-line headline.]

## Test Environment

- OS: Windows 11 [build]
- Node: [run `node --version`]
- Rust: [run `rustc --version`]
- Tauri CLI: [run `npx tauri --version`]
- WebView2: [from `npm run tauri info`]

## Results

### 1. Slash menu

- [ ] Type `/` — menu appears showing slash commands.
- [ ] Continue typing (e.g., `/lo`) — menu filters to matching commands.
- [ ] Press Down arrow — selection moves.
- [ ] Press Up arrow — selection moves back.
- [ ] Press Esc — menu dismisses without inserting anything.
- [ ] Press Enter on a selection (e.g., `/help`) — command runs and Claude responds.

**Result:** [PASS / FAIL — describe what differed if FAIL]

### 2. Plan mode

- [ ] Activate plan mode (whichever way Claude Code currently exposes it — slash command or shortcut).
- [ ] Ask Claude to plan a small task ("plan a function to validate an email").
- [ ] Verify plan-mode rendering looks correct (boxes, separators, no garbled output).
- [ ] Exit plan mode.

**Result:** [PASS / FAIL]

### 3. `/loop`, `/fast`, other multi-step UI

- [ ] Run `/help` — output renders cleanly.
- [ ] Run `/fast` (toggles fast mode on Opus 4.6 if available, otherwise note it as N/A).
- [ ] Run a non-trivial command and observe streaming output behavior — text fills in as Claude generates it; no smearing or duplication.

**Result:** [PASS / FAIL]

### 4. Image paste via `@<path>`

- [ ] Spawn a fresh `claude` session in this project's directory.
- [ ] Take a screenshot (Win+Shift+S).
- [ ] Click into the terminal pane to focus it; press Ctrl+V.
- [ ] Verify the inline pill appears: `[paste: paste-...png attached as @<path>]`.
- [ ] Verify the `@C:\Users\...\paste-....png ` text shows in Claude's prompt.
- [ ] Press Enter to submit. Ask Claude "what's in this image?".
- [ ] Verify Claude describes the screenshot's content correctly.

**Result:** [PASS / FAIL]

If FAIL, note what happened: did `@<path>` get treated as text and not loaded? Did Claude error out? Is the file at the expected path?

### 5. `claude --resume <session-id>`

- [ ] Spawn `claude` in some test directory.
- [ ] Have a short conversation (3+ turns).
- [ ] Note Claude's session ID (visible in Claude's UI or via `/sessions` if present).
- [ ] Click Kill, then change `args` to `--resume <session-id>` and Spawn again.
- [ ] Observe what Claude prints on resume.

Record:
- Did the prior conversation appear in the terminal? (Yes/No)
- Verbatim output level: (Full transcript / Last N turns / Header only / Other)
- Was the conversation context preserved for the next turn? (Test with a follow-up question that depends on prior context.)

**Result:** [PASS / FAIL with details for resume banner wording]

### 6. Focus routing in multi-pane (deferred — Plan 1 only has one pane)

N/A — verified in Plan 3.

### 7. PTY resize

- [ ] Spawn `claude`.
- [ ] Resize the window aggressively while Claude is rendering.
- [ ] Verify no garbled output, that the prompt re-flows correctly.

**Result:** [PASS / FAIL]

### 8. Long-running session stability

- [ ] Spawn `claude`. Have a 20+ turn conversation with a mix of tool use, code blocks, plan mode.
- [ ] Verify no memory leaks in the renderer (Task Manager: Tauri process memory should stabilize).
- [ ] Verify no rendering drift over time.

**Result:** [PASS / FAIL]

## Decisions / changes to spec

[List anything the spike revealed that requires updating the design doc. For example:]
- [ ] Image paste via `@<path>` works / doesn't work / works with caveats — update spec section 6 accordingly.
- [ ] `claude --resume` prints [full / partial / header] — update spec section 8 banner wording.

## Follow-ups for Plan 2

[Anything to carry into the next plan as a known constraint or open question.]
```

- [ ] **Step 2: Run through every checklist item, marking the boxes as you go**

Open the app via `npm run tauri dev`. For each section above:
1. Perform the action.
2. Observe.
3. Tick the box (or leave unticked) and write the Result line.

Be honest about what fails. Half-successes are PARTIAL with notes.

- [ ] **Step 3: Fill in the Summary section**

If everything passed: `PASS — TUI fidelity confirmed; ready for Plan 2.`
If image paste or `--resume` failed: `PARTIAL — <feature> needs spec revision; see decisions section.`
If anything fundamental failed (TUI rendering broken): `FAIL — <root cause>; design needs rethinking before Plan 2.`

- [ ] **Step 4: Update the spec if the spike revealed surprises**

If `claude --resume` prints differently than the spec assumes, edit `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md` Section 8 banner wording. If image paste fails, update Section 6 to reflect the fallback. Commit spec updates separately.

- [ ] **Step 5: Commit results**

```bash
cd "C:/Users/jeastaugh/source/repos/Experiments/WorkSpace"
git add docs/superpowers/spike-results
git commit -m "docs: day-1 spike results (TUI/image paste/resume verification)"
```

If the spec was updated:

```bash
git add docs/superpowers/specs
git commit -m "docs(spec): incorporate day-1 spike findings"
```

---

## Done criteria for Plan 1

- The Tauri app launches a window with a control bar and one xterm pane.
- The Spawn button starts `claude.exe` (or any other command) in a real ConPTY in the chosen cwd with `CLAUDE_MULTIPLEX_SESSION_ID=spike-session` set in env.
- Typing into xterm reaches the child process; the child's stdout streams back to xterm with no visible loss.
- Window resize triggers a PTY resize and Claude's TUI reflows.
- Image paste produces a temp file under `%LOCALAPPDATA%\ClaudeMultiplex\paste-cache\spike-session\` and injects `@<path>` into the PTY.
- The Rust unit tests (`pty::tests::spawn_cmd_echo_emits_hello`, `paths::tests::*`) pass.
- The spike-results doc is committed with concrete PASS/FAIL/PARTIAL outcomes for every checklist item.

If all of the above hold, Plan 1 is complete and Plan 2 (hook integration & status) is unblocked.
