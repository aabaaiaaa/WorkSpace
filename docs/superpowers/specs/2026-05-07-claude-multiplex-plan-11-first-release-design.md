# Claude-Multiplex Plan 11 — First Release Design

**Date:** 2026-05-07
**Goal:** Ship the first portable release of claude-multiplex (`v0.1.0`) by clearing all logged release blockers, adding versioning visibility, and documenting a manual local-build release procedure.
**Distribution:** Portable Windows `.zip` (`claude-multiplex-v0.1.0-windows-x64.zip`) — no GitHub release, no CI, no installer. Built locally and shared by other means.

## Goals

1. Clear all release blockers logged during Plan 10 smoke:
   - Collapsible sidebar.
   - First-time setup wizard (re-runnable from Settings).
   - Per-repo "Open terminal here" button.
   - Hover affordances ("Open in Explorer", "Open terminal here") on sub-folder rows.
   - Settings "Advanced" section hiding `default_cmd`, `default_args`, hooks install/uninstall, and the new `terminal_cmd` / `terminal_args`.
   - Verify Windows toast attribution in a packaged build.
2. Surface app version in the Settings modal (version + short SHA + build date).
3. Produce a documented portable build procedure that yields a single distributable `.zip`.

## Non-goals

- GitHub release / CI workflow (deferred until distribution channel is decided).
- Code signing.
- macOS / Linux builds (Plan 11 is Windows-only, like Plan 10).
- New session-resume behavior (the wizard explains the existing functionality; no new auto-resume code).
- Drag-to-collapse the sidebar via the resize handle (chevron button only).
- A separate About dialog (versioning lives in Settings footer).
- NSIS or MSI installers.

---

## Architecture

Plan 11 is mostly UX surface work. Three new backend commands:

- `detect_claude_cli` — spawns `claude --version`, returns `{found: bool, version: Option<String>, path: Option<String>}`.
- `open_terminal(path: String)` — validates the path, spawns `terminal_cmd` with `terminal_args` and `current_dir(path)`.
- `get_app_info` — returns `{version: String, sha: String, build_date: String}`.

Three Settings struct additions (atomic-write JSON, default-on-missing):

- `terminal_cmd: String` — default `"cmd.exe"`.
- `terminal_args: Vec<String>` — default `[]`.
- `wizard_completed: bool` — default `false`.

One `LayoutState` field addition:

- `sidebarCollapsed: bool` (camelCase wire format) — default `false`.

`build.rs` learns to embed git SHA + build timestamp at compile time via `env!`.

## Components / Data Flow

### Section A — Release artifact + versioning + verification

**`build.rs`** (claude-multiplex/src-tauri/build.rs, modified):

```rust
fn main() {
    let sha = std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "unknown".to_string());
    let build_date = chrono::Utc::now().format("%Y-%m-%d").to_string();
    println!("cargo:rustc-env=GIT_SHA={sha}");
    println!("cargo:rustc-env=BUILD_DATE={build_date}");
    tauri_build::build();
}
```

`chrono` added as a build-dependency (already a transitive dep). Re-run on every build (no `rerun-if-*` directives).

**`get_app_info` command** (claude-multiplex/src-tauri/src/app_info.rs, new):

```rust
#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        sha: env!("GIT_SHA").to_string(),
        build_date: env!("BUILD_DATE").to_string(),
    }
}
```

**Settings modal footer** (src/modals/settings.ts): on open, invoke `get_app_info` and render `claude-multiplex v{version} ({sha} / {build_date})` in a small grey footer below the new Advanced section. Dev builds (where `GIT_SHA` evaluates to whatever was set at build time) show whatever was current — acceptable for dev. Production builds show release values.

**Release procedure** (`scripts/build-release.ps1`, new):

```powershell
# Build production .exe
npm run build
cargo tauri build --release
# Stage release dir
$outDir = "dist-release/claude-multiplex-v$(jq -r .version src-tauri/tauri.conf.json)-windows-x64"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
Copy-Item target/release/claude-multiplex.exe "$outDir/claude-multiplex.exe"
Copy-Item LICENSE "$outDir/LICENSE"
Copy-Item docs/release-readme.md "$outDir/README.md"
# Zip
Compress-Archive -Path "$outDir/*" -DestinationPath "$outDir.zip"
```

`docs/release-readme.md` is a static template explaining first-run, where data lives (`%LOCALAPPDATA%\ClaudeMultiplex`), and uninstall (delete the folder + the .exe). Plan 11 creates this file once.

**Packaged-build toast verification:** smoke task only, not a code change. After producing the zip, manually run the .exe from a clean dir, drive a Notification, confirm toast attribution shows "claude-multiplex" instead of the launching shell. Document in spike-results.

### Section B — Collapsible sidebar + Settings Advanced

**Sidebar collapse:**

- A new `<button id="sidebar-toggle" class="sidebar-toggle">◀</button>` placed at the top-right edge of `#sidebar` (absolute-positioned).
- Click toggles `#sidebar.classList.toggle("collapsed")` and writes the new state to `LayoutState.sidebarCollapsed` via the existing layout-state save path.
- CSS: `#sidebar.collapsed { width: 16px; min-width: 16px; }`. Children `#repos-panel`, `#sessions-panel`, vertical resize handle: `display: none` while collapsed. Horizontal resize handle (`#resize-horizontal`): hidden while collapsed.
- Chevron flips: `◀` when expanded, `▶` when collapsed.
- On hydrate, the saved state is applied to the DOM before first xterm mount, avoiding a layout reflow flash.

**Settings Advanced section:**

The Settings modal HTML grows a `<details class="advanced">` element after the existing fields and before the new version footer:

```html
<details class="advanced">
  <summary>Advanced</summary>
  <!-- moved verbatim from current positions: -->
  <div class="settings-row"><!-- default_cmd input --></div>
  <div class="settings-row"><!-- default_args input --></div>
  <div class="settings-row"><!-- default_cwd input --></div>
  <div class="settings-row"><!-- terminal_cmd input (NEW) --></div>
  <div class="settings-row"><!-- terminal_args input (NEW) --></div>
  <div class="settings-row"><!-- hooks install/uninstall buttons + status --></div>
</details>
```

`terminal_cmd` is a text input with default `"cmd.exe"`. `terminal_args` is the same whitespace-args input style as `default_args` (parsed via existing `parseWhitespaceArgs`). A help-text line under `terminal_cmd` reads:

> "On Windows, `cmd.exe` and `pwsh.exe` open at the selected path automatically. For Windows Terminal, set the command to `wt.exe` and args to `-d .`"

Default `<details>` is collapsed (no `open` attribute). Once the user clicks to expand, it stays expanded for the life of that modal session — closing and reopening the Settings modal returns it to collapsed (native `<details>` behavior).

A new "Run setup wizard…" button sits at the bottom of the Settings modal, below the Advanced `<details>` and above the version footer. Click opens the wizard.

### Section C — Per-repo terminal button + sub-folder hover affordances

**`open_terminal` command** (claude-multiplex/src-tauri/src/commands.rs or new file, decided during impl):

```rust
#[tauri::command]
pub fn open_terminal(
    path: String,
    settings: tauri::State<...>,
) -> Result<(), String> {
    if !std::path::Path::new(&path).exists() {
        return Err(format!("path does not exist: {path}"));
    }
    let s = settings.read().unwrap();
    let mut cmd = std::process::Command::new(&s.terminal_cmd);
    cmd.args(&s.terminal_args).current_dir(&path);
    cmd.spawn().map_err(|e| format!("spawn failed: {e}"))?;
    Ok(())
}
```

**Repos panel** (src/panels/repos.ts):

- `buildRepoRow` and `buildDirRow` both grow a `⌨` button between the existing `↗` (Open in Explorer) and `−` (Remove, repos only).
- Same hover-show pattern as `↗`: the buttons are visually hidden until the parent row is hovered (existing CSS `.repo-row:hover .open-explorer-btn { ... }` extended to `.open-terminal-btn`).
- `dir-row` rows get `↗` and `⌨` only — no `−` (sub-folders aren't entries in `repos.json`).
- Click handler invokes `open_terminal` with the row's path. On error, surfaces the existing `notifyMissingPath` toast and triggers a panel refresh (matching the existing Open-in-Explorer error path).
- Buttons get `tabIndex = -1` and `mousedown` preventDefault to avoid stealing focus.

Resulting hover layout:

```
▸ ⎇ MyRepo                ↗ ⌨ −
  ▸ ▢ src                 ↗ ⌨
  ▸ ▢ tests               ↗ ⌨
```

### Section D — Setup wizard

**Detection:** `Settings.wizard_completed: bool` (default false). On `main.ts` hydrate, after Settings load, if `!wizard_completed`, the wizard modal opens before any other UI initialization (sidebar, panes, etc.). A "Run setup wizard…" button in Settings re-opens the wizard at any time.

**Wizard module:** new `src/modals/wizard.ts`, mirroring the structure of `src/modals/settings.ts`:

- `openWizardModal()` — public entry; constructs the modal, mounts step 1, returns a Promise that resolves on Finish or Cancel.
- Internal step functions `renderStep1Welcome`, `renderStep2ClaudeAndHooks`, `renderStep3StarterFolder`, `renderStep4Settings`, `renderStep5Persistence`, `renderStep6Finish`.
- A small state object `wizardState = { currentStep: 1, claudeDetection: null, hooksToInstall: false }` — note step 4 dropdowns write through to settings immediately, so they don't need transient state.
- Footer with `Back`, `Next`, `Cancel` buttons. `Next` is enabled/disabled per step's validation rule.

**Step 1 — Welcome.** Static text + "Get started" (advances to step 2). No validation. Cancel button enabled (with confirmation).

**Step 2 — Claude CLI + hooks.**

On step entry, invoke `detect_claude_cli`. While pending, show a spinner. On result:

- Found: ✅ "Claude Code v{version} detected at `{path}`". Below: `<input type="checkbox" checked> Install hooks (recommended)`. Next enabled.
- Missing: ❌ "Claude CLI not found." Below: link "How to install Claude Code (opens in browser)" + "Re-check" button. Next disabled until detection succeeds.

On Next: if checkbox checked, invoke `install_hooks`. If install fails, inline error and stay on step. If success, advance.

**Step 3 — Starter folder.** Two buttons: "Add folder…" (calls `add_folder`) and "Scan folder…" (calls `scan_for_repos`). A live count below: "{n} repos detected" — updates after each click via `list_repos`. Next is always enabled (skippable). No validation.

**Step 4 — Settings pass.** Three rows, each a labeled `<select>` prefilled from current settings:

- Default model: same options as the Settings modal's model field.
- Default auto-grid: same options as `default_auto_grid`.
- Notify mode: `unfocused` / `always`.

`change` event on each invokes `set_settings` immediately with the updated value. Next is always enabled.

**Step 5 — Persistence explainer.** Static text:

> "claude-multiplex remembers your sessions between launches. When you close and reopen the app, your previous sessions appear in the sidebar with a 'click to resume' label — clicking the row resumes that Claude Code conversation in place. Hidden panes (the `−` button on a pane) also persist."

Next is always enabled.

**Step 6 — Finish.** "All set!" button. On click: invoke `set_settings` to flip `wizard_completed = true`, then close the modal.

**Cancel:** at any step, opens a small confirmation prompt: "Skip setup? You can run it again from Settings." Confirm → `set_settings { wizard_completed: true }`, close. Decline → return to wizard.

**Re-running from Settings:** "Run setup wizard…" button calls `openWizardModal()` ignoring `wizard_completed`. Inside the wizard, prefilled values reflect current settings. Finish writes through (re-asserts `wizard_completed: true`, harmless if already true). Cancel just closes — does NOT change `wizard_completed` when reopened from Settings (because the user explicitly opened it, so their decision to cancel is "stop running it now," not "never show this again").

This needs a small flag passed to `openWizardModal({ source: "first-launch" | "settings" })` so Cancel behavior can branch.

**HTML structure** (modal):

```html
<div class="modal-backdrop wizard-backdrop">
  <div class="modal wizard-modal">
    <div class="wizard-progress">Step 2 / 6</div>
    <div class="wizard-step-container"><!-- step content swapped in --></div>
    <div class="wizard-footer">
      <button class="back">Back</button>
      <button class="next">Next</button>
      <button class="cancel">Cancel</button>
    </div>
  </div>
</div>
```

CSS extends existing `modals.css` with `.wizard-*` classes.

## Error Handling

- **`detect_claude_cli` spawn fails** (e.g., `claude` not on PATH): returns `{found: false, ...}`. Step 2 disables Next.
- **`install_hooks` fails:** existing error path surfaces a status string in the wizard step body. Wizard does not advance until user retries or unchecks the box.
- **`open_terminal` fails / path missing:** existing missing-path toast pattern. Panel refreshes.
- **`get_app_info` fails:** Settings footer falls back to `claude-multiplex (version unknown)`.
- **Sidebar collapsed state corrupt in layout.json:** falls back to `false` (the existing `serde(default)` pattern handles this for free).

## Testing

### Cargo unit tests

- `detect_claude_cli`: parsing tests — happy version output, missing binary, garbled output. Use `which::which` for path resolution; mockable.
- `open_terminal`: spawn-arg construction tests with a fake `terminal_cmd`. Skip the actual spawn (unreliable in CI).
- `Settings { wizard_completed, terminal_cmd, terminal_args }`: round-trip tests in `settings_pipeline.rs`.
- `LayoutState { sidebarCollapsed }`: round-trip test in `layout_state.rs`.

### e2e specs (new)

- `wizard-first-launch-shows.e2e.ts` — fresh `LOCALAPPDATA`, app boots, wizard appears.
- `wizard-completion-persists.e2e.ts` — finish wizard, restart app, wizard does not reappear.
- `wizard-from-settings.e2e.ts` — completed state, Settings → "Run setup wizard…" → wizard opens.
- `wizard-detects-claude-cli.e2e.ts` — uses the existing `fake_claude` binary (or a stubbed PATH); detection succeeds.
- `wizard-blocks-without-claude.e2e.ts` — claude not on PATH, Next at step 2 disabled.
- `wizard-installs-hooks.e2e.ts` — checkbox checked at step 2 + Next → hooks present in `~/.claude/settings.json`.
- `wizard-applies-settings.e2e.ts` — change model dropdown at step 4 → settings.json reflects it after Next.
- `sidebar-collapse-persists.e2e.ts` — toggle chevron, restart, sidebar still collapsed.
- `repos-open-terminal.e2e.ts` — click ⌨ on a repo row, verify the spawn-arg recorder picked up the right `terminal_cmd` invocation. (Test build wraps the spawn in a recorder, similar to the Plan 10 `_last_attention_count_for_test`.)
- `repos-subfolder-hover-affordances.e2e.ts` — expand a repo, hover a sub-folder, verify ↗ and ⌨ buttons appear (no − button).

### Smoke (post-build)

- Build the release zip, copy `.exe` to a clean dir, run, drive a Notification, confirm toast attribution = "claude-multiplex".

### Pre-flight

- `cargo test --workspace` — all green.
- `tsc --noEmit` and `tsc --noEmit -p e2e` — clean.
- `npx tauri build --debug --no-bundle --features test-utils` — clean.
- Full e2e suite first-attempt rate ≥ 90% (Plan 10 baseline: 49/51).

## File Structure

**New files:**

- `claude-multiplex/src-tauri/src/app_info.rs` — `get_app_info` command.
- `claude-multiplex/src-tauri/src/claude_detect.rs` — `detect_claude_cli` command.
- `claude-multiplex/src/modals/wizard.ts` — wizard modal entry + steps.
- `claude-multiplex/scripts/build-release.ps1` — local release builder.
- `docs/release-readme.md` — template README packed into the release zip.
- New e2e specs as listed above.

**Modified files:**

- `claude-multiplex/src-tauri/build.rs` — embed git SHA + build date.
- `claude-multiplex/src-tauri/Cargo.toml` — add `chrono` build-dependency.
- `claude-multiplex/src-tauri/src/settings.rs` — add `terminal_cmd`, `terminal_args`, `wizard_completed`.
- `claude-multiplex/src-tauri/src/layout_state.rs` — add `sidebarCollapsed`.
- `claude-multiplex/src-tauri/src/lib.rs` — register new commands.
- `claude-multiplex/src-tauri/src/commands.rs` — `open_terminal` command.
- `claude-multiplex/src/main.ts` — first-launch wizard hook on hydrate.
- `claude-multiplex/src/modals/settings.ts` — Advanced `<details>`, version footer, "Run setup wizard…" button.
- `claude-multiplex/src/modals/modals.css` — wizard styles, sidebar-toggle button.
- `claude-multiplex/src/panels/repos.ts` — `⌨` button on repo + dir rows; `↗` on dir rows.
- `claude-multiplex/src/layout.ts` — sidebar collapse state read/write.
- `claude-multiplex/index.html` — `<button id="sidebar-toggle">` placement.

## Phasing & Dependencies

The wizard depends on Settings/Layout state additions and the new commands, so the natural order is:

1. State additions (`terminal_cmd`, `terminal_args`, `wizard_completed`, `sidebarCollapsed`) + cargo round-trip tests.
2. New backend commands (`detect_claude_cli`, `open_terminal`, `get_app_info`) + cargo unit tests.
3. `build.rs` SHA/build-date embedding.
4. Settings UI: Advanced `<details>` + new fields + version footer.
5. Repos panel: `⌨` button + sub-folder `↗`/`⌨`.
6. Sidebar collapse.
7. Setup wizard (heaviest, last).
8. Release script + smoke.

The implementation plan will decompose each into bite-sized steps with TDD where the surface allows.

## Residual debt going into Plan 12

- About:blank cold-start flake (still 2 specs flake per suite run; documented in Plan 7).
- Tray menu (Show window / Quit) and click-to-select-attention-source.
- Pretty hand-pixel-art tray icon variants.
- macOS / Linux tray-icon variants and overall cross-platform support.
- FsWatcher auto-refresh of the repos panel.
- Drag-and-drop reorder of repos.
- Renaming entries.
- `.gitignore`-aware traversal.
- Re-introduce `jumpToPage` if/when keyboard shortcuts for page nav are added.
- Code-signing the portable .exe to dodge Windows SmartScreen warnings.
- Dedicated About dialog if/when more metadata needs to surface.
- GitHub-release / CI workflow once distribution channel is decided.
