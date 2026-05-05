# Claude Multiplex Plan 6 — First-class Spawn UX + Multi-pane Grid + Settings

**Date:** 2026-05-05
**Status:** Design approved, ready for implementation planning
**Parent design:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`
**Predecessors:** Plans 1–5 (foundation, hooks, multi-session, reliability, persistence)
**Smoke result:** `docs/superpowers/spike-results/2026-05-05-plan-5-smoke.md` (PASS — 8/8 manual smoke steps)

## 1. Goal

Replace the dev-mode top-bar (cmd / args / cwd inputs + Spawn / Kill buttons) with a proper "feels-like-real-app" surface: a `+ New Session` modal with a native folder picker, a Settings dialog for defaults and hooks management, and a multi-pane grid that shows multiple sessions side-by-side with two layout modes (Auto and Fixed). Persist the layout state across app restarts so workspaces survive close+reopen — including showing previously-mounted sessions as Resumable panes that activate on click.

This is the milestone where the app becomes usable as a real workspace tool rather than a developer harness. Every smoke run since Plan 3 has friction-tested by typing `cmd.exe /c claude` repeatedly; Plan 6 makes that one click. Multi-pane unlocks the "watch claude work in repo A while editing repo B" workflow that single-pane couldn't.

## 2. Scope

### In

**A — First-class spawn UX:**

- **New top-bar layout** in `index.html`: `+ New Session` button (left), conditional `[hooks: …]` warning label (only when status ≠ healthy), `Layout: <mode>` dropdown, `⚙ Settings` gear (right). Removes: cmd / args / cwd inputs, Spawn / Kill buttons.
- **New Session modal** (`src/modals/new_session.ts`): cwd field with native folder picker (`tauri-plugin-dialog`), Advanced expander for per-session model + extra args overrides, Cancel/Create buttons. Pre-fills from settings.
- **Settings modal** (`src/modals/settings.ts`): `default_cmd`, `default_model`, `default_args`, `default_cwd` fields; Hooks section (status row + Install / Uninstall / Reinstall buttons that wrap the existing Plan 2 commands).
- **Settings persistence** at `%LOCALAPPDATA%/ClaudeMultiplex/settings.json`. New backend module `settings.rs` with `load()` / `save()`. Atomic-rename via the existing `paths::atomic_write`. New Tauri commands `get_settings` / `save_settings`.
- **`spawn_pty` defaults resolution**: when `cmd` is empty (passed by the New Session modal), backend reads from `settings.json` and uses `default_cmd`. Frontend constructs args as `[--model <model> if non-empty] + default_args + per-session extras`.
- **`tauri-plugin-dialog` v2 dependency** added (frontend npm + backend Cargo). Used solely for the native folder picker.

**B — Multi-pane grid + layout persistence:**

- **`LayoutMode` enum**: `Auto`, `Fixed1x2`, `Fixed2x2`, `Fixed3x3`. Persisted at `%LOCALAPPDATA%/ClaudeMultiplex/layout.json` alongside `pane_assignments: Vec<Option<String>>` (session ids per slot; Auto ignores).
- **Backend module `layout_state.rs`** with `load()` / `save()`, default state (Auto, no assignments). New Tauri commands `get_layout_state` / `save_layout_state`.
- **Frontend module `src/layout.ts`** owning the layout state, the panes container reconciliation, and pane focus.
- **Auto mode rendering**: panes container is a CSS grid; class controls grid-template (`grid-1x1`, `grid-1x2`, `grid-2x2`, `grid-3x2`, `grid-3x3`, `grid-4x4`) computed from visible-session count. Visible = all live + all Resumable. Sorted by `lastEventAtMs` desc.
- **Fixed mode rendering**: grid class fixed to the chosen mode (2 / 4 / 9 slots). Each slot is either a session pane (mounted from the assignment) OR an empty picker slot (clickable to assign a session not currently in another pane). Picker lists live + Resumable sessions.
- **Auto-fill in Fixed mode**: when a new session is spawned (via New Session modal) OR when a Resumable session is resumed, the layout module auto-assigns it to the first empty slot if one exists. If all slots full, the session lives in the sidebar but isn't visible until the user manually assigns it.
- **Mount/unmount on visibility change**: pane DOM nodes are appended to `#panes` when visible and detached when not. xterm's TerminalHandle is cached on the SessionEntry so re-attach is idempotent (just `appendChild` the cached node and call `fit.fit()`).
- **Resumable pane visual**: when a session is in Resumable state but appears in a pane (because it was assigned in the layout, or appears in Auto), the pane shows a dimmed, click-to-resume placeholder instead of an xterm. No xterm mounted yet. Click → `mountAndResumeSession` upgrades the pane to live.
- **Empty Fixed slot picker**: a small modal opens when an empty slot is clicked, listing live + Resumable sessions not currently in another pane. Picking one assigns it to the slot.
- **On app reopen**: layout state hydrated AFTER session hydrate. Panes pre-populated with prior sessions in Resumable state (no auto-spawn — the user clicks each pane or sidebar row to actually run `claude --resume`).

**Sidebar ↔ pane interactions:**

- **Hover sidebar row → highlight corresponding pane** via a `.row-hover-target` class (transient outline, not a focus change).
- **Click sidebar row** routes through `layout.handleSidebarClick`:
  - Live and in a pane → focus that pane.
  - Live and not in a pane (Fixed mode, all slots full) → no-op (or open the slot picker — see Risks).
  - Resumable and in a pane (Resumable state) → trigger resume on that pane.
  - Resumable and not in a pane → existing `cmx:resume-row-clicked` event fires; `mountAndResumeSession` runs; layout auto-fills if Fixed.
- **`active` class semantics shift**: in Plan 3 it meant "the single visible pane". In Plan 6 it means "the focused pane". Visual unchanged.

**Conditional hooks label in top-bar:**

- `[hooks: ...]` label hidden via `.hidden` CSS class when status is `healthy`.
- Shown (and colored / styled appropriately) when status is `drifted` or `missing`.
- Existing refresh triggers preserved (DOMContentLoaded, window-focus, click-to-recheck on the label itself when visible).

### Out (deferred to Plan 7+)

- **Disk-based scrollback persistence + static last-output snapshot in Resumable panes.** Resumable panes show a "click to resume" placeholder, not a static frame. claude `--resume` reprints the conversation on activation; the placeholder is functionally adequate. Plan 7 candidate if user feedback requests previewing.
- **Right-click context menu on sidebar rows or panes** (rename, duplicate, delete-multiple, etc.). Plan 6 keeps single-action affordances (✕ to close, body-click to focus / resume).
- **Settings UI polish: themes, keyboard shortcuts, font size.** Plan 6's settings exposes 4 fields + hooks section. Theme system + chrome polish is Plan 7+.
- **Sidecar bundling for release builds** (embedding hook-helper.exe / fake-claude.exe in the Tauri installer). Independent of UX work; Plan 7+.
- **Persistence test isolation refactor** (Plan 5 carry-forward — `persistence` module needs `dir: &Path` parameter). Same class of bug applies to `settings` and `layout_state` modules; address all three together in a Plan 7 cleanup pass.
- **Multi-platform support** (macOS, Linux). Windows-only v1 throughout. `tauri-plugin-dialog` is cross-platform, but no testing on other OSes.
- **Pane-to-pane drag-and-drop reordering in Fixed mode.** v1 has the picker assignment workflow only.
- **Tab grouping** (multiple workspaces with separate layout states). v1 is one workspace per app instance.

## 3. Architecture (high-level)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Frontend (TS)                                                                │
│  ├─ index.html ────── new top-bar markup (no cmd/args/cwd inputs;            │
│  │                    + New Session button, Layout dropdown, ⚙ gear)         │
│  ├─ src/main.ts ───── wires top-bar buttons to modal openers; calls          │
│  │                    layout.hydrateLayoutState after session hydrate;       │
│  │                    refreshHooksHealth toggles label visibility            │
│  ├─ src/modals/                                                              │
│  │   ├─ new_session.ts ─ openNewSessionModal(); folder picker via            │
│  │   │                    tauri-plugin-dialog; Create → invoke spawn_pty    │
│  │   ├─ settings.ts ───── openSettingsModal(); load → render → save loop;    │
│  │   │                    Hooks section uses install_hooks/uninstall_hooks/  │
│  │   │                    hooks_health Tauri commands (Plan 2)               │
│  │   ├─ slot_picker.ts ── openSlotPicker(slotIdx); lists candidate sessions; │
│  │   │                    click → layout.assignSessionToSlot                 │
│  │   └─ modals.css ────── shared modal backdrop / box / fields styles        │
│  ├─ src/layout.ts ──── new module: LayoutState mgmt + pane reconciliation +  │
│  │                     focus model + sidebar↔pane routing                    │
│  ├─ src/sidebar.ts ─── adds mouse hover handlers; click handler routes       │
│  │                     through layout.handleSidebarClick instead of direct   │
│  │                     setActiveSession                                      │
│  ├─ src/sessions.ts ── addSession calls layout.onSessionAdded; removeSession │
│  │                     calls layout.onSessionRemoved; setActiveSession       │
│  │                     becomes a thin wrapper / is removed in favor of       │
│  │                     layout.focusPane                                      │
│  └─ src/styles.css ─── grid classes (grid-1x1 .. grid-4x4), pane state       │
│                        classes (.live, .resumable, .empty, .focused,         │
│                        .row-hover-target), top-bar conditional .hidden       │
│         │ tauri invoke: get_settings, save_settings, get_layout_state,       │
│         │ save_layout_state, install_hooks, uninstall_hooks, hooks_health,   │
│         │ open (folder picker via plugin-dialog), spawn_pty (existing)       │
│         ▼                                                                    │
│ Backend (Rust)                                                               │
│  ├─ src/settings.rs ── new. Settings struct with serde defaults; load(),    │
│  │                     save() via paths::atomic_write                        │
│  ├─ src/layout_state.rs new. LayoutMode enum + LayoutState struct; load(),   │
│  │                     save() via paths::atomic_write                        │
│  ├─ src/commands.rs ── new commands: get_settings, save_settings,            │
│  │                     get_layout_state, save_layout_state. spawn_pty        │
│  │                     resolves cmd from settings.default_cmd when empty     │
│  ├─ src/paths.rs ───── two new helpers: settings_path(), layout_path()       │
│  └─ src/lib.rs ────── register tauri_plugin_dialog::init();                  │
│                       register the 4 new commands in invoke_handler         │
└──────────────────────────────────────────────────────────────────────────────┘
```

The new modules (`settings`, `layout_state`) follow the established `persistence.rs` pattern from Plan 5: serde struct + `load()`/`save()` + atomic-rename. The big work is frontend: top-bar refactor, two new modal modules, the layout engine, the focus model, the sidebar↔pane routing.

## 4. Data model + persistence

### `settings.json` — user preferences

Path: `%LOCALAPPDATA%/ClaudeMultiplex/settings.json`. Loaded once at app start and on each `Settings` modal open.

```json
{
  "default_cmd": "claude",
  "default_model": "opus",
  "default_args": [],
  "default_cwd": "C:\\Users\\jeastaugh\\source\\repos"
}
```

Backend (`src/settings.rs`):

```rust
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct Settings {
    #[serde(default = "default_cmd_value")]
    pub default_cmd: String,
    #[serde(default)]
    pub default_model: String,
    #[serde(default)]
    pub default_args: Vec<String>,
    #[serde(default)]
    pub default_cwd: Option<String>,
}

fn default_cmd_value() -> String { "claude".to_string() }

impl Default for Settings {
    fn default() -> Self {
        Self {
            default_cmd: default_cmd_value(),
            default_model: String::new(),
            default_args: Vec::new(),
            default_cwd: None,
        }
    }
}

pub fn path() -> Result<std::path::PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("settings.json"))
}

pub fn load() -> Result<Settings>;          // returns Settings::default() if file absent or malformed
pub fn save(settings: &Settings) -> Result<()>;  // atomic_write
```

Tauri commands:

```rust
#[tauri::command]
pub fn get_settings() -> Result<Settings, String> {
    settings::load().map_err(|e| format!("load: {e}"))
}

#[tauri::command]
pub fn save_settings(settings: Settings) -> Result<(), String> {
    settings::save(&settings).map_err(|e| format!("save: {e}"))
}
```

### `layout.json` — workspace state

Path: `%LOCALAPPDATA%/ClaudeMultiplex/layout.json`. Loaded once at app start; written debounced (250ms) on every change.

```json
{
  "mode": "fixed_2x2",
  "assignments": ["session-id-1", "session-id-2", null, null]
}
```

Backend (`src/layout_state.rs`):

```rust
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LayoutMode {
    Auto,
    Fixed1x2,
    Fixed2x2,
    Fixed3x3,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct LayoutState {
    pub mode: LayoutMode,
    pub assignments: Vec<Option<String>>,
}

impl Default for LayoutState {
    fn default() -> Self {
        Self { mode: LayoutMode::Auto, assignments: vec![] }
    }
}

pub fn path() -> Result<std::path::PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("layout.json"))
}

pub fn load() -> Result<LayoutState>;
pub fn save(state: &LayoutState) -> Result<()>;
```

Tauri commands `get_layout_state` and `save_layout_state` mirror the Settings ones.

### Why two files instead of one

- **Different lifecycles.** Settings: user explicitly edits, infrequent writes. Layout state: changes on every layout-mode-toggle, every Fixed-slot-assignment, every session start/end (Auto reflows). Lots of small writes.
- **Different semantics.** Settings represents user intent. Layout state represents app state.
- **Failure isolation.** A malformed `layout.json` doesn't lose the user's Settings.

### Pane assignment validity

When loading `layout.json`, an assignment may reference a `session_id` that no longer exists in the in-memory store (the session was closed via ✕ and its file deleted). The frontend resolves invalid assignments to `None` silently. The next `save_layout_state` write reflects the cleanup.

### `spawn_pty` defaults resolution

`commands::spawn_pty` already takes `cmd: String` as a parameter. Plan 6 changes its body: if the parameter is empty, resolve from settings:

```rust
let resolved_cmd = if cmd.is_empty() {
    crate::settings::load()
        .map(|s| s.default_cmd)
        .unwrap_or_else(|_| "claude".to_string())
} else {
    cmd
};
```

Frontend (modals/new_session.ts) passes `cmd: ""` and constructs args from settings + per-session inputs. The dev-mode top-bar's prior behavior (passing the user's typed `cmd`) is removed because the inputs are gone.

## 5. New Session modal + Settings modal + Slot picker

### File structure

```
claude-multiplex/src/modals/
  ├── modals.css        Shared backdrop, box, field, button styles
  ├── new_session.ts    openNewSessionModal()
  ├── settings.ts       openSettingsModal()
  └── slot_picker.ts    openSlotPicker(slotIdx) → Promise<sessionId | null>
```

### Shared modal infrastructure

`modals.css` provides:

```css
.modal-backdrop {
  position: fixed; inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex; align-items: center; justify-content: center;
  z-index: 1000;
}
.modal {
  background: #232323;
  border: 1px solid #444;
  border-radius: 6px;
  padding: 16px;
  min-width: 360px; max-width: 480px;
  color: #d4d4d4;
  box-shadow: 0 4px 24px rgba(0,0,0,0.5);
}
.modal h4 { margin: 0 0 12px 0; font-size: 14px; color: #eee; }
.modal .field { display: flex; flex-direction: column; margin-bottom: 10px; }
.modal .field label { font-size: 11px; color: #aaa; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.5px; }
.modal input[type="text"] { background: #1a1a1a; color: #d4d4d4; border: 1px solid #444; border-radius: 3px; padding: 5px 8px; font-size: 12px; }
.modal .actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
.modal button.primary { background: #0a5; color: #fff; border: 0; border-radius: 3px; padding: 6px 14px; cursor: pointer; font-weight: 600; }
.modal button.cancel { background: transparent; color: #aaa; border: 1px solid #555; border-radius: 3px; padding: 6px 14px; cursor: pointer; }
.modal .helper { color: #777; font-size: 11px; margin-top: 4px; font-style: italic; }
.modal .advanced-toggle { color: #888; font-size: 11px; cursor: pointer; margin-bottom: 8px; user-select: none; }
.modal .field-row { display: flex; gap: 6px; }
.modal button.browse { background: #2a2a2a; color: #ccc; border: 1px solid #444; border-radius: 3px; padding: 5px 10px; cursor: pointer; font-size: 11px; }
```

Each modal module exports an async `open*` function that builds the modal element, appends it to `document.body`, attaches Esc / backdrop-click → close handlers, and resolves when the user closes it (Cancel) or completes the action (Save / Create / pick).

### New Session modal

```ts
import { invoke } from "@tauri-apps/api/core";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

export async function openNewSessionModal(): Promise<void> {
    const settings = await invoke<Settings>("get_settings");
    const modal = buildModal(settings);
    document.body.appendChild(modal);
    
    return new Promise<void>(resolve => {
        const close = () => { modal.remove(); resolve(); };
        attachCloseHandlers(modal, close);
        
        const browseBtn = modal.querySelector(".browse")! as HTMLButtonElement;
        browseBtn.onclick = async () => {
            const cwdInput = modal.querySelector("[data-field='cwd']")! as HTMLInputElement;
            const path = await openFolderDialog({ directory: true, defaultPath: cwdInput.value });
            if (typeof path === "string") cwdInput.value = path;
        };
        
        const advancedToggle = modal.querySelector(".advanced-toggle")! as HTMLElement;
        const advancedFields = modal.querySelector(".advanced-fields")! as HTMLElement;
        advancedToggle.onclick = () => {
            const isHidden = advancedFields.hasAttribute("hidden");
            if (isHidden) advancedFields.removeAttribute("hidden");
            else advancedFields.setAttribute("hidden", "");
            advancedToggle.textContent = isHidden ? "▾ Advanced options" : "▸ Advanced options";
        };
        
        const createBtn = modal.querySelector("button.primary")! as HTMLButtonElement;
        createBtn.onclick = async () => {
            const cwd = (modal.querySelector("[data-field='cwd']") as HTMLInputElement).value.trim();
            if (!cwd) {
                // simple inline error
                return;
            }
            const model = (modal.querySelector("[data-field='model']") as HTMLInputElement).value.trim()
                || settings.default_model;
            const extraArgsRaw = (modal.querySelector("[data-field='extra-args']") as HTMLInputElement).value.trim();
            const extraArgs = extraArgsRaw ? extraArgsRaw.split(/\s+/) : [];
            
            const args: string[] = [];
            if (model) args.push("--model", model);
            args.push(...settings.default_args);
            args.push(...extraArgs);
            
            try {
                await invoke<string>("spawn_pty", {
                    cmd: "",
                    args,
                    cwd,
                    env: [],
                    cols: 80, rows: 24,
                });
                close();
            } catch (e) {
                console.warn("spawn_pty failed:", e);
                // show inline error
            }
        };
    });
}
```

### Settings modal

Same pattern but populates from `get_settings`, has a Hooks section, calls `save_settings` on save.

```ts
export async function openSettingsModal(): Promise<void> {
    const settings = await invoke<Settings>("get_settings");
    const modal = buildModal(settings);
    document.body.appendChild(modal);
    
    return new Promise<void>(resolve => {
        const close = () => { modal.remove(); resolve(); };
        attachCloseHandlers(modal, close);
        
        // Browse button for cwd field
        const browseBtn = modal.querySelector(".browse")! as HTMLButtonElement;
        browseBtn.onclick = async () => { /* same as new_session */ };
        
        // Hooks section: refresh on open, after install/uninstall.
        const hooksStatus = modal.querySelector("[data-hooks-status]")! as HTMLElement;
        const installBtn = modal.querySelector("[data-action='install-hooks']")! as HTMLButtonElement;
        const uninstallBtn = modal.querySelector("[data-action='uninstall-hooks']")! as HTMLButtonElement;
        
        await refreshHooksStatus(hooksStatus);
        
        installBtn.onclick = async () => {
            try { await invoke("install_hooks"); } catch (e) { console.warn("install_hooks failed:", e); }
            await refreshHooksStatus(hooksStatus);
            // Also refresh the top-bar's hooks label.
            window.dispatchEvent(new CustomEvent("cmx:hooks-status-changed"));
        };
        uninstallBtn.onclick = async () => {
            try { await invoke("uninstall_hooks"); } catch (e) { console.warn("uninstall_hooks failed:", e); }
            await refreshHooksStatus(hooksStatus);
            window.dispatchEvent(new CustomEvent("cmx:hooks-status-changed"));
        };
        
        const saveBtn = modal.querySelector("button.primary")! as HTMLButtonElement;
        saveBtn.onclick = async () => {
            const updated: Settings = {
                default_cmd: (modal.querySelector("[data-field='cmd']") as HTMLInputElement).value.trim() || "claude",
                default_model: (modal.querySelector("[data-field='model']") as HTMLInputElement).value.trim(),
                default_args: parseWhitespaceArgs((modal.querySelector("[data-field='args']") as HTMLInputElement).value),
                default_cwd: (modal.querySelector("[data-field='cwd']") as HTMLInputElement).value.trim() || null,
            };
            try {
                await invoke("save_settings", { settings: updated });
                close();
            } catch (e) {
                console.warn("save_settings failed:", e);
            }
        };
    });
}

async function refreshHooksStatus(el: HTMLElement): Promise<void> {
    try {
        const status = await invoke<string>("hooks_health");
        el.dataset.status = status;
        el.textContent = status === "healthy" ? "● Healthy"
            : status === "drifted" ? "⚠ Drifted (entries differ from expected)"
            : "⚠ Missing (hooks not installed in claude settings)";
    } catch {
        el.textContent = "✗ Status check failed";
    }
}
```

### Slot picker modal

Used only in Fixed mode when a user clicks an empty slot OR via the layout module to assign a session. Lists live + Resumable sessions not currently in another pane.

```ts
export async function openSlotPicker(
    slotIdx: number,
    candidates: SessionEntry[],
): Promise<string | null> {
    const modal = buildSlotPickerModal(candidates);
    document.body.appendChild(modal);
    
    return new Promise<string | null>(resolve => {
        const close = (sessionId: string | null) => { modal.remove(); resolve(sessionId); };
        attachCloseHandlers(modal, () => close(null));
        
        modal.querySelectorAll("[data-session-id]").forEach(el => {
            el.addEventListener("click", () => {
                const sessionId = (el as HTMLElement).dataset.sessionId!;
                close(sessionId);
            });
        });
    });
}
```

Caller (in `layout.ts`):

```ts
async function handleEmptySlotClick(slotIdx: number): Promise<void> {
    const candidates = unassignedSessions();
    if (candidates.length === 0) return;  // nothing to pick from
    const picked = await openSlotPicker(slotIdx, candidates);
    if (picked) assignSessionToSlot(picked, slotIdx);
}
```

### Top-bar conditional hooks label

`main.ts` (existing `refreshHooksHealth` updated):

```ts
async function refreshHooksHealth(): Promise<void> {
    const label = document.getElementById("hooks-label");
    if (!label) return;
    try {
        const result: string = await invoke("hooks_health");
        if (result === "healthy") {
            label.classList.add("hidden");
        } else {
            label.classList.remove("hidden");
            label.textContent = `[hooks: ${result}]`;
            label.dataset.status = result;
        }
    } catch {
        label.classList.remove("hidden");
        label.textContent = `[hooks: ?]`;
    }
}
```

`styles.css`:
```css
.hooks-label.hidden { display: none; }
.hooks-label[data-status="missing"] { color: #f55; }
.hooks-label[data-status="drifted"] { color: #fa3; }
```

Listen for `cmx:hooks-status-changed` (fired from Settings modal) to refresh:

```ts
window.addEventListener("cmx:hooks-status-changed", () => { refreshHooksHealth(); });
```

## 6. Multi-pane grid + layout state (frontend)

### `src/layout.ts` module surface

```ts
export type LayoutMode = "auto" | "fixed_1x2" | "fixed_2x2" | "fixed_3x3";

export interface LayoutState {
    mode: LayoutMode;
    assignments: (string | null)[];
}

// At app start, after sessions hydrate.
export async function hydrateLayoutState(panesContainer: HTMLElement): Promise<void>;

// Top-bar dropdown handler.
export function setLayoutMode(mode: LayoutMode): void;

// Called by sessions.ts.
export function onSessionAdded(sessionId: string): void;
export function onSessionRemoved(sessionId: string): void;
export function onSessionStateChanged(sessionId: string): void;

// Sidebar interactions.
export function handleSidebarClick(sessionId: string): void;
export function highlightPaneForRow(sessionId: string, on: boolean): void;

// Pane-side interactions.
export function focusPane(sessionId: string): void;
export function focusedSession(): string | null;

// Used by Resumable-pane click + slot-picker pickers.
export function assignSessionToSlot(sessionId: string, slotIdx: number): void;
```

### Module-level state

```ts
let state: LayoutState = { mode: "auto", assignments: [] };
let focusedSessionId: string | null = null;
let panesContainer: HTMLElement;
let saveTimer: number | null = null;
```

### Mount/unmount-on-visibility model

The current Plan 5 model creates a `<div class="pane">` for every session at addSession time and toggles `display: none` to hide. Plan 6 changes this:

- Each `SessionEntry` still owns its `paneEl` (cached, persistent). For Resumable entries that haven't been mounted, `paneEl` is created lazily by the layout module (NOT by sessions.ts) when the layout decides the pane should be visible.
- Reconciliation appends visible panes to `#panes` in DOM order matching the grid slots, and detaches non-visible panes. xterm survives detach+reattach cleanly.
- After every reconcile, call `paneEl.termHandle.fit.fit()` on each visible live pane (the new layout slot may have different dimensions). The existing onResize → pty_resize wiring (Plan 4) syncs the backend automatically.

### Auto mode rendering

```ts
function visibleSessionsAuto(): SessionEntry[] {
    return getAllSessions();  // sessions.ts already sorts by lastEventAtMs desc
}

function gridClassForCount(n: number): string {
    if (n <= 1) return "grid-1x1";
    if (n === 2) return "grid-1x2";
    if (n <= 4) return "grid-2x2";
    if (n <= 6) return "grid-3x2";
    if (n <= 9) return "grid-3x3";
    return "grid-4x4";
}

function renderAuto(): void {
    const visible = visibleSessionsAuto();
    panesContainer.className = `panes ${gridClassForCount(visible.length)}`;
    reconcilePanes(visible.map(s => s.sessionId));
}
```

### Fixed mode rendering

```ts
function slotsForMode(mode: LayoutMode): number {
    switch (mode) {
        case "fixed_1x2": return 2;
        case "fixed_2x2": return 4;
        case "fixed_3x3": return 9;
        default: return 0;
    }
}

function gridClassForMode(mode: LayoutMode): string {
    switch (mode) {
        case "fixed_1x2": return "grid-1x2";
        case "fixed_2x2": return "grid-2x2";
        case "fixed_3x3": return "grid-3x3";
        default: return "grid-1x1";
    }
}

function renderFixed(): void {
    const slotCount = slotsForMode(state.mode);
    while (state.assignments.length < slotCount) state.assignments.push(null);
    state.assignments.length = slotCount;
    panesContainer.className = `panes ${gridClassForMode(state.mode)}`;
    reconcileSlots(state.assignments);
}
```

### Reconcile (the only tricky part)

```ts
function reconcilePanes(orderedSessionIds: string[]): void {
    // Remove panes from #panes that aren't in the new ordered list.
    const existing = Array.from(panesContainer.querySelectorAll<HTMLElement>(".pane[data-session-id]"));
    for (const el of existing) {
        if (!orderedSessionIds.includes(el.dataset.sessionId!)) {
            el.remove();
        }
    }
    // Append panes for sessions newly in the visible set, in order.
    // Detach + re-append existing panes so DOM order matches grid order.
    panesContainer.innerHTML = "";  // remove the rest (keeps cached elements alive via SessionEntry)
    for (const sessionId of orderedSessionIds) {
        const entry = sessions.get(sessionId);
        if (!entry) continue;
        let pane = entry.paneEl;
        if (!pane) {
            pane = createResumablePanePlaceholder(entry);
            entry.paneEl = pane;
        }
        panesContainer.appendChild(pane);
        if (entry.termHandle) entry.termHandle.fit.fit();
    }
}

function reconcileSlots(assignments: (string | null)[]): void {
    panesContainer.innerHTML = "";
    assignments.forEach((sessionId, idx) => {
        if (sessionId) {
            const entry = sessions.get(sessionId);
            if (!entry) {
                // Stale assignment — replace with empty slot.
                state.assignments[idx] = null;
                panesContainer.appendChild(buildEmptySlot(idx));
                return;
            }
            let pane = entry.paneEl;
            if (!pane) {
                pane = createResumablePanePlaceholder(entry);
                entry.paneEl = pane;
            }
            panesContainer.appendChild(pane);
            if (entry.termHandle) entry.termHandle.fit.fit();
        } else {
            panesContainer.appendChild(buildEmptySlot(idx));
        }
    });
}
```

### Resumable pane placeholder

```ts
function createResumablePanePlaceholder(entry: SessionEntry): HTMLDivElement {
    const pane = document.createElement("div");
    pane.className = "pane resumable";
    pane.dataset.sessionId = entry.sessionId;
    pane.innerHTML = `
        <div class="resumable-content">
            <div class="resumable-name">${escapeHtml(entry.name)}</div>
            <div class="resumable-hint">Click to resume</div>
        </div>
    `;
    pane.addEventListener("click", () => {
        if (pane.classList.contains("resumable")) {
            // Trigger mountAndResumeSession and let it upgrade the placeholder
            // into a live xterm pane.
            mountAndResumeSession(entry.sessionId, panesContainer);
        }
    });
    return pane;
}
```

`mountAndResumeSession` (Plan 5) creates the xterm via `mountTerminal(paneEl)`, attaches listeners, invokes `resume_session`. It needs to ALSO swap the pane's classes from `resumable` → `live` and clear the placeholder content. Plan 6 adjusts `mountAndResumeSession` to accept the existing paneEl rather than creating a new one.

### Empty slot placeholder

```ts
function buildEmptySlot(idx: number): HTMLDivElement {
    const slot = document.createElement("div");
    slot.className = "pane empty";
    slot.dataset.slotIdx = String(idx);
    const candidates = unassignedSessions();
    slot.innerHTML = `
        <div class="empty-content">
            <div class="empty-hint">＋ Click to assign a session</div>
            <div class="empty-detail">${candidates.length} session(s) available</div>
        </div>
    `;
    if (candidates.length > 0) {
        slot.addEventListener("click", () => handleEmptySlotClick(idx));
    } else {
        slot.classList.add("disabled");
    }
    return slot;
}
```

### Auto-fill in Fixed mode

```ts
export function onSessionAdded(sessionId: string): void {
    if (state.mode !== "auto") {
        const idx = state.assignments.findIndex(s => s === null);
        if (idx >= 0) {
            state.assignments[idx] = sessionId;
        }
    }
    rerender();
    persistLayout();
}
```

`onSessionRemoved` symmetric: clear the slot in Fixed mode; in Auto, just re-render (the visible-set computation drops the session).

### Focus model

```ts
export function focusPane(sessionId: string): void {
    if (focusedSessionId === sessionId) return;
    if (focusedSessionId) {
        const prev = sessions.get(focusedSessionId);
        prev?.paneEl?.classList.remove("focused");
    }
    focusedSessionId = sessionId;
    const next = sessions.get(sessionId);
    if (next?.paneEl) {
        next.paneEl.classList.add("focused");
        next.termHandle?.term.focus();
    }
    sidebarRefreshActiveHighlight();
}
```

`sidebar.ts::buildRow` updated:

```ts
row.addEventListener("mouseenter", () => layout.highlightPaneForRow(session.sessionId, true));
row.addEventListener("mouseleave", () => layout.highlightPaneForRow(session.sessionId, false));
row.addEventListener("click", () => {
    if (session.lastState === "resumable") {
        window.dispatchEvent(new CustomEvent("cmx:resume-row-clicked", { detail: { sessionId: session.sessionId } }));
    } else {
        layout.handleSidebarClick(session.sessionId);
    }
});
```

`layout.handleSidebarClick`:

```ts
export function handleSidebarClick(sessionId: string): void {
    const entry = sessions.get(sessionId);
    if (!entry) return;
    const pane = panesContainer.querySelector(`.pane[data-session-id="${sessionId}"]`);
    if (pane) {
        focusPane(sessionId);
        return;
    }
    // Live but not in a pane → only possible in Fixed mode with all slots full
    // OR Auto mode reflowing. In Auto, the next render cycle should make it
    // visible. In Fixed, open the slot picker to let the user pick where it goes.
    if (state.mode !== "auto") {
        const emptyIdx = state.assignments.findIndex(s => s === null);
        if (emptyIdx >= 0) {
            assignSessionToSlot(sessionId, emptyIdx);
        }
        // If all slots full, no-op for now — user has to manually free a slot first.
    }
}
```

### CSS grid classes

```css
#panes.panes {
    display: grid;
    gap: 4px;
    width: 100%;
    height: 100%;
}
.panes.grid-1x1 { grid-template-columns: 1fr; grid-template-rows: 1fr; }
.panes.grid-1x2 { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr; }
.panes.grid-2x2 { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; }
.panes.grid-3x2 { grid-template-columns: 1fr 1fr 1fr; grid-template-rows: 1fr 1fr; }
.panes.grid-3x3 { grid-template-columns: 1fr 1fr 1fr; grid-template-rows: 1fr 1fr 1fr; }
.panes.grid-4x4 { grid-template-columns: 1fr 1fr 1fr 1fr; grid-template-rows: 1fr 1fr 1fr 1fr; }
```

### Pane state classes

```css
.pane { background: #1e1e1e; border: 1px solid #444; border-radius: 3px; overflow: hidden; position: relative; }
.pane.live { /* normal xterm rendering */ }
.pane.resumable { opacity: 0.65; cursor: pointer; display: flex; align-items: center; justify-content: center; text-align: center; }
.pane.resumable:hover { opacity: 0.85; background: #222; }
.pane.empty { background: #1a1a1a; border: 1px dashed #444; cursor: pointer; display: flex; align-items: center; justify-content: center; text-align: center; }
.pane.empty.disabled { cursor: default; opacity: 0.5; }
.pane.empty:hover:not(.disabled) { background: #222; border-color: #555; }
.pane.focused { border: 1px solid #5fa; box-shadow: 0 0 0 1px #5fa inset; }
.pane.row-hover-target { outline: 1px solid #5fa; outline-offset: -2px; }
```

### Persistence (debounced save)

```ts
function persistLayout(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
        invoke("save_layout_state", { layout: state }).catch(e =>
            console.warn("save_layout_state failed:", e),
        );
        saveTimer = null;
    }, 250);
}
```

### Hydrate sequence at app start

`main.ts::DOMContentLoaded`:

```ts
// 1. Plan 5 hydrate (sessions/*.json → SessionEntry as Resumable)
await hydrateFromBackend(panes);
hydrateSidebar();

// 2. Plan 6 layout hydrate (layout.json → LayoutState; reconcile panes)
await layout.hydrateLayoutState(panes);

// 3. setActiveSession(null) — Plan 5 (no auto-active)
setActiveSession(null);

// 4. Wire cmx:resume-row-clicked → mountAndResumeSession (Plan 5)
window.addEventListener("cmx:resume-row-clicked", e => {
    const detail = (e as CustomEvent<{ sessionId: string }>).detail;
    mountAndResumeSession(detail.sessionId, panes).catch(err =>
        console.warn("mountAndResumeSession failed:", err),
    );
});

// 5. Top-bar wiring
document.getElementById("new-session")!.addEventListener("click", () => {
    openNewSessionModal().catch(e => console.warn("openNewSessionModal failed:", e));
});
document.getElementById("settings")!.addEventListener("click", () => {
    openSettingsModal().catch(e => console.warn("openSettingsModal failed:", e));
});
const layoutSelect = document.getElementById("layout-mode") as HTMLSelectElement;
layoutSelect.addEventListener("change", () => layout.setLayoutMode(layoutSelect.value as LayoutMode));
```

## 7. Open questions (resolved)

- **Two persistence files vs one?** Two — different lifecycles, different semantics, failure isolation.
- **Auto mode growth pattern?** 1 → 1×1, 2 → 1×2, 3-4 → 2×2, 5-6 → 3×2, 7-9 → 3×3, 10+ → 4×4 (plateaus). Documented in `gridClassForCount`.
- **Pane focus visual?** Green border (`#5fa`), 1px solid + 1px inset shadow. Same color as the existing sidebar `.active` row background tint.
- **Session ends in Fixed mode → slot behavior?** Slot becomes empty (picker shown). Auto-fill happens on next spawn / resume.
- **Sidebar click on live session in Fixed mode with all slots full?** No-op for v1. User has to free a slot first. Plan 7 candidate: prompt to swap.
- **Fixed → Auto mode toggle?** Current assignments are dropped (not preserved across Auto mode); when toggling back to Fixed, slots start empty. Documented behavior.
- **Auto → Fixed mode toggle when more sessions exist than the Fixed mode has slots?** Top N by `lastEventAtMs` desc fill the slots; the rest live in the sidebar but aren't visible. User can swap manually.

## 8. Risks

1. **xterm reattach across detach/mount cycles.** The mount/unmount-on-visibility model relies on xterm tolerating `paneEl.remove()` followed by a later `panesContainer.appendChild(paneEl)`. xterm's internal canvas + WebGL renderer should survive but `fit.fit()` MUST be called after re-attach to re-measure the new slot size. Mitigation: comprehensive E2E that rapidly switches Auto ↔ Fixed and asserts no rendering corruption.

2. **`tauri-plugin-dialog` Windows-only assumption.** Plugin is cross-platform but we only test Windows. Documented; a future cross-platform pass would re-validate.

3. **Mode switch with live sessions present.** Switching from Auto with 5 sessions to Fixed 2×2 means 3 sessions become invisible (sidebar-only). Confusion risk. Mitigation: Settings UI helper text describes the behavior; Plan 7 candidate: warn-on-toggle if visible-set would shrink.

4. **`save_layout_state` debounce + app-close race.** If the user changes layout state then immediately closes the app, the 250ms debounce timer may not fire before window-close. Mitigation: also save synchronously in a `beforeunload` handler. Or shorten the debounce to 100ms (acceptable given the writes are tiny).

5. **Empty slot picker cardinality.** If `unassignedSessions()` returns 0, the empty slot is non-clickable. Edge case where the user is stuck (Fixed mode, all sessions in panes, can't add more without freeing one). User has to use the New Session modal which auto-fills (or close one of the existing assignments).

6. **Settings modal save round-trip preserves unknown fields?** Serde with explicit struct fields will *drop* unknown fields on parse. Mitigation: keep Settings struct fields explicit; if a future plan adds new fields, document migration. v1 has no version field.

7. **Pane focus → xterm.term.focus() — keyboard input route.** xterm only accepts keystrokes for the focused terminal. If multiple panes are visible, only the focused one receives input. Confirm this works by E2E with two panes (type into pane A, focus pane B, type → input goes to B).

8. **Plan 6 + Plan 5 sessions.ts integration.** `addSession` (Plan 5) currently creates the paneEl in the lightweight branch (Resumable) by setting it to `null`. Plan 6 needs to create the paneEl LAZILY when the layout decides to mount the session. The `mountLiveSession` path still creates it eagerly. Refactor: `addSession` always passes `null` for paneEl/termHandle, and `mountLiveSession` / `mountAndResumeSession` populate them. Layout module CREATES the placeholder (Resumable) paneEl when it needs to render the pane. Three creation paths instead of one — manageable but worth a careful refactor.

## 9. Testing strategy

### Unit (`#[cfg(test)] mod tests` in Rust)

- `settings::load` / `save` round-trip; defaults applied for missing file or partial JSON; unknown JSON fields ignored gracefully.
- `layout_state::load` / `save` round-trip; LayoutMode serialization round-trip (snake_case enum names).

### Integration (Rust, `src-tauri/tests/`)

- `tests/settings_pipeline.rs` — write Settings → load → assert all fields preserved including the `default_cmd` default fallback when JSON omits it.
- `tests/layout_pipeline.rs` — write LayoutState → load → assert preserved. Verify malformed file falls back to `LayoutState::default()` (Auto, empty assignments).

### Frontend unit (Vitest or similar) — pure logic only

- `gridClassForCount(n)` returns expected class for n=0..12.
- `slotsForMode(mode)` returns 2 / 4 / 9 for the three Fixed modes.
- Auto-fill on `onSessionAdded` finds first null slot in Fixed mode.
- `unassignedSessions()` returns sessions not in any current assignment.

### E2E (`claude-multiplex/e2e/specs/`)

- **`new-session-modal.e2e.ts`** — click `+ New Session` → modal opens → fill cwd → Create → row appears + xterm pane shows.
- **`settings-modal.e2e.ts`** — click ⚙ → modal opens → change `default_model` to `opus` → Save → reopen → verify persisted. Verify hooks status row shows current state.
- **`layout-auto.e2e.ts`** — spawn 1, 2, 3, 4 sessions; assert `#panes` element has class `grid-1x1`, `grid-1x2`, `grid-2x2`, `grid-2x2` (3 still maps to 2x2).
- **`layout-fixed.e2e.ts`** — set Layout 2×2 → spawn 1 session → assert it auto-fills slot 0 → spawn 2nd → slot 1 → spawn 3rd → slot 2 → spawn 4th → slot 3 → spawn 5th → no auto-fill (all slots full); session is in sidebar but not in panes. Click ✕ on the session in slot 0; assert slot 0 becomes empty (picker shown).
- **`pane-focus.e2e.ts`** — spawn 2 sessions in Fixed 1×2; click pane B → assert pane B has `.focused` class, A doesn't. Click sidebar row A → focus moves to A.
- **`layout-persistence.e2e.ts`** — set Layout 2×2 with assignments → reload WebView (Ctrl+R) → assert layout mode + assignments restored from `layout.json`.
- **`resumable-pane.e2e.ts`** — spawn session → close app → reopen → assert pane appears in resumable state (`.resumable` class, no xterm canvas) → click pane body → assert `mountAndResumeSession` runs (xterm canvas appears, `.live` class).
- **`hooks-conditional-label.e2e.ts`** — open Settings → Uninstall → close Settings → assert top-bar `[hooks: missing]` label visible. Settings → Install → close → assert label hidden again.

### Manual smoke

`docs/superpowers/spike-results/<date>-plan-6-smoke.md` mirrors Plan 5's structure. Key steps:

1. Fresh install (no settings.json) → app uses claude defaults; New Session modal pre-fills with `claude` + empty model.
2. Settings dialog → change model to `opus` → save → spawn → confirm `--model opus` is in the spawn args (visible in the persisted `sessions/<id>.json`).
3. Settings dialog → install/uninstall hooks; status row updates immediately; top-bar label appears/disappears accordingly.
4. Spawn 4 claude sessions; Auto layout shows 2×2; close app; reopen — all 4 panes appear as Resumable.
5. Click one Resumable pane → it activates, claude reprints the conversation. Other 3 stay Resumable.
6. Switch to Fixed 2×2 → manually assign 4 sessions to slots → close app → reopen → assignments restored.
7. Hover sidebar row → corresponding pane highlights. Click sidebar row → that pane gets focus border.
8. Type in focused pane → input goes there; switch focus to another pane → next keystroke goes to the new focus.

## 10. Concrete deliverables

### New files

- `claude-multiplex/src-tauri/src/settings.rs`
- `claude-multiplex/src-tauri/src/layout_state.rs`
- `claude-multiplex/src-tauri/tests/settings_pipeline.rs`
- `claude-multiplex/src-tauri/tests/layout_pipeline.rs`
- `claude-multiplex/src/modals/new_session.ts`
- `claude-multiplex/src/modals/settings.ts`
- `claude-multiplex/src/modals/slot_picker.ts`
- `claude-multiplex/src/modals/modals.css`
- `claude-multiplex/src/layout.ts`
- `claude-multiplex/e2e/specs/new-session-modal.e2e.ts`
- `claude-multiplex/e2e/specs/settings-modal.e2e.ts`
- `claude-multiplex/e2e/specs/layout-auto.e2e.ts`
- `claude-multiplex/e2e/specs/layout-fixed.e2e.ts`
- `claude-multiplex/e2e/specs/pane-focus.e2e.ts`
- `claude-multiplex/e2e/specs/layout-persistence.e2e.ts`
- `claude-multiplex/e2e/specs/resumable-pane.e2e.ts`
- `claude-multiplex/e2e/specs/hooks-conditional-label.e2e.ts`
- `docs/superpowers/spike-results/<date>-plan-6-smoke.md` (created post-implementation)

### Modified files

- `claude-multiplex/src-tauri/Cargo.toml` — add `tauri-plugin-dialog = "2"`.
- `claude-multiplex/package.json` — add `@tauri-apps/plugin-dialog: "^2"`.
- `claude-multiplex/src-tauri/src/lib.rs` — register `tauri_plugin_dialog::init()`; add new commands (`get_settings`, `save_settings`, `get_layout_state`, `save_layout_state`).
- `claude-multiplex/src-tauri/src/commands.rs` — new commands; `spawn_pty` resolves `cmd` from settings when empty.
- `claude-multiplex/src-tauri/src/paths.rs` — no changes (settings.rs and layout_state.rs use `local_app_dir()` directly via their internal `path()` helpers, mirroring the `persistence` pattern).
- `claude-multiplex/index.html` — replace top-bar markup (remove cmd / args / cwd inputs and Spawn / Kill buttons; add `+ New Session` button, layout dropdown, Settings gear).
- `claude-multiplex/src/main.ts` — top-bar wiring; remove dev-mode handlers; hydrate layout state; conditional hooks label.
- `claude-multiplex/src/sidebar.ts` — hover handlers; click routes through `layout.handleSidebarClick`.
- `claude-multiplex/src/sessions.ts` — call `layout.onSessionAdded` / `onSessionRemoved`; `addSession` no longer creates paneEl eagerly (always null in resumable branch; live branch lets `mountLiveSession` create it).
- `claude-multiplex/src/styles.css` — grid classes, pane state classes, top-bar conditional `.hidden`, modal classes if not in shared modals.css.

## 11. Success criteria

- `cd claude-multiplex && cargo test --workspace -- --test-threads=1` passes (existing 38 + new settings_pipeline + new layout_pipeline ≈ 43 tests).
- `cd claude-multiplex && npx tsc --noEmit` clean.
- `cd claude-multiplex/e2e && npm run e2e` — all specs pass (Plan 5's 11 + Plan 6's 8 = 19 specs).
- Manual smoke from `docs/superpowers/spike-results/<date>-plan-6-smoke.md` passes — explicitly the "spawn 4 sessions, close app, reopen, click Resumable pane to activate" flow and the layout-mode-switch persistence.
- Top-bar in normal use shows: `+ New Session` (left), `Layout: <mode>` dropdown, `⚙` gear (right). No `[hooks: ...]` label visible when status is healthy.
- `default_cmd` setting takes effect: setting it to `cmd.exe` and creating a New Session via the modal spawns `cmd.exe` not `claude`.
- Layout state survives Ctrl+R reload AND graceful close+reopen.
