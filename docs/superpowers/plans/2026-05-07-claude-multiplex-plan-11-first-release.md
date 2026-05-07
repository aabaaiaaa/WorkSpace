# Claude-Multiplex Plan 11 — First Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the first portable release (`v0.1.0`) by clearing all logged release blockers from Plan 10 smoke, surfacing app version in Settings, and producing a documented portable `.zip` build.

**Architecture:** Mostly UX surface work. Three new backend commands (`detect_claude_cli`, `open_terminal`, `get_app_info`), three Settings struct additions (`terminal_cmd`, `terminal_args`, `wizard_completed`), one LayoutState addition (`sidebarCollapsed`). New `src/modals/wizard.ts` mirrors the existing `src/modals/settings.ts` pattern. `build.rs` learns to inject git SHA + build date via `cargo:rustc-env=`. Release artifact is a single `.zip` produced by a local PowerShell script — no GitHub release, no CI, no installer, no signing for v0.1.

**Tech Stack:** Tauri 2 (Rust + WebView2), TypeScript, Vite, xterm.js, WebDriverIO + tauri-driver for e2e.

**Branch:** `feat/plan-11-first-release` (already created, spec doc committed at `a690187`).

---

## Task 1: Settings struct extensions

**Files:**
- Modify: `claude-multiplex/src-tauri/src/settings.rs`

- [ ] **Step 1: Add three fields to the `Settings` struct.**

In `claude-multiplex/src-tauri/src/settings.rs`, add to the `Settings` struct (after `notify_mode`):

```rust
    #[serde(default = "default_terminal_cmd")]
    pub terminal_cmd: String,
    #[serde(default)]
    pub terminal_args: Vec<String>,
    #[serde(default)]
    pub wizard_completed: bool,
```

Add the default function near the other defaults:

```rust
fn default_terminal_cmd() -> String { "cmd.exe".to_string() }
```

Update `Default for Settings`:

```rust
impl Default for Settings {
    fn default() -> Self {
        Self {
            default_cmd: default_cmd_value(),
            default_model: String::new(),
            default_args: Vec::new(),
            default_cwd: None,
            default_auto_grid: default_auto_grid_value(),
            notify_mode: default_notify_mode(),
            terminal_cmd: default_terminal_cmd(),
            terminal_args: Vec::new(),
            wizard_completed: false,
        }
    }
}
```

- [ ] **Step 2: Update the `save_then_load_round_trips` test to cover the new fields.**

Replace the existing `save_then_load_round_trips` test in the same file:

```rust
    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = Settings {
                default_cmd: "cmd.exe".to_string(),
                default_model: "opus".to_string(),
                default_args: vec!["--no-color".to_string()],
                default_cwd: Some("C:\\test".to_string()),
                default_auto_grid: "2x2".to_string(),
                notify_mode: "always".to_string(),
                terminal_cmd: "wt.exe".to_string(),
                terminal_args: vec!["-d".to_string(), ".".to_string()],
                wizard_completed: true,
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }
```

- [ ] **Step 3: Add a "pre-Plan-11 settings default the new fields" test.**

Add to the same `mod tests`:

```rust
    #[test]
    fn pre_plan_11_settings_default_new_fields() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let json = r#"{"default_cmd":"claude","default_model":"","default_args":[],"default_cwd":null,"default_auto_grid":"3x3","notify_mode":"unfocused"}"#;
            std::fs::write(&p, json).unwrap();
            let loaded = load().expect("load");
            assert_eq!(loaded.terminal_cmd, "cmd.exe");
            assert_eq!(loaded.terminal_args, Vec::<String>::new());
            assert_eq!(loaded.wizard_completed, false);
        });
    }
```

- [ ] **Step 4: Run tests.**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --package claude-multiplex-lib settings
```

Expected: all settings tests pass.

- [ ] **Step 5: Commit.**

```bash
git add claude-multiplex/src-tauri/src/settings.rs
git commit -m "feat(plan-11): Settings.terminal_cmd, terminal_args, wizard_completed"
```

---

## Task 2: LayoutState `sidebarCollapsed` field

**Files:**
- Modify: `claude-multiplex/src-tauri/src/layout_state.rs`

- [ ] **Step 1: Add the field to `LayoutState`.**

After the `hidden_sessions` field:

```rust
    #[serde(rename = "sidebarCollapsed", default)]
    pub sidebar_collapsed: bool,
```

Update `Default`:

```rust
impl Default for LayoutState {
    fn default() -> Self {
        Self {
            mode: LayoutMode::Auto,
            assignments: Vec::new(),
            current_page: 0,
            hidden_sessions: Vec::new(),
            sidebar_collapsed: false,
        }
    }
}
```

- [ ] **Step 2: Update or add a round-trip test.**

In the `mod tests` of `layout_state.rs`, add:

```rust
    #[test]
    fn sidebar_collapsed_round_trips() {
        with_tmp_local_appdata(|| {
            let mut s = LayoutState::default();
            s.sidebar_collapsed = true;
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.sidebar_collapsed, true);
        });
    }

    #[test]
    fn pre_plan_11_layout_defaults_sidebar_expanded() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let json = r#"{"mode":"auto","assignments":[],"currentPage":0,"hiddenSessions":[]}"#;
            std::fs::write(&p, json).unwrap();
            let loaded = load().expect("load");
            assert_eq!(loaded.sidebar_collapsed, false);
        });
    }
```

(If existing tests in this module use a different helper name — `with_tmp_local_appdata` should already be in scope from Plan 5; check the existing tests in this file and reuse whatever pattern is already there.)

- [ ] **Step 3: Run tests.**

```bash
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --package claude-multiplex-lib layout_state
```

Expected: pass.

- [ ] **Step 4: Commit.**

```bash
git add claude-multiplex/src-tauri/src/layout_state.rs
git commit -m "feat(plan-11): LayoutState.sidebarCollapsed"
```

---

## Task 3: build.rs SHA + build-date env injection

**Files:**
- Modify: `claude-multiplex/src-tauri/build.rs`
- Modify: `claude-multiplex/src-tauri/Cargo.toml`

- [ ] **Step 1: Read the current `build.rs`.**

```bash
cat claude-multiplex/src-tauri/build.rs
```

Expected: `tauri_build::build()` only.

- [ ] **Step 2: Replace `build.rs`.**

```rust
use std::process::Command;

fn main() {
    let sha = Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()
        .and_then(|o| if o.status.success() { String::from_utf8(o.stdout).ok() } else { None })
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "unknown".to_string());

    // ISO date in UTC, no chrono dep — std `SystemTime` formatted manually.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let build_date = format_yyyy_mm_dd(now);

    println!("cargo:rustc-env=GIT_SHA={sha}");
    println!("cargo:rustc-env=BUILD_DATE={build_date}");
    println!("cargo:rerun-if-changed=.git/HEAD");
    println!("cargo:rerun-if-changed=build.rs");

    tauri_build::build();
}

fn format_yyyy_mm_dd(unix_secs: u64) -> String {
    // Days since 1970-01-01; convert to YYYY-MM-DD.
    let days = (unix_secs / 86400) as i64;
    let (y, m, d) = days_to_ymd(days + 719468); // shift epoch to 0000-03-01
    format!("{y:04}-{m:02}-{d:02}")
}

// Hinnant's civil_from_days. Public-domain algorithm.
fn days_to_ymd(z: i64) -> (i32, u32, u32) {
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = y + if m <= 2 { 1 } else { 0 };
    (y as i32, m, d)
}
```

This avoids adding `chrono` as a build-dependency for a one-line date format.

- [ ] **Step 3: Verify cargo build picks up the env values.**

```bash
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo build --package claude-multiplex-lib 2>&1 | tail -5
```

Expected: clean build.

- [ ] **Step 4: Commit.**

```bash
git add claude-multiplex/src-tauri/build.rs
git commit -m "feat(plan-11): build.rs injects GIT_SHA + BUILD_DATE via cargo:rustc-env"
```

---

## Task 4: `get_app_info` command

**Files:**
- Create: `claude-multiplex/src-tauri/src/app_info.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `app_info.rs`.**

```rust
//! Plan 11: surfaces app version + build SHA + build date to the frontend
//! for display in the Settings footer.

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct AppInfo {
    pub version: String,
    pub sha: String,
    pub build_date: String,
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        sha: env!("GIT_SHA").to_string(),
        build_date: env!("BUILD_DATE").to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_non_empty_strings() {
        let info = get_app_info();
        assert!(!info.version.is_empty(), "version was empty");
        assert!(!info.sha.is_empty(), "sha was empty");
        assert!(!info.build_date.is_empty(), "build_date was empty");
    }

    #[test]
    fn version_matches_cargo_pkg() {
        let info = get_app_info();
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
    }
}
```

- [ ] **Step 2: Register the module + command in `lib.rs`.**

In `claude-multiplex/src-tauri/src/lib.rs`:

Add `pub mod app_info;` at the top with the other module declarations.

In `tauri::generate_handler![ ... ]` (both invocations — there's typically one for prod and one for `cfg(feature = "test-utils")`), add `crate::app_info::get_app_info,` to the list.

- [ ] **Step 3: Run tests + cargo check.**

```bash
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --package claude-multiplex-lib app_info
```

Expected: 2 passing tests.

- [ ] **Step 4: Commit.**

```bash
git add claude-multiplex/src-tauri/src/app_info.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-11): get_app_info command — exposes version + SHA + build date"
```

---

## Task 5: `detect_claude_cli` command

**Files:**
- Create: `claude-multiplex/src-tauri/src/claude_detect.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `claude_detect.rs`.**

```rust
//! Plan 11: setup-wizard step 2 — detect a working `claude` CLI.

use serde::Serialize;
use std::process::Command;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct ClaudeDetection {
    pub found: bool,
    pub version: Option<String>,
    pub path: Option<String>,
}

/// Parses `claude --version` stdout. The CLI prints e.g.
/// "Claude Code v2.1.132" or "claude version 1.0.0". Tolerates either.
pub fn parse_version(stdout: &str) -> Option<String> {
    let line = stdout.lines().next()?.trim();
    // Find a `v?<digits>.<digits>...` token.
    for token in line.split_whitespace() {
        let stripped = token.trim_start_matches('v');
        let mut chars = stripped.chars();
        let first = chars.next()?;
        if first.is_ascii_digit()
            && stripped.chars().all(|c| c.is_ascii_digit() || c == '.')
            && stripped.contains('.')
        {
            return Some(stripped.to_string());
        }
    }
    None
}

#[tauri::command]
pub fn detect_claude_cli() -> ClaudeDetection {
    let output = Command::new("claude").arg("--version").output();
    match output {
        Ok(o) if o.status.success() => {
            let stdout = String::from_utf8_lossy(&o.stdout);
            let version = parse_version(&stdout);
            // Best-effort path resolution via `where claude` on Windows.
            let path = Command::new("where")
                .arg("claude")
                .output()
                .ok()
                .and_then(|o| if o.status.success() { Some(o) } else { None })
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .and_then(|s| s.lines().next().map(|l| l.trim().to_string()));
            ClaudeDetection { found: true, version, path }
        }
        _ => ClaudeDetection { found: false, version: None, path: None },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_code_v_prefix() {
        assert_eq!(parse_version("Claude Code v2.1.132\n"), Some("2.1.132".to_string()));
    }

    #[test]
    fn parses_bare_version() {
        assert_eq!(parse_version("claude version 1.0.0\n"), Some("1.0.0".to_string()));
    }

    #[test]
    fn returns_none_on_garbage() {
        assert_eq!(parse_version("hello world"), None);
        assert_eq!(parse_version(""), None);
    }

    #[test]
    fn ignores_trailing_lines() {
        assert_eq!(
            parse_version("Claude Code v2.1.132\nadditional info\n"),
            Some("2.1.132".to_string()),
        );
    }
}
```

- [ ] **Step 2: Register module + command in `lib.rs`.**

Add `pub mod claude_detect;`. Add `crate::claude_detect::detect_claude_cli,` to both `generate_handler!` lists.

- [ ] **Step 3: Run parser tests.**

```bash
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --package claude-multiplex-lib claude_detect::tests::parses
```

Expected: all parsing tests pass.

- [ ] **Step 4: Commit.**

```bash
git add claude-multiplex/src-tauri/src/claude_detect.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-11): detect_claude_cli command + version parser"
```

---

## Task 6: `open_terminal` command + spawn recorder

**Files:**
- Create: `claude-multiplex/src-tauri/src/terminal.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `terminal.rs`.**

```rust
//! Plan 11: per-repo "Open terminal here" command.

use std::process::Command;
use std::sync::Mutex;

#[cfg(feature = "test-utils")]
static LAST_SPAWN: Mutex<Option<TerminalSpawn>> = Mutex::new(None);

#[cfg(feature = "test-utils")]
#[derive(Debug, Clone, serde::Serialize)]
pub struct TerminalSpawn {
    pub cmd: String,
    pub args: Vec<String>,
    pub cwd: String,
}

#[tauri::command]
pub fn open_terminal(
    path: String,
    settings: tauri::State<'_, std::sync::RwLock<crate::settings::Settings>>,
) -> Result<(), String> {
    if !std::path::Path::new(&path).exists() {
        return Err(format!("path does not exist: {path}"));
    }
    let s = settings.read().map_err(|e| format!("settings lock poisoned: {e}"))?;

    #[cfg(feature = "test-utils")]
    {
        *LAST_SPAWN.lock().unwrap() = Some(TerminalSpawn {
            cmd: s.terminal_cmd.clone(),
            args: s.terminal_args.clone(),
            cwd: path.clone(),
        });
        // Don't actually spawn in test builds — flake risk.
        return Ok(());
    }

    #[cfg(not(feature = "test-utils"))]
    {
        let mut cmd = Command::new(&s.terminal_cmd);
        cmd.args(&s.terminal_args).current_dir(&path);
        cmd.spawn().map_err(|e| format!("spawn failed: {e}"))?;
        Ok(())
    }
}

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_terminal_spawn_for_test() -> Option<TerminalSpawn> {
    LAST_SPAWN.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
    // Path-validation tested via the e2e spec which exercises the full
    // command path. Pure-function unit tests would only cover `Path::exists`.
}
```

- [ ] **Step 2: Register in `lib.rs`.**

Add `pub mod terminal;`. Register `crate::terminal::open_terminal` in BOTH `generate_handler!` lists. Register `crate::terminal::_last_terminal_spawn_for_test` ONLY in the `cfg(feature = "test-utils")` list.

The Settings state needs to be in a `RwLock<Settings>` Tauri state — verify the existing wiring already does this. If `settings::Settings` is currently passed via a different state type, adjust the function signature to match. (Plan 10's get_settings command already accesses settings — copy that pattern.)

- [ ] **Step 3: Build sanity check.**

```bash
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo build --package claude-multiplex-lib --features test-utils 2>&1 | tail -3
```

Expected: clean.

- [ ] **Step 4: Commit.**

```bash
git add claude-multiplex/src-tauri/src/terminal.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-11): open_terminal command + test-build spawn recorder"
```

---

## Task 7: Settings UI — Advanced `<details>` wrapper

**Files:**
- Modify: `claude-multiplex/src/modals/settings.ts`
- Modify: `claude-multiplex/src/modals/modals.css`

- [ ] **Step 1: Inspect current modal HTML structure.**

Open `src/modals/settings.ts` and find the existing innerHTML of the modal (the `default_cmd`, `default_args`, `default_cwd` rows + the hooks status block).

- [ ] **Step 2: Wrap the relevant rows in `<details>`.**

Move the following blocks into a `<details class="advanced">` immediately above the existing scan-roots section (or wherever the scan-roots section lives — leave scan-roots OUT of advanced):

- Default cmd input
- Default args input
- Default cwd input
- Hooks install/uninstall + status

The `<details>` summary reads `<summary>Advanced</summary>`. Default closed (no `open` attribute).

- [ ] **Step 3: CSS.**

In `modals.css`:

```css
.advanced {
  border-top: 1px solid var(--border);
  padding-top: 8px;
  margin-top: 8px;
}
.advanced > summary {
  cursor: pointer;
  user-select: none;
  padding: 4px 0;
  font-weight: 600;
}
.advanced[open] > summary {
  margin-bottom: 8px;
}
```

(Use whatever CSS-variable names the existing modal uses for borders.)

- [ ] **Step 4: Sanity-test in browser.**

`cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run tauri dev`. Open Settings. Confirm: Advanced section is collapsed by default; clicking expands; the same fields work as before.

- [ ] **Step 5: Commit.**

```bash
git add claude-multiplex/src/modals/settings.ts claude-multiplex/src/modals/modals.css
git commit -m "feat(plan-11): Settings modal — Advanced <details> hides cmd/args/cwd/hooks"
```

---

## Task 8: Settings UI — terminal_cmd, terminal_args, version footer, "Run setup wizard…" button

**Files:**
- Modify: `claude-multiplex/src/modals/settings.ts`
- Modify: `claude-multiplex/src/modals/modals.css`

- [ ] **Step 1: Add new fields to the `Settings` TS interface.**

In `src/modals/settings.ts`, find the `interface Settings { ... }` declaration (Plan 10 already lists `notify_mode`). Add:

```ts
  terminal_cmd: string;
  terminal_args: string[];
  wizard_completed: boolean;
```

Update the fallback object inside the catch block to include them:

```ts
settings = {
  default_cmd: "claude",
  default_model: "",
  default_args: [],
  default_cwd: null,
  default_auto_grid: "3x3",
  notify_mode: "unfocused",
  terminal_cmd: "cmd.exe",
  terminal_args: [],
  wizard_completed: false,
};
```

- [ ] **Step 2: Add `terminal_cmd` + `terminal_args` inputs inside the Advanced `<details>`.**

After the `default_args` row, add:

```html
<label class="settings-row">
  <span>Terminal cmd</span>
  <input id="terminal-cmd" type="text" placeholder="cmd.exe" />
</label>
<label class="settings-row">
  <span>Terminal args</span>
  <input id="terminal-args" type="text" placeholder="(empty)" />
</label>
<div class="settings-help">
  cmd.exe and pwsh.exe open at the selected path automatically. For Windows Terminal, use <code>wt.exe</code> with args <code>-d .</code>
</div>
```

Wire defaults + Save handler — when Save is clicked, parse `terminal_args` via the existing `parseWhitespaceArgs` helper and include `terminal_cmd` + `terminal_args` in the `set_settings` invoke payload.

- [ ] **Step 3: Add a "Run setup wizard…" button below Advanced.**

Below the `<details>` block:

```html
<div class="settings-row">
  <button id="run-wizard-btn" type="button">Run setup wizard…</button>
</div>
```

For now, the click handler is a TODO comment — Task 13 will fill it in:

```ts
const wizardBtn = modal.querySelector("#run-wizard-btn") as HTMLButtonElement;
wizardBtn.addEventListener("click", () => {
  // Plan 11 Task 13 wires this up.
  console.warn("wizard not wired yet");
});
```

- [ ] **Step 4: Add the version footer.**

At the very bottom of the modal innerHTML (below "Run setup wizard…"):

```html
<div class="settings-version-footer" id="version-footer">claude-multiplex …</div>
```

After the modal mounts, invoke `get_app_info` and update the footer text:

```ts
try {
  const info = await invoke<{ version: string; sha: string; build_date: string }>("get_app_info");
  const footer = modal.querySelector("#version-footer") as HTMLElement;
  footer.textContent = `claude-multiplex v${info.version} (${info.sha} / ${info.build_date})`;
} catch (e) {
  console.warn("get_app_info failed:", e);
  // Leave the placeholder text in place.
}
```

- [ ] **Step 5: CSS for the footer.**

```css
.settings-version-footer {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.85em;
  text-align: center;
}
.settings-help {
  color: var(--muted);
  font-size: 0.85em;
  padding: 2px 0 8px 0;
}
```

- [ ] **Step 6: Sanity check in browser.**

Restart `npm run tauri dev`. Open Settings → expand Advanced → confirm `terminal_cmd` and `terminal_args` show with defaults (`cmd.exe` / empty). The footer at the bottom shows `claude-multiplex v0.1.0 ({sha} / {date})`. The "Run setup wizard…" button is present (clicking it logs a warn).

- [ ] **Step 7: Commit.**

```bash
git add claude-multiplex/src/modals/settings.ts claude-multiplex/src/modals/modals.css
git commit -m "feat(plan-11): Settings modal — terminal_cmd/args, version footer, wizard launcher button"
```

---

## Task 9: Repos panel — `⌨` button on repo rows

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`
- Modify: `claude-multiplex/src/panels/repos.css` (or wherever repo-row CSS lives)
- Create: `claude-multiplex/e2e/specs/repos-open-terminal.e2e.ts`

- [ ] **Step 1: Add the `⌨` button inside `buildRepoRow`.**

After the `openBtn` block and before `removeBtn` block:

```ts
  const termBtn = document.createElement("button");
  termBtn.className = "open-terminal-btn";
  termBtn.type = "button";
  termBtn.textContent = "⌨";
  termBtn.title = "Open terminal here";
  termBtn.tabIndex = -1;
  termBtn.addEventListener("mousedown", e => e.preventDefault());
  termBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      const exists = await invoke<boolean>("path_exists", { path: entry.path });
      if (!exists) {
        notifyMissingPath(entry.path);
        await refresh();
        return;
      }
      await invoke("open_terminal", { path: entry.path });
    } catch (err) {
      console.warn("open_terminal failed:", err);
    }
  });
  row.appendChild(termBtn);
```

- [ ] **Step 2: CSS — extend hover-show pattern.**

Locate the existing `.open-explorer-btn` CSS rules. Duplicate them for `.open-terminal-btn` (or use a shared `.row-hover-btn` class). Critical: button is hidden by default, shown on `.repo-row:hover` and `.dir-row:hover`. Preserve the current `↗` button's hover behavior.

- [ ] **Step 3: Write the e2e spec `repos-open-terminal.e2e.ts`.**

```ts
import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — open_terminal spawns the configured terminal at the row's path", () => {
  it("clicking ⌨ on a repo row records the right spawn args", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-term-"));
    try {
      await waitForAppReady();

      // Add the folder via the backend so it appears in the panel.
      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await browser.execute(() => {
        // @ts-expect-error
        return window.__cmxTest?.refreshRepos();
      });
      await wait(300);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1);

      const termBtn = await rows[0].$(".open-terminal-btn");
      await termBtn.click();
      await wait(200);

      const last = await browser.execute(async () => {
        // @ts-expect-error
        return await window.__TAURI_INTERNALS__.invoke("_last_terminal_spawn_for_test");
      }) as { cmd: string; args: string[]; cwd: string } | null;

      expect(last).to.not.be.null;
      expect(last!.cmd).to.equal("cmd.exe");
      expect(last!.args).to.deep.equal([]);
      expect(last!.cwd).to.equal(tmp);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 4: Run the spec.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/repos-open-terminal.e2e.ts 2>&1 | tail -20
```

Expected: 1 passing.

- [ ] **Step 5: Commit.**

```bash
git add claude-multiplex/src/panels/repos.ts claude-multiplex/src/panels/repos.css claude-multiplex/e2e/specs/repos-open-terminal.e2e.ts
git commit -m "feat(plan-11): repos panel — ⌨ Open Terminal button on repo rows"
```

---

## Task 10: Repos panel — sub-folder row hover affordances (`↗` + `⌨`)

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`
- Modify: `claude-multiplex/src/panels/repos.css`
- Create: `claude-multiplex/e2e/specs/repos-subfolder-hover-affordances.e2e.ts`

- [ ] **Step 1: Add both buttons to `buildDirRow`.**

The current `buildDirRow` only has chevron + icon + name. Add (after the header):

```ts
  // Plan 11: hover affordances on dir rows — same as repo rows, minus the
  // remove button (sub-folders aren't entries in repos.json).
  const openBtn = document.createElement("button");
  openBtn.className = "open-explorer-btn";
  openBtn.type = "button";
  openBtn.textContent = "↗";
  openBtn.title = "Open in File Explorer";
  openBtn.tabIndex = -1;
  openBtn.addEventListener("mousedown", e => e.preventDefault());
  openBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      const exists = await invoke<boolean>("path_exists", { path: entry.path });
      if (!exists) {
        notifyMissingPath(entry.path);
        await refresh();
        return;
      }
      await invoke("open_in_file_explorer", { path: entry.path });
    } catch (err) {
      console.warn("open_in_file_explorer failed:", err);
    }
  });
  row.appendChild(openBtn);

  const termBtn = document.createElement("button");
  termBtn.className = "open-terminal-btn";
  termBtn.type = "button";
  termBtn.textContent = "⌨";
  termBtn.title = "Open terminal here";
  termBtn.tabIndex = -1;
  termBtn.addEventListener("mousedown", e => e.preventDefault());
  termBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      const exists = await invoke<boolean>("path_exists", { path: entry.path });
      if (!exists) {
        notifyMissingPath(entry.path);
        await refresh();
        return;
      }
      await invoke("open_terminal", { path: entry.path });
    } catch (err) {
      console.warn("open_terminal failed:", err);
    }
  });
  row.appendChild(termBtn);
```

- [ ] **Step 2: CSS — show on dir-row hover.**

Extend the hover rule to cover `.dir-row:hover .open-explorer-btn` and `.dir-row:hover .open-terminal-btn`.

- [ ] **Step 3: Write `repos-subfolder-hover-affordances.e2e.ts`.**

```ts
import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — sub-folder rows expose ↗ and ⌨ buttons (no − button)", () => {
  it("dir-row has open-explorer-btn and open-terminal-btn but not remove-btn", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-subhov-"));
    fs.mkdirSync(path.join(tmp, "child-a"));
    fs.mkdirSync(path.join(tmp, "child-b"));
    try {
      await waitForAppReady();

      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await browser.execute(() => {
        // @ts-expect-error
        return window.__cmxTest?.refreshRepos();
      });
      await wait(300);

      // Expand the parent.
      const chevron = await $("#repos-tree .repo-row .row-chevron");
      await chevron.click();
      await wait(300);

      const dirRows = await $$("#repos-tree .dir-row");
      expect(dirRows.length).to.equal(2);

      const firstDirRow = dirRows[0];
      expect(await firstDirRow.$(".open-explorer-btn").isExisting()).to.equal(true);
      expect(await firstDirRow.$(".open-terminal-btn").isExisting()).to.equal(true);
      expect(await firstDirRow.$(".remove-btn").isExisting()).to.equal(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 4: Run.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/repos-subfolder-hover-affordances.e2e.ts 2>&1 | tail -15
```

Expected: 1 passing.

- [ ] **Step 5: Commit.**

```bash
git add claude-multiplex/src/panels/repos.ts claude-multiplex/src/panels/repos.css claude-multiplex/e2e/specs/repos-subfolder-hover-affordances.e2e.ts
git commit -m "feat(plan-11): sub-folder rows — ↗ Open Explorer + ⌨ Open Terminal buttons"
```

---

## Task 11: Sidebar collapse — chevron button + state persistence

**Files:**
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/layout.ts`
- Modify: `claude-multiplex/src/main.ts` (or wherever the sidebar hydrates)
- Modify: `claude-multiplex/src/styles.css` (or sidebar CSS)
- Create: `claude-multiplex/e2e/specs/sidebar-collapse-persists.e2e.ts`

- [ ] **Step 1: Add the chevron button to `index.html`.**

Locate the `#sidebar` element. Inside it (as the first child, absolute-positioned via CSS) add:

```html
<button id="sidebar-toggle" class="sidebar-toggle" type="button" tabindex="-1" title="Collapse sidebar">◀</button>
```

- [ ] **Step 2: CSS.**

```css
.sidebar-toggle {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 10;
  width: 22px;
  height: 22px;
  border: none;
  background: transparent;
  color: var(--text);
  cursor: pointer;
  font-size: 14px;
  line-height: 22px;
  padding: 0;
}
.sidebar-toggle:hover { background: var(--hover-bg); }

#sidebar.collapsed {
  width: 22px !important;
  min-width: 22px !important;
  overflow: hidden;
}
#sidebar.collapsed > #repos-panel,
#sidebar.collapsed > #sessions-panel,
#sidebar.collapsed > .resize-handle.vertical {
  display: none;
}
#sidebar.collapsed + .resize-handle.horizontal {
  display: none;
}
```

- [ ] **Step 3: Wire toggle + persistence in `layout.ts`.**

Find the existing layout-state read/write code. Add a getter / setter for `sidebar_collapsed` that participates in the same atomic-write debounce.

In `main.ts` (or wherever the sidebar hydrates), after layout state loads, apply the collapsed class and the chevron text:

```ts
const sidebarEl = document.getElementById("sidebar")!;
const toggleBtn = document.getElementById("sidebar-toggle") as HTMLButtonElement;
function applyCollapsed(collapsed: boolean) {
  sidebarEl.classList.toggle("collapsed", collapsed);
  toggleBtn.textContent = collapsed ? "▶" : "◀";
  toggleBtn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
}
applyCollapsed(layoutState.sidebar_collapsed);

toggleBtn.addEventListener("click", () => {
  const next = !sidebarEl.classList.contains("collapsed");
  applyCollapsed(next);
  layout.setSidebarCollapsed(next); // triggers debounced atomic-write
});
```

- [ ] **Step 4: Add `setSidebarCollapsed` to layout.ts.**

In `layout.ts` (matching the `setHiddenSessions` Plan 10 pattern):

```ts
export function setSidebarCollapsed(collapsed: boolean): void {
  state.sidebarCollapsed = collapsed;
  scheduleSave();
}
```

(Field name matches the Rust serde rename: `sidebarCollapsed`.)

- [ ] **Step 5: e2e — `sidebar-collapse-persists.e2e.ts`.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — sidebar collapse state persists across reload", () => {
  it("collapsing then refreshing keeps the sidebar collapsed", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    await waitForAppReady();
    await wait(400);

    const sidebar = await $("#sidebar");
    expect(await sidebar.getAttribute("class")).to.not.match(/collapsed/);

    await $("#sidebar-toggle").click();
    await wait(400); // debounce window for the layout-state write

    expect(await sidebar.getAttribute("class")).to.match(/collapsed/);

    await browser.refresh();
    await waitForAppReady();
    await wait(400);

    const sidebar2 = await $("#sidebar");
    expect(await sidebar2.getAttribute("class")).to.match(/collapsed/);
  });
});
```

- [ ] **Step 6: Run + manual check.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/sidebar-collapse-persists.e2e.ts 2>&1 | tail -15
```

Expected: 1 passing.

- [ ] **Step 7: Commit.**

```bash
git add claude-multiplex/index.html claude-multiplex/src/layout.ts claude-multiplex/src/main.ts claude-multiplex/src/styles.css claude-multiplex/e2e/specs/sidebar-collapse-persists.e2e.ts
git commit -m "feat(plan-11): collapsible sidebar with persisted state"
```

---

## Task 12: Mid-plan pre-flight

- [ ] **Step 1: Run cargo tests.**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --workspace --no-fail-fast 2>&1 | grep -E "test result:" | tail -20
```

Expected: all green.

- [ ] **Step 2: Run tsc.**

```bash
npx tsc --noEmit && npx tsc --noEmit -p e2e
```

Expected: clean.

- [ ] **Step 3: Run the new specs.**

```bash
cd e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/repos-open-terminal.e2e.ts --spec specs/repos-subfolder-hover-affordances.e2e.ts --spec specs/sidebar-collapse-persists.e2e.ts 2>&1 | tail -10
```

Expected: 3 passing.

- [ ] **Step 4: No commit (verification step).**

If anything fails, stop and diagnose before continuing to the wizard.

---

## Task 13: Wizard scaffold — modal HTML + open entry + step container

**Files:**
- Create: `claude-multiplex/src/modals/wizard.ts`
- Modify: `claude-multiplex/src/modals/modals.css`
- Modify: `claude-multiplex/src/modals/settings.ts` (wire the "Run setup wizard…" button)

- [ ] **Step 1: Create the wizard module skeleton.**

```ts
import { invoke } from "@tauri-apps/api/core";
import { buildBackdrop } from "./_helpers";

export type WizardSource = "first-launch" | "settings";

interface WizardState {
  source: WizardSource;
  currentStep: number;
  totalSteps: 6;
}

export async function openWizardModal(source: WizardSource): Promise<void> {
  return new Promise(resolve => {
    const state: WizardState = { source, currentStep: 1, totalSteps: 6 };

    const modal = document.createElement("div");
    modal.className = "modal wizard-modal";
    let backdrop: HTMLDivElement;
    const close = () => { backdrop.remove(); resolve(); };
    backdrop = buildBackdrop(modal, close);
    backdrop.classList.add("wizard-backdrop");
    modal.innerHTML = `
      <div class="wizard-progress">Step <span class="wizard-step-num">1</span> / 6</div>
      <div class="wizard-step-container"></div>
      <div class="wizard-footer">
        <button class="wizard-back" type="button" disabled>Back</button>
        <button class="wizard-next" type="button">Next</button>
        <button class="wizard-cancel" type="button">Cancel</button>
      </div>
    `;
    // backdrop is already attached to document.body by buildBackdrop above.

    const stepContainer = modal.querySelector(".wizard-step-container") as HTMLElement;
    const stepNum = modal.querySelector(".wizard-step-num") as HTMLElement;
    const backBtn = modal.querySelector(".wizard-back") as HTMLButtonElement;
    const nextBtn = modal.querySelector(".wizard-next") as HTMLButtonElement;
    const cancelBtn = modal.querySelector(".wizard-cancel") as HTMLButtonElement;

    async function renderStep(n: number) {
      state.currentStep = n;
      stepNum.textContent = String(n);
      backBtn.disabled = n === 1;
      stepContainer.innerHTML = "";
      // Step renderers added in subsequent tasks. Stub for now:
      stepContainer.textContent = `Step ${n} (placeholder)`;
    }

    backBtn.addEventListener("click", () => renderStep(state.currentStep - 1));
    nextBtn.addEventListener("click", () => {
      if (state.currentStep < state.totalSteps) {
        renderStep(state.currentStep + 1);
      } else {
        finish();
      }
    });
    cancelBtn.addEventListener("click", async () => {
      const confirmed = window.confirm("Skip setup? You can run it again from Settings.");
      if (!confirmed) return;
      if (source === "first-launch") {
        try {
          await invoke("save_settings", { field: "wizard_completed", value: true });
        } catch (e) {
          console.warn("could not flag wizard_completed:", e);
        }
      }
      backdrop.remove();
      resolve();
    });

    async function finish() {
      try {
        await invoke("save_settings", { field: "wizard_completed", value: true });
      } catch (e) {
        console.warn("could not flag wizard_completed:", e);
      }
      backdrop.remove();
      resolve();
    }

    renderStep(1);
  });
}
```

NOTE: replace the `await invoke("save_settings", ...)` calls inside the cancel and finish handlers above with the read-modify-write pattern that Plan 10 already established (no partial-update command exists):

```ts
async function setWizardCompleted(value: boolean) {
  try {
    const s = await invoke<Record<string, unknown>>("get_settings");
    s.wizard_completed = value;
    await invoke("save_settings", { settings: s });
  } catch (e) {
    console.warn("could not flag wizard_completed:", e);
  }
}
```

Use `setWizardCompleted(true)` in both the cancel-confirm branch (when `source === "first-launch"`) and the finish handler.

- [ ] **Step 2: CSS for wizard.**

```css
.wizard-backdrop {
  z-index: 100;
}
.wizard-modal {
  width: 560px;
  max-width: 90vw;
  padding: 16px;
}
.wizard-progress {
  font-size: 0.85em;
  color: var(--muted);
  margin-bottom: 12px;
}
.wizard-step-container {
  min-height: 200px;
}
.wizard-footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.wizard-cancel {
  margin-right: auto;
}
```

- [ ] **Step 3: Wire the "Run setup wizard…" button in Settings.**

Replace the TODO console.warn from Task 8 with:

```ts
import { openWizardModal } from "./wizard";
// ...
wizardBtn.addEventListener("click", () => {
  // Close Settings modal first so the wizard isn't behind it.
  backdrop.remove();
  openWizardModal("settings").catch(err => console.warn("wizard error:", err));
});
```

- [ ] **Step 4: Sanity check.**

`npm run tauri dev`. Open Settings → click "Run setup wizard…" → modal opens with "Step 1 / 6 (placeholder)". Click Next 5 times → ends. Cancel from any step → confirm dialog → flag set. Reopen wizard from Settings → reruns.

- [ ] **Step 5: Commit.**

```bash
git add claude-multiplex/src/modals/wizard.ts claude-multiplex/src/modals/modals.css claude-multiplex/src/modals/settings.ts
git commit -m "feat(plan-11): wizard scaffold — modal, footer, step container, Settings launcher"
```

---

## Task 14: Wizard step 1 — Welcome

**Files:**
- Modify: `claude-multiplex/src/modals/wizard.ts`

- [ ] **Step 1: Add `renderStep1Welcome`.**

```ts
function renderStep1Welcome(container: HTMLElement, _state: WizardState): { canProceed: boolean } {
  container.innerHTML = `
    <h2>Welcome to claude-multiplex</h2>
    <p>This quick wizard helps you set up the app.</p>
    <p>You can run it again any time from Settings.</p>
  `;
  return { canProceed: true };
}
```

- [ ] **Step 2: Replace the placeholder in `renderStep` for step 1.**

```ts
async function renderStep(n: number) {
  state.currentStep = n;
  stepNum.textContent = String(n);
  backBtn.disabled = n === 1;
  stepContainer.innerHTML = "";
  let canProceed = true;
  switch (n) {
    case 1: ({ canProceed } = renderStep1Welcome(stepContainer, state)); break;
    // 2-6 added in later tasks
    default: stepContainer.textContent = `Step ${n} (placeholder)`;
  }
  nextBtn.disabled = !canProceed;
  nextBtn.textContent = n === state.totalSteps ? "Finish" : "Next";
}
```

- [ ] **Step 3: Sanity check + commit.**

`npm run tauri dev`. Settings → wizard. Step 1 shows the welcome content. Next moves to placeholder step 2.

```bash
git add claude-multiplex/src/modals/wizard.ts
git commit -m "feat(plan-11): wizard step 1 — Welcome"
```

---

## Task 15: Wizard step 2 — Claude CLI detection + hooks install

**Files:**
- Modify: `claude-multiplex/src/modals/wizard.ts`
- Create: `claude-multiplex/e2e/specs/wizard-blocks-without-claude.e2e.ts`
- Create: `claude-multiplex/e2e/specs/wizard-detects-claude-cli.e2e.ts`

- [ ] **Step 1: Add `renderStep2ClaudeAndHooks`.**

```ts
interface ClaudeDetection {
  found: boolean;
  version: string | null;
  path: string | null;
}

async function renderStep2ClaudeAndHooks(
  container: HTMLElement,
  state: WizardState,
): Promise<{ canProceed: boolean; onAdvance?: () => Promise<void> }> {
  container.innerHTML = `
    <h2>Step 2: Detect Claude Code CLI</h2>
    <div class="wizard-detect-status">Checking…</div>
    <button class="wizard-recheck" type="button" hidden>Re-check</button>
    <label class="wizard-hooks-row" hidden>
      <input type="checkbox" class="wizard-install-hooks" checked />
      Install hooks (recommended) — lets the app track session state.
    </label>
    <div class="wizard-step2-help" hidden>
      <a class="wizard-claude-install-link" href="https://docs.claude.com/en/docs/claude-code/setup" target="_blank">
        How to install Claude Code →
      </a>
    </div>
  `;

  const status = container.querySelector(".wizard-detect-status") as HTMLElement;
  const recheck = container.querySelector(".wizard-recheck") as HTMLButtonElement;
  const hooksRow = container.querySelector(".wizard-hooks-row") as HTMLElement;
  const hooksCheckbox = container.querySelector(".wizard-install-hooks") as HTMLInputElement;
  const help = container.querySelector(".wizard-step2-help") as HTMLElement;

  let detection: ClaudeDetection = { found: false, version: null, path: null };
  let resolveCanProceed: (v: boolean) => void = () => {};
  let canProceedPromise = new Promise<boolean>(r => { resolveCanProceed = r; });

  async function check() {
    status.textContent = "Checking…";
    recheck.hidden = true;
    hooksRow.hidden = true;
    help.hidden = true;
    try {
      detection = await invoke<ClaudeDetection>("detect_claude_cli");
    } catch (e) {
      console.warn("detect_claude_cli failed:", e);
      detection = { found: false, version: null, path: null };
    }
    if (detection.found) {
      status.innerHTML = `✅ Claude Code <code>${detection.version ?? "(unknown version)"}</code> detected${detection.path ? ` at <code>${detection.path}</code>` : ""}`;
      hooksRow.hidden = false;
      resolveCanProceed(true);
    } else {
      status.innerHTML = `❌ Claude Code CLI not found.`;
      help.hidden = false;
      recheck.hidden = false;
      resolveCanProceed(false);
    }
  }
  recheck.addEventListener("click", () => {
    canProceedPromise = new Promise<boolean>(r => { resolveCanProceed = r; });
    void check();
  });
  void check();

  // Note: this is a dynamic-canProceed step. The wizard re-renders on
  // re-check; the next button's enabled state reflects the latest result.
  // For simplicity, we let `check()` directly toggle nextBtn via a callback
  // passed by the wizard. Refactor: pass `setCanProceed` from renderStep
  // (see Step 3 below).

  return {
    canProceed: detection.found,
    onAdvance: async () => {
      if (hooksCheckbox.checked) {
        try {
          await invoke("install_hooks");
        } catch (e) {
          alert(`Installing hooks failed: ${e}. You can install them later from Settings.`);
        }
      }
    },
  };
}
```

- [ ] **Step 2: Refactor `renderStep` to support async + dynamic canProceed.**

Update `renderStep` in wizard.ts:

```ts
let pendingOnAdvance: (() => Promise<void>) | null = null;

function setCanProceed(can: boolean) {
  nextBtn.disabled = !can;
}

async function renderStep(n: number) {
  state.currentStep = n;
  stepNum.textContent = String(n);
  backBtn.disabled = n === 1;
  stepContainer.innerHTML = "";
  pendingOnAdvance = null;
  setCanProceed(false);

  switch (n) {
    case 1: {
      const { canProceed } = renderStep1Welcome(stepContainer, state);
      setCanProceed(canProceed);
      break;
    }
    case 2: {
      const result = await renderStep2ClaudeAndHooks(stepContainer, state, setCanProceed);
      pendingOnAdvance = result.onAdvance ?? null;
      // canProceed is toggled directly by the step via setCanProceed callback.
      break;
    }
    default: stepContainer.textContent = `Step ${n} (placeholder)`;
  }
  nextBtn.textContent = n === state.totalSteps ? "Finish" : "Next";
}
```

Adjust `renderStep2ClaudeAndHooks`'s signature to accept `setCanProceed: (can: boolean) => void` and call it from inside `check()`.

```ts
async function renderStep2ClaudeAndHooks(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): Promise<{ onAdvance?: () => Promise<void> }> { ... }
```

Update the Next button click handler to await `pendingOnAdvance` before advancing:

```ts
nextBtn.addEventListener("click", async () => {
  if (pendingOnAdvance) {
    nextBtn.disabled = true;
    try {
      await pendingOnAdvance();
    } catch (e) {
      console.warn("advance hook failed:", e);
    }
  }
  if (state.currentStep < state.totalSteps) {
    void renderStep(state.currentStep + 1);
  } else {
    void finish();
  }
});
```

- [ ] **Step 3: e2e — `wizard-detects-claude-cli.e2e.ts`.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 2 detects claude CLI when present", () => {
  it("detection shows ✅ and Next is enabled when claude is on PATH", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    // Force fresh-launch path so wizard auto-opens.
    // resetTestState should drop wizard_completed; if not, set it explicitly:
    // (helper change — see Task 21 if needed).

    await waitForAppReady();
    await wait(800);

    const status = await $(".wizard-detect-status");
    await status.waitForExist({ timeout: 5000 });
    // Wait for detection to complete.
    await browser.waitUntil(
      async () => (await status.getText()).includes("✅") || (await status.getText()).includes("❌"),
      { timeout: 5000 },
    );

    // On the dev/CI host, `claude` may or may not be installed. The spec
    // tolerates both: assert that the next button reflects detection.
    const found = (await status.getText()).includes("✅");
    const nextDisabled = await $(".wizard-next").getAttribute("disabled");
    if (found) {
      expect(nextDisabled).to.be.null;
    } else {
      expect(nextDisabled).to.not.be.null;
    }
  });
});
```

- [ ] **Step 4: e2e — `wizard-blocks-without-claude.e2e.ts`.**

This spec needs to run with `claude` NOT on PATH. The cleanest way: put a `PATH=` override into the spawn helper that strips the directory containing `claude` for this spec only, OR mock `detect_claude_cli` via a test-utils flag.

Cheapest: add a `cfg(feature = "test-utils")` env-flag override that forces `detect_claude_cli` to return `not found`:

In `claude_detect.rs` (add at top of `detect_claude_cli`):

```rust
#[cfg(feature = "test-utils")]
{
    if std::env::var("CMX_TEST_FORCE_CLAUDE_NOT_FOUND").is_ok() {
        return ClaudeDetection { found: false, version: None, path: None };
    }
}
```

Then the e2e:

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 2 blocks Next when claude CLI not detected", () => {
  before(() => {
    process.env.CMX_TEST_FORCE_CLAUDE_NOT_FOUND = "1";
  });
  after(() => {
    delete process.env.CMX_TEST_FORCE_CLAUDE_NOT_FOUND;
  });

  it("Next is disabled when claude is missing; Re-check button shown", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    await waitForAppReady();
    await wait(800);

    const status = await $(".wizard-detect-status");
    await browser.waitUntil(async () => (await status.getText()).includes("❌"), { timeout: 5000 });

    expect(await $(".wizard-next").getAttribute("disabled")).to.not.be.null;
    expect(await $(".wizard-recheck").isDisplayed()).to.equal(true);
  });
});
```

(The env var passes from the test process to the tauri-driver-launched app — confirm tauri-driver propagates env. If not, switch to a test-only Tauri command `_force_claude_detection_for_test(found: bool)` that toggles a static.)

- [ ] **Step 5: Run.**

```bash
cd e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/wizard-detects-claude-cli.e2e.ts --spec specs/wizard-blocks-without-claude.e2e.ts 2>&1 | tail -15
```

Expected: 2 passing.

- [ ] **Step 6: Commit.**

```bash
git add claude-multiplex/src/modals/wizard.ts claude-multiplex/src-tauri/src/claude_detect.rs claude-multiplex/e2e/specs/wizard-detects-claude-cli.e2e.ts claude-multiplex/e2e/specs/wizard-blocks-without-claude.e2e.ts
git commit -m "feat(plan-11): wizard step 2 — Claude CLI detection + hooks install"
```

---

## Task 16: Wizard step 3 — Starter folder

**Files:**
- Modify: `claude-multiplex/src/modals/wizard.ts`

- [ ] **Step 1: Add `renderStep3StarterFolder`.**

```ts
async function renderStep3StarterFolder(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): Promise<void> {
  container.innerHTML = `
    <h2>Step 3: Add a starting folder</h2>
    <p>Add or scan a folder to populate the repos panel. You can skip this and add folders later.</p>
    <div class="wizard-step3-actions">
      <button type="button" class="wizard-add-folder">Add folder…</button>
      <button type="button" class="wizard-scan-folder">Scan folder…</button>
    </div>
    <div class="wizard-repo-count">0 repos detected</div>
  `;

  const countEl = container.querySelector(".wizard-repo-count") as HTMLElement;
  async function refreshCount() {
    try {
      const repos = await invoke<unknown[]>("list_repos");
      countEl.textContent = `${repos.length} repo${repos.length === 1 ? "" : "s"} detected`;
    } catch (e) {
      console.warn("list_repos failed:", e);
    }
  }
  await refreshCount();

  const addBtn = container.querySelector(".wizard-add-folder") as HTMLButtonElement;
  const scanBtn = container.querySelector(".wizard-scan-folder") as HTMLButtonElement;

  // Reuse the existing Tauri dialog plugin.
  const { open: openDialog } = await import("@tauri-apps/plugin-dialog");

  addBtn.addEventListener("click", async () => {
    const picked = await openDialog({ directory: true });
    if (typeof picked !== "string") return;
    try {
      await invoke("add_folder", { path: picked });
      await refreshCount();
    } catch (e) {
      console.warn("add_folder failed:", e);
    }
  });

  scanBtn.addEventListener("click", async () => {
    const picked = await openDialog({ directory: true });
    if (typeof picked !== "string") return;
    try {
      await invoke("scan_for_repos", { rootPath: picked });
      await refreshCount();
    } catch (e) {
      console.warn("scan_for_repos failed:", e);
    }
  });

  setCanProceed(true); // Always skippable.
}
```

- [ ] **Step 2: Wire into `renderStep`.**

```ts
case 3: {
  await renderStep3StarterFolder(stepContainer, state, setCanProceed);
  break;
}
```

- [ ] **Step 3: Sanity check + commit.**

`npm run tauri dev`. Step 3 shows two buttons + count. Add a folder → count updates. Next is enabled.

```bash
git add claude-multiplex/src/modals/wizard.ts
git commit -m "feat(plan-11): wizard step 3 — starter folder picker (Add / Scan)"
```

---

## Task 17: Wizard step 4 — Settings dropdowns

**Files:**
- Modify: `claude-multiplex/src/modals/wizard.ts`
- Create: `claude-multiplex/e2e/specs/wizard-applies-settings.e2e.ts`

- [ ] **Step 1: Add `renderStep4Settings`.**

```ts
interface WizardSettings {
  default_model: string;
  default_auto_grid: string;
  notify_mode: string;
}

async function renderStep4Settings(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): Promise<void> {
  let current: WizardSettings;
  try {
    current = await invoke<WizardSettings>("get_settings");
  } catch (e) {
    console.warn("get_settings failed:", e);
    current = { default_model: "", default_auto_grid: "3x3", notify_mode: "unfocused" };
  }

  container.innerHTML = `
    <h2>Step 4: Defaults</h2>
    <label class="wizard-row">
      <span>Default model</span>
      <select class="wizard-default-model">
        <option value="">(use Claude's default)</option>
        <option value="opus">opus</option>
        <option value="sonnet">sonnet</option>
        <option value="haiku">haiku</option>
      </select>
    </label>
    <label class="wizard-row">
      <span>Default Auto-grid layout</span>
      <select class="wizard-default-auto-grid">
        <option value="2x2">2×2 (4 panes)</option>
        <option value="3x3">3×3 (9 panes)</option>
      </select>
    </label>
    <label class="wizard-row">
      <span>Notification mode</span>
      <select class="wizard-notify-mode">
        <option value="unfocused">When app is unfocused</option>
        <option value="always">Always</option>
      </select>
    </label>
  `;

  const modelSel = container.querySelector(".wizard-default-model") as HTMLSelectElement;
  const gridSel = container.querySelector(".wizard-default-auto-grid") as HTMLSelectElement;
  const notifySel = container.querySelector(".wizard-notify-mode") as HTMLSelectElement;
  modelSel.value = current.default_model;
  gridSel.value = current.default_auto_grid;
  notifySel.value = current.notify_mode;

  async function commit() {
    try {
      const fresh = await invoke<unknown>("get_settings") as Record<string, unknown>;
      fresh.default_model = modelSel.value;
      fresh.default_auto_grid = gridSel.value;
      fresh.notify_mode = notifySel.value;
      await invoke("save_settings", { settings: fresh });
    } catch (e) {
      console.warn("set_settings failed:", e);
    }
  }
  modelSel.addEventListener("change", () => void commit());
  gridSel.addEventListener("change", () => void commit());
  notifySel.addEventListener("change", () => void commit());

  setCanProceed(true);
}
```

(Confirmed: the Plan 10 invoke shape is `invoke("save_settings", { settings: ... })` — full-object overwrite. Read with `get_settings`, mutate locally, then save.)

- [ ] **Step 2: Wire into `renderStep`.**

```ts
case 4: {
  await renderStep4Settings(stepContainer, state, setCanProceed);
  break;
}
```

- [ ] **Step 3: e2e — `wizard-applies-settings.e2e.ts`.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 4 commits dropdown changes to settings.json", () => {
  it("changing notify mode at step 4 persists to backend", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    await waitForAppReady();
    await wait(800);

    // Skip steps 1, 2, 3.
    await $(".wizard-next").click();
    await wait(200);
    // Step 2 may block on detection — skip via test fixture to "found".
    // Easiest: ensure CMX_TEST_FORCE_CLAUDE_FOUND env is set OR rely on
    // the host having claude installed. For CI-friendliness, add a
    // detection override (see Task 15 Step 4 pattern, inverted).
    await browser.waitUntil(
      async () => !((await $(".wizard-next").getAttribute("disabled"))),
      { timeout: 5000 },
    );
    await $(".wizard-next").click();
    await wait(200);
    await $(".wizard-next").click(); // step 3 → 4
    await wait(400);

    const notifySel = await $(".wizard-notify-mode");
    await notifySel.selectByAttribute("value", "always");
    await wait(300);

    const settings = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("get_settings");
    }) as { notify_mode: string };
    expect(settings.notify_mode).to.equal("always");
  });
});
```

- [ ] **Step 4: Run + commit.**

```bash
cd e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/wizard-applies-settings.e2e.ts 2>&1 | tail -15
```

Expected: pass.

```bash
git add claude-multiplex/src/modals/wizard.ts claude-multiplex/e2e/specs/wizard-applies-settings.e2e.ts
git commit -m "feat(plan-11): wizard step 4 — defaults (model / auto-grid / notify mode)"
```

---

## Task 18: Wizard step 5 — Persistence explainer

**Files:**
- Modify: `claude-multiplex/src/modals/wizard.ts`

- [ ] **Step 1: Add `renderStep5Persistence`.**

```ts
function renderStep5Persistence(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): void {
  container.innerHTML = `
    <h2>Step 5: Sessions persist between launches</h2>
    <p>claude-multiplex remembers your Claude Code sessions. When you close and reopen the app:</p>
    <ul>
      <li>Previous sessions appear in the sidebar with a <em>"click to resume"</em> label.</li>
      <li>Clicking a resumable row resumes that conversation in place.</li>
      <li>Sessions hidden via the pane <code>−</code> button stay hidden until you click their sidebar row.</li>
    </ul>
    <p>You don't need to do anything for this to work — it's automatic.</p>
  `;
  setCanProceed(true);
}
```

- [ ] **Step 2: Wire + commit.**

```ts
case 5: { renderStep5Persistence(stepContainer, state, setCanProceed); break; }
```

```bash
git add claude-multiplex/src/modals/wizard.ts
git commit -m "feat(plan-11): wizard step 5 — session persistence explainer"
```

---

## Task 19: Wizard step 6 — Finish

**Files:**
- Modify: `claude-multiplex/src/modals/wizard.ts`

- [ ] **Step 1: Add `renderStep6Finish`.**

```ts
function renderStep6Finish(
  container: HTMLElement,
  _state: WizardState,
  setCanProceed: (can: boolean) => void,
): void {
  container.innerHTML = `
    <h2>All set!</h2>
    <p>You're ready to start using claude-multiplex.</p>
    <p>You can run this wizard again any time from Settings.</p>
  `;
  setCanProceed(true);
}
```

- [ ] **Step 2: Wire + commit.**

```ts
case 6: { renderStep6Finish(stepContainer, state, setCanProceed); break; }
```

The existing Next click handler already calls `finish()` on the last step (which sets `wizard_completed: true` and closes).

```bash
git add claude-multiplex/src/modals/wizard.ts
git commit -m "feat(plan-11): wizard step 6 — Finish"
```

---

## Task 20: First-launch hook + cancel-source flag + e2e completion

**Files:**
- Modify: `claude-multiplex/src/main.ts`
- Create: `claude-multiplex/e2e/specs/wizard-first-launch-shows.e2e.ts`
- Create: `claude-multiplex/e2e/specs/wizard-completion-persists.e2e.ts`
- Create: `claude-multiplex/e2e/specs/wizard-from-settings.e2e.ts`
- Create: `claude-multiplex/e2e/specs/wizard-installs-hooks.e2e.ts`

- [ ] **Step 1: First-launch hook in `main.ts`.**

After settings load, before sidebar/panes hydration:

```ts
import { openWizardModal } from "./modals/wizard";
// ...
const settings = await invoke<{ wizard_completed: boolean }>("get_settings");
if (!settings.wizard_completed) {
  await openWizardModal("first-launch");
}
// continue with the rest of hydration
```

(Place this after `settings.json` is known to exist — the wizard's own actions write through to settings, so a fresh app run with no settings.json should still trigger the wizard since `wizard_completed` defaults to `false`.)

- [ ] **Step 2: Cancel-source branch.**

In `wizard.ts`, ensure the cancel handler only flags `wizard_completed: true` when `source === "first-launch"`. Already done in Task 13's scaffold — verify and adjust if needed.

- [ ] **Step 3: e2e — `wizard-first-launch-shows.e2e.ts`.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard auto-opens on first launch", () => {
  it("fresh state with wizard_completed=false shows the wizard modal", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    await waitForAppReady();
    await wait(800);

    const wizard = await $(".wizard-modal");
    expect(await wizard.isExisting()).to.equal(true);
  });
});
```

(`resetTestState` should set `wizard_completed: false` in the seeded settings — adjust the helper if it doesn't already.)

- [ ] **Step 4: e2e — `wizard-completion-persists.e2e.ts`.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — completing the wizard prevents reopen on next launch", () => {
  it("clicking through to Finish sets wizard_completed=true and survives reload", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    await waitForAppReady();
    await wait(800);

    // Walk through. Step 2 may be the gate; for a CI host without claude,
    // expect the test to be skipped or use the force-found override.
    // (Add CMX_TEST_FORCE_CLAUDE_FOUND env-var override mirroring Task 15 step 4.)
    for (let i = 0; i < 6; i++) {
      await browser.waitUntil(
        async () => !((await $(".wizard-next").getAttribute("disabled"))),
        { timeout: 5000 },
      );
      await $(".wizard-next").click();
      await wait(200);
    }
    // Wizard closes after Finish.
    await wait(400);
    expect(await $(".wizard-modal").isExisting()).to.equal(false);

    await browser.refresh();
    await waitForAppReady();
    await wait(800);
    expect(await $(".wizard-modal").isExisting()).to.equal(false);
  });
});
```

- [ ] **Step 5: e2e — `wizard-from-settings.e2e.ts`.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, settingsPath } from "../helpers/spawn";
import * as fs from "node:fs";

void browser;

describe("Plan 11 — Settings → Run setup wizard reopens after completion", () => {
  it("from completed state, opening wizard via Settings shows the modal", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    // Pre-flag wizard_completed so first-launch doesn't trigger it.
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.wizard_completed = true;
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForAppReady();
    await wait(400);

    expect(await $(".wizard-modal").isExisting()).to.equal(false);

    // Open Settings via the cog button.
    await $("#settings").click();
    await wait(200);
    await $("#run-wizard-btn").click();
    await wait(400);

    expect(await $(".wizard-modal").isExisting()).to.equal(true);
  });
});
```

- [ ] **Step 6: e2e — `wizard-installs-hooks.e2e.ts`.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 2 install_hooks runs on Next when checked", () => {
  it("after advancing past step 2 with the box checked, hooks_installed reports true", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    await waitForAppReady();
    await wait(800);

    // Step 1 → 2.
    await $(".wizard-next").click();
    await wait(300);

    await browser.waitUntil(
      async () => !((await $(".wizard-next").getAttribute("disabled"))),
      { timeout: 5000 },
    );

    // Checkbox is checked by default. Click Next.
    await $(".wizard-next").click();
    await wait(800);

    const health = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("hooks_health");
    });
    expect(health).to.equal("healthy");
  });
});
```

(Confirmed: the existing command is `hooks_health`, returning `"healthy" | "drifted" | "missing"`.)

- [ ] **Step 7: Run + commit.**

```bash
cd e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/wizard-first-launch-shows.e2e.ts --spec specs/wizard-completion-persists.e2e.ts --spec specs/wizard-from-settings.e2e.ts --spec specs/wizard-installs-hooks.e2e.ts 2>&1 | tail -20
```

Expected: 4 passing.

```bash
git add claude-multiplex/src/main.ts claude-multiplex/e2e/specs/wizard-first-launch-shows.e2e.ts claude-multiplex/e2e/specs/wizard-completion-persists.e2e.ts claude-multiplex/e2e/specs/wizard-from-settings.e2e.ts claude-multiplex/e2e/specs/wizard-installs-hooks.e2e.ts
git commit -m "feat(plan-11): wizard first-launch hook + cancel-source branching + 4 e2e specs"
```

---

## Task 21: Release script + release-readme template

**Files:**
- Create: `claude-multiplex/scripts/build-release.ps1`
- Create: `docs/release-readme.md`
- Create: `LICENSE` (if not present)

- [ ] **Step 1: Check for LICENSE.**

```bash
ls -la LICENSE 2>&1 || echo "missing"
```

If missing, create one (MIT is the typical default for OSS Tauri apps; if user has another preference, ask first):

```
MIT License

Copyright (c) 2026 jeastaugh

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- [ ] **Step 2: Create `docs/release-readme.md`.**

```markdown
# claude-multiplex

A Windows desktop app for managing multiple Claude Code sessions.

## First run

1. Double-click `claude-multiplex.exe`. (No installation needed.)
2. Windows may show a "Windows protected your PC" warning — click **More info → Run anyway**. (We don't code-sign yet.)
3. The setup wizard walks you through detecting Claude Code, installing hooks, and adding your first folder.

## Where data lives

- Settings + sessions: `%LOCALAPPDATA%\ClaudeMultiplex\`
- Hooks: registered in your `~\.claude\settings.json` (you'll be prompted before they're added).

## Uninstalling

- Delete `claude-multiplex.exe`.
- Delete `%LOCALAPPDATA%\ClaudeMultiplex\` to remove session data.
- (Optional) Remove the hooks the wizard installed via Settings → Advanced → Uninstall hooks before deleting the .exe.

## Requirements

- Windows 10 (1809+) or Windows 11.
- WebView2 Runtime (preinstalled on supported Windows versions).
- Claude Code CLI on `PATH`. See https://docs.claude.com/en/docs/claude-code/setup.

## Issues / questions

This is an early release — feedback welcome.
```

- [ ] **Step 3: Create `claude-multiplex/scripts/build-release.ps1`.**

```powershell
#!/usr/bin/env pwsh
# Build a portable .zip release of claude-multiplex.
# Run from claude-multiplex/ root.

$ErrorActionPreference = "Stop"

# Read version from tauri.conf.json (no jq dep — use ConvertFrom-Json).
$tauriConf = Get-Content -Raw "src-tauri/tauri.conf.json" | ConvertFrom-Json
$version = $tauriConf.version

Write-Host "Building claude-multiplex v$version (release)..."

# 1. Frontend bundle.
npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }

# 2. Cargo release build.
cargo tauri build --release
if ($LASTEXITCODE -ne 0) { throw "cargo tauri build failed" }

# 3. Stage the release dir.
$stageDir = "../dist-release/claude-multiplex-v$version-windows-x64"
if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

Copy-Item "src-tauri/target/release/claude-multiplex.exe" "$stageDir/claude-multiplex.exe"
Copy-Item "../LICENSE" "$stageDir/LICENSE"
Copy-Item "../docs/release-readme.md" "$stageDir/README.md"

# 4. Zip.
$zipPath = "$stageDir.zip"
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path "$stageDir/*" -DestinationPath $zipPath

Write-Host ""
Write-Host "Release artifact: $zipPath"
Get-Item $zipPath | Format-List Name, Length, LastWriteTime
```

- [ ] **Step 4: Test the script (will produce an unsigned local build).**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" pwsh scripts/build-release.ps1
```

Expected: a zip appears at `dist-release/claude-multiplex-v0.1.0-windows-x64.zip`. Confirm contents:

```bash
unzip -l ../dist-release/claude-multiplex-v0.1.0-windows-x64.zip
```

Should list `claude-multiplex.exe`, `LICENSE`, `README.md`.

- [ ] **Step 5: Commit.**

```bash
git add claude-multiplex/scripts/build-release.ps1 docs/release-readme.md LICENSE
git commit -m "feat(plan-11): release script + release-readme template + LICENSE"
```

---

## Task 22: Smoke verification + spike-results doc

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-07-plan-11-release-smoke.md`

- [ ] **Step 1: Run pre-flight.**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --workspace --no-fail-fast 2>&1 | grep -E "test result:" | tail -25
npx tsc --noEmit
npx tsc --noEmit -p e2e
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npx tauri build --debug --no-bundle --features test-utils 2>&1 | tail -5
```

All clean.

- [ ] **Step 2: Run full e2e suite.**

```bash
cd e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e 2>&1 | tail -30
```

Expected: ≥ 90% first-attempt pass rate (Plan 10 baseline 49/51 = 96%).

- [ ] **Step 3: Build the release zip.**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" pwsh scripts/build-release.ps1
```

- [ ] **Step 4: Manual smoke — packaged-build toast attribution.**

Copy the `.exe` to a clean directory (e.g., `C:\Temp\cmx-release-test\`). Double-click to launch. Walk through the wizard or click Cancel. Spawn a session, drive a Notification (alt-tab away if needed). Confirm the OS toast attribution shows "claude-multiplex" rather than "Windows PowerShell".

- [ ] **Step 5: Manual smoke — full feature walk on the packaged exe.**

Run through the same 9 items from Plan 10's smoke walk (search/filter, open in explorer, live kind, sub-folder validation, prefix migration, hidden persistence, notifications, settings notify_mode, __cmxTest) PLUS Plan 11 additions:

- Collapsible sidebar toggles + persists.
- Per-repo terminal button opens cmd.exe at the repo path.
- Sub-folder rows show ↗ + ⌨ on hover (no −).
- Settings Advanced section hides default_cmd / default_args / default_cwd / terminal_cmd / hooks UI.
- Settings footer shows version + SHA + build date.
- "Run setup wizard…" button reopens the wizard.

- [ ] **Step 6: Write the spike-results doc.**

`docs/superpowers/spike-results/2026-05-07-plan-11-release-smoke.md`:

```markdown
# Plan 11 Smoke Verification — 2026-05-07

**Spec:** `docs/superpowers/specs/2026-05-07-claude-multiplex-plan-11-first-release-design.md`
**Plan:** `docs/superpowers/plans/2026-05-07-claude-multiplex-plan-11-first-release.md`
**Branch / HEAD:** `feat/plan-11-first-release` / `<HEAD>`

## Summary

[PASS / PARTIAL / FAIL] — [one-line summary]

## Pre-flight

- [ ] cargo test --workspace — [N tests pass]
- [ ] tsc --noEmit (src + e2e) — clean
- [ ] tauri build --debug — clean
- [ ] e2e suite first-attempt rate — [N/M]

## Release artifact

- Zip path: `dist-release/claude-multiplex-v0.1.0-windows-x64.zip`
- Size: [N MB]
- Contents: claude-multiplex.exe, LICENSE, README.md

## Packaged-build smoke (.exe run from clean dir)

[Walk through the 9 + 6 items, mark each ✅ / ❌ with notes]

## Residual debt going into Plan 12

[Anything found during smoke that didn't get fixed in flight]
```

Fill in actual results.

- [ ] **Step 7: Commit.**

```bash
git add docs/superpowers/spike-results/2026-05-07-plan-11-release-smoke.md
git commit -m "docs(plan-11): smoke walk results + release artifact verification"
```

---

## Task 23: Final pre-flight, tag, merge

- [ ] **Step 1: Final pre-flight rerun (after any in-flight smoke fixes).**

Same commands as Task 22 step 1. Must be all green.

- [ ] **Step 2: Tag v0.1.0.**

```bash
git -C "C:\Users\jeastaugh\source\repos\Experiments\WorkSpace" tag -a v0.1.0 -m "claude-multiplex v0.1.0 — first portable release"
```

- [ ] **Step 3: Merge to master.**

```bash
git -C "C:\Users\jeastaugh\source\repos\Experiments\WorkSpace" checkout master
git -C "C:\Users\jeastaugh\source\repos\Experiments\WorkSpace" merge --no-ff feat/plan-11-first-release -m "Merge plan 11: first release — collapsible sidebar, setup wizard, terminal button, versioning, portable .zip"
```

- [ ] **Step 4: Verify.**

```bash
git -C "C:\Users\jeastaugh\source\repos\Experiments\WorkSpace" log --oneline -3
git -C "C:\Users\jeastaugh\source\repos\Experiments\WorkSpace" tag --list "v*"
```

Expected: merge commit at HEAD; `v0.1.0` listed.

- [ ] **Step 5: Mark P11 brainstorm task complete.**

```
TaskUpdate(taskId: "263", status: "completed")
```

---

## Self-review checklist (controller before kicking off)

- All tasks contain exact code blocks, not "implement X" placeholders.
- Type names align across tasks: `terminal_cmd`, `terminal_args`, `wizard_completed`, `sidebarCollapsed`, `ClaudeDetection`, `AppInfo`, `WizardSource`.
- Task 6 introduces `_last_terminal_spawn_for_test`; Task 9 uses it.
- Task 8 stubs the wizard launcher button; Task 13 wires it.
- All wizard tasks (13, 15, 17, 19, 20) use the **`save_settings`** command with `{ settings: <full-object> }` — confirmed against Plan 10's `src/modals/settings.ts:134`. No partial-update command exists; read-modify-write only.
- `hooks_health` returns `"healthy" | "drifted" | "missing"` — Task 20 step 6 asserts `"healthy"`.
- `buildBackdrop(modal, onClose)` — confirmed signature from `src/modals/_helpers.ts:9`. Task 13 uses this signature.
- The Settings modal gear button has `id="settings"` (Task 20's wizard-from-settings spec clicks `#settings`, not `#settings-btn`).
- Task 15 e2e specs depend on a `CMX_TEST_FORCE_CLAUDE_NOT_FOUND` env override; Task 17 + 20 may need a `_FOUND` counterpart for hosts where claude isn't installed. The executor should add the corresponding override if any wizard e2e fails on the test host because of detection state.
- Task 21 LICENSE creation: if the user has not chosen a license, the executor should pause and ask before committing one — this affects the release.
- Plan 11 does NOT touch the about:blank flake (logged in Plan 10's residual debt).

## Residual debt going into Plan 12

Inherits from Plan 10's residual list (about:blank flake, tray menu, FsWatcher, drag-and-drop reorder, renaming, .gitignore-aware traversal, jumpToPage, code-signing, GitHub release / CI). Plus anything new found during Plan 11 smoke.
