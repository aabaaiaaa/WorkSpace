# Claude Multiplex — Design

**Date:** 2026-04-30
**Status:** Design approved, ready for implementation planning
**Platform target (v1):** Windows 10/11 x64

## 1. Purpose

A desktop app that lets a developer run, monitor, and interact with multiple Claude Code sessions side by side, each scoped to a git repository on the local machine. The app replaces a sprawl of separate terminal windows with a single managed surface that surfaces *which sessions are processing, idle, or waiting on the user* at a glance.

## 2. Scope

### In scope (v1)

- Spawn and own Claude Code processes in embedded PTYs.
- Display a configurable grid of multiple Claude session terminals at once, with multi-select-driven layout.
- A repo launcher that discovers git repositories under user-chosen "dev roots" plus a manual-add list.
- Per-session status (`spawning`, `idle`, `processing`, `attention`, `waiting`, `closed`, `error`) driven by Claude Code hooks.
- OS toast notifications when a session needs the user's attention.
- Keyboard wiring for clipboard interactions (Ctrl+V text paste, Ctrl+C selection copy) so xterm's keydown interception doesn't break standard shortcuts. Image paste itself is handled inside `claude.exe` via Alt+V — see Section 6.
- Per-session memory display (resident size of `claude.exe`); app-total memory in the top bar.
- Reattach across app restarts via `claude --resume <session-id>`.
- First-run onboarding wizard with explicit consent for installing hooks into the user's `%USERPROFILE%\.claude\settings.json`.
- Settings UI for installing / uninstalling / verifying hooks, managing dev roots, scrollback defaults, notifications, theme, tray behavior.
- Single-instance enforcement; minimize-to-tray on close (default).

### Out of scope (v1)

- macOS / Linux ports.
- ARM Windows builds.
- A general-purpose shell pane (only Claude sessions).
- Full git client features (commit, branch switching, diff viewing). The app is a launcher, not a git tool.
- Filesystem watcher for repo dirty/branch state (refresh is event-driven).
- Persisting terminal scrollback bytes across restarts (Claude's own transcript on resume covers conversation continuity).
- Multi-user, remote-dev-box, SSH, or team-sharing features.
- Telemetry.
- Auto-update infrastructure (manual installer for v1).

## 3. Architecture

A single Tauri app with a Rust backend and a web-tech frontend running in the embedded WebView2. Claude Code instances are child processes spawned into PTYs that the backend owns.

### Components

```
┌──────────────────────────────────────────────────────────────┐
│  Tauri App (single process)                                  │
│                                                              │
│  Frontend (webview)         Backend (Rust)                   │
│  ─ Sidebar                  ─ PTY Manager  (portable-pty)    │
│  ─ Terminal panes (xterm.js)─ Hook HTTP Server (127.0.0.1)   │
│  ─ Settings / onboarding    ─ Repo Scanner (git2)            │
│                             ─ State Store (in-mem + SQLite)  │
│                             ─ Settings Patcher              │
│                             ─ Tray manager                   │
│                             ─ proc_mem (Windows mem stats)   │
│                                                              │
│        Tauri IPC: invoke commands & emitted events           │
└────────────────────────┬─────────────────────────────────────┘
                         │ spawns · owns PTY · receives hooks
                         ▼
              ┌─────────────────────────┐
              │  Claude Code child procs │
              │  (one PTY per session)   │
              └─────────────────────────┘
```

### Why this shape

- **Single process.** Backend owns PTYs, the hook server, and state. No separate daemon to install, supervise, or update.
- **Hook server is local-only.** Bound to `127.0.0.1` with an app-wide shared-secret token in the URL; per-session correlation comes from a `CLAUDE_MULTIPLEX_SESSION_ID` env var the app sets on each spawn. The hook helper running outside the app can read the token from `%LOCALAPPDATA%\ClaudeMultiplex\runtime.json` on every invocation, so the app can rotate the port and token at startup without rewriting the user's `settings.json`.
- **State Store is the single source of truth.** Sidebar, notifications, terminal mounts, and tray badges all derive from it. A subset is persisted (repo list, dev roots, settings, session metadata) so the app remembers your work across restarts.
- **Frontend is dumb-ish.** It renders state and pipes terminal bytes; backend does the work.

### Backend module map (Rust)

- `pty` — spawn / write / kill / observe exit (uses `portable-pty` over Windows ConPTY).
- `hook_server` — HTTP, token auth, dispatch hook events to the State Store.
- `hook_helper` — separate ~200 KB binary shipped with the app; what `settings.json` actually invokes.
- `repo_scanner` — `git2`-backed scan with depth + exclude logic.
- `state_store` — central in-memory state, persisted slices, event emitter for the frontend.
- `settings_patcher` — install / uninstall / verify hooks in user `settings.json`.
- `db` — SQLite wrapper.
- `tauri_cmds` — exposed commands (`spawn_session`, `close_session`, `list_repos`, `set_layout`, `pty_write`, `pty_resize`, `pty_kill`, etc.). No `cache_pasted_image` — image paste is owned by `claude.exe` (see Section 6).
- `tray` — Windows tray icon, context menu, badge management.
- `proc_mem` — `GetProcessMemoryInfo` aggregation per session and total.

## 4. Status state machine

Six runtime states drive the UI:

| State | Meaning | Sidebar color |
|-------|---------|---------------|
| `spawning` | Process starting; no `SessionStart` yet | neutral |
| `idle` | Started, no prompt yet | green |
| `processing` | Working on a turn | blue |
| `waiting` | Turn ended; ready for next prompt | green-bright |
| `attention` | Needs the user (permission, etc.) | amber + badge |
| `closed` | Session ended normally | grey |
| `error` | Process exited unexpectedly | red |

### Transitions

| From | Event | To |
|------|-------|----|
| (init) | `spawn` issued | `spawning` |
| `spawning` | `SessionStart` hook | `idle` |
| `idle`, `waiting`, `attention` | `UserPromptSubmit` hook | `processing` |
| `processing` | `Notification` hook | `attention` |
| `attention` | `PostToolUse` or `UserPromptSubmit` hook | `processing` |
| `processing` | `Stop` hook | `waiting` |
| any | `SessionEnd` hook | `closed` |
| any | child process exits non-zero | `error` |

### Notification rule

OS toast notifications fire **only on transitions to `attention`** (default on) and **`error`** (default on). `waiting` is a soft signal — sidebar updates only — to keep notifications scarce and meaningful. User can toggle each in Settings.

## 5. Hook integration

### Hook contract

During first-run onboarding, with explicit consent, the app patches `%USERPROFILE%\.claude\settings.json` to add five hooks. Each invokes a small `claude-multiplex-hook.exe` shipped with the app:

```jsonc
{
  "hooks": {
    "Stop":             [{ "matcher": "", "hooks": [{ "type": "command", "command": "claude-multiplex-hook Stop" }] }],
    "UserPromptSubmit": [{ "matcher": "", "hooks": [{ "type": "command", "command": "claude-multiplex-hook UserPromptSubmit" }] }],
    "Notification":     [{ "matcher": "", "hooks": [{ "type": "command", "command": "claude-multiplex-hook Notification" }] }],
    "SessionStart":     [{ "matcher": "", "hooks": [{ "type": "command", "command": "claude-multiplex-hook SessionStart" }] }],
    "SessionEnd":       [{ "matcher": "", "hooks": [{ "type": "command", "command": "claude-multiplex-hook SessionEnd" }] }]
  }
}
```

### Why a helper binary instead of inline curl

- The app's hook-server port and shared token rotate on every app launch; the helper resolves them at runtime from `%LOCALAPPDATA%\ClaudeMultiplex\runtime.json` so `settings.json` doesn't need rewriting on every launch.
- If the app isn't running, the helper exits silently with code 0 — zero impact on Claude's stdout, exit code, or behavior.
- The helper passes Claude's hook stdin payload through unchanged. Future hook-blocking semantics remain available if ever needed (not used in v1).

### Per-session correlation

The app sets `CLAUDE_MULTIPLEX_SESSION_ID=<our-uuid>` in the spawned PTY's environment. The helper reads that env var. If present, it POSTs to the local server with that ID. If absent — i.e., Claude was launched outside our app — the helper no-ops and the user's external Claude work is untouched.

### Wire format (helper → local server)

```
POST http://127.0.0.1:NNN/hook
Authorization: Bearer <token-from-runtime.json>
Body: {
  "session_id": "<our-uuid>",
  "event": "Stop|UserPromptSubmit|Notification|SessionStart|SessionEnd",
  "claude_session_id": "<from-stdin-payload>",
  "transcript_path": "<from-stdin-payload>",
  "ts": <unix-ms>
}
```

### Hook lifecycle UX

The Settings page surfaces hook state as **Healthy / Missing / Drifted** with explicit Install, Re-install, and Uninstall buttons. Verification reads `%USERPROFILE%\.claude\settings.json` and confirms our five hook entries are present with the expected commands. We touch only our entries — any other hooks the user or other tools have added are left alone (matched out by exact command string).

If the user skips hook installation in onboarding, the app still runs but sessions show stream activity only — status stays `unknown`. A persistent banner along the top of the main window says "Hook integration not installed — session status unavailable. [Install now]".

### Edge cases

- `settings.json` doesn't exist → create it.
- `settings.json` has malformed JSON → never auto-write; surface a clear error in Settings with "Open file" + "Retry" buttons.
- Settings.json is a symlink → resolve the target and verify it is within `%USERPROFILE%` before writing; refuse and surface an error if the target escapes the user's home directory. Defensively guard against circular symlinks.
- We use **user-level** hooks only (`%USERPROFILE%\.claude\settings.json`). Project-level settings would scope hooks per-repo but adds complexity; the helper already filters by env var so user-level is sufficient and means one install covers every repo.

## 6. UI design

Layout was selected during brainstorming as **left sidebar + main pane**.

### Window structure

- **Top bar (~36px)**: app name | `+ New session…` (folder picker for repos outside dev roots) | layout selector (Auto, 1×1, 1×2, 2×2, 2×3, 3×3) | total-memory display | gear (settings).
- **Sidebar (~240px, resizable, two stacked sections):**
  - **Sessions**: one row per active session, ordered by last-activity (most recent first). Each row: status badge, repo name, branch, time-since-last-activity, secondary status text ("processing" / "needs permission" / etc.), last-prompt preview line (toggleable), per-session memory inline.
  - **Repos**: one row per discovered/added repo. Each row: repo name (bold), full path (smaller, monospace; truncated from middle if needed), branch, dirty/clean dot, `+` to spawn a session.
- **Main pane**: configurable grid of session terminals.

### Multi-pane grid behavior

The main pane is not a single focused terminal but a grid driven by sidebar selection.

**Common to both modes:**
- Active pane (receives keystrokes) has a colored outline; click any pane to focus.
- Right-click on a pane → "Remove from view" hides that session's terminal from the grid (in Auto, the grid resizes; in Fixed, the slot becomes empty). The session itself keeps running.

**Auto layout** (default):
- Click a session row → replaces the visible set with that one (1×1).
- Ctrl+click another row → toggles that session in/out of the visible set; grid auto-resizes (1, 2, 4-with-empties, 6-with-empties, 9-with-empties).

**Fixed layout** (1×1, 1×2, 2×2, 2×3, 3×3):
- Grid stays at the user-chosen slot count.
- Empty slots display a list of sessions not currently visible — click a row in the empty pane to fill that specific slot.
- Sidebar click on a not-visible session fills the first empty pane; sidebar click on a visible session focuses its pane. Ctrl+click at capacity is a no-op (brief flash).

### Repo row format

Repo names are often generic ("service", "UI"); the path provides essential context. Each repo row displays:

```
webapp                                     ● +
  main
  C:\src\repos\webapp

api-server                                 ● +
  main
  C:\src\repos\backend\api-server

UI                                         ○ +
  main
  C:\…\platform-team\UI
```

(Filled circle = dirty, empty = clean. Long paths truncate from middle.)

### Spawning

Spawn is one click — `+` on a repo row creates a session immediately, default args: just `claude` in that cwd. Per-session arg overrides live in Settings → defaults.

Multiple sessions in the same repo are allowed and rendered as separate rows (`webapp`, `webapp #2`). Worktrees appear as separate repos because they have separate paths — no special worktree handling.

### Clipboard handling (paste / copy)

**Day-1 spike finding (2026-04-30, see `docs/superpowers/spike-results/2026-04-30-day-1-spike.md`):** image paste is owned end-to-end by `claude.exe` itself via Alt+V and direct Win32 clipboard reads, with files cached under `%USERPROFILE%\.claude\image-cache\<uuid>\`. The Tauri host stays out of the clipboard path for images entirely.

The spike's earlier design — a frontend `paste` listener that called `cache_pasted_image(session_id, bytes, mime)` and injected `@<path>` into the PTY — is dropped. Two reasons:
- xterm.js intercepts Ctrl+V at the keydown layer in WebView2 before any DOM `paste` event reaches a listener on `#term`, so the handler never fired in testing (`%LOCALAPPDATA%\ClaudeMultiplex\paste-cache\` stayed empty after the spike).
- Even if the listener fired, replicating Claude's existing Alt+V flow would add a redundant temp file and a confirmation pill that gets immediately repainted by Claude's TUI.

What the app *does* own is keyboard wiring, because the same xterm interception breaks Ctrl+V (text paste) and Ctrl+C (copy) by default. Each session pane installs `term.attachCustomKeyEventHandler`:

- **Ctrl+V (text paste)**: read clipboard via Tauri's `clipboard-manager` plugin (or `navigator.clipboard.readText()`) and write the text to the PTY via `pty_write`.
- **Ctrl+V (image paste)**: no-op — let Alt+V (Claude's own handler) do the work.
- **Ctrl+C**: if `term.hasSelection()`, copy the selection to the clipboard and suppress the keystroke; otherwise pass through to xterm so `\x03` (SIGINT) reaches Claude.
- **Right-click → Paste / Copy**: browser-native context menu, bypasses xterm; left alone.

The `cache_pasted_image` Tauri command, the `paste.ts` helper, and `paths::paste_cache_for` are removed in Plan 2 cleanup; the paste-cache directory is no longer created.

(Drag-and-drop is a v1.5 idea; if added later it routes through Claude's clipboard path or a dedicated drop target, not through `cache_pasted_image`.)

## 7. Session lifecycle

### Spawn flow

1. User clicks `+` on a repo row → frontend calls `spawn_session(cwd)` Tauri command.
2. Backend allocates `our_session_id` (UUID v4).
3. PTY Manager spawns `claude` in the given `cwd` with env `CLAUDE_MULTIPLEX_SESSION_ID=<our-uuid>`. The hook helper reads this env var to know which session a hook belongs to.
4. Backend creates an internal session record: id, cwd, repo metadata, `status=spawning`, child PID, PTY handle.
5. PTY child is attached to a **Windows Job Object** so an app crash kills the orphan Claude children rather than leaving zombies.
6. Backend emits `session:spawned` → frontend mounts an xterm.js instance and subscribes to PTY byte-stream events.
7. First `SessionStart` hook arrives via the helper → `claude_session_id` is captured into the session record (used later for resume).
8. State transitions `spawning → idle`.

### Live operation

- **PTY bytes** stream backend → frontend as `session:pty:<id>` events. Frontend writes them into the corresponding xterm.js instance.
- **Keystrokes** flow frontend → backend as `pty_write(id, bytes)`.
- **Status hooks** update the State Store, which emits `session:state:<id>` events that re-render the sidebar row and any visible pane header.
- **Activity timestamp** is the last-bytes-out timestamp; sidebar re-renders every 10s to keep "30s ago" current.
- **Per-session memory** queried once/sec via `GetProcessMemoryInfo`; displayed inline in the sidebar row.
- **Repo dirty/branch state** refreshes on app focus, on session close, and on a manual refresh button. No filesystem watcher in v1.

### Close flow

- Trigger: right-click → Close / Ctrl+Shift+W on focused pane / Claude itself exits.
- If state is `processing` or `attention`, frontend confirms ("This session is busy. Close anyway?").
- Backend sends Ctrl+C to the PTY (graceful Claude shutdown), then SIGTERM after 2s, then SIGKILL after another 2s.
- State transitions to `closed`. Row fades out and is removed from the sidebar after ~3s.
- Scrollback is dropped (xterm.js buffer in memory only).
- The session's `scheduled_for_resume` flag is cleared in DB (clean exit, no resume).

### App close & quit

- Default: **minimize to tray.** Sessions keep running, hook server keeps listening. Tray icon shows a count badge for sessions in `attention`.
- **Quit** (tray menu, Ctrl+Shift+Q, or "Close all and quit" from confirm dialog): enumerates running sessions, prompts once for the whole batch, then runs the close flow on each before exiting.
- **Crash recovery**: Job Object kills children on app crash. No orphans. Resume on next launch is purely from Claude's own transcript on disk.

## 8. Reattach across app restarts

Closing the app no longer destroys conversation context.

### Mechanism

The `SessionStart` hook payload contains Claude's own `claude_session_id`. We persist it onto the session record on every hook fire. On the next app launch, sessions with `scheduled_for_resume=true` and a non-null `claude_session_id` appear in a resume picker dialog before the main UI renders.

### Resume picker

```
3 sessions from your last run. Resume any?
[✓] api-server (main)        — 12m ago — "refactor auth..."
[✓] webapp (feature/auth)    — 2h ago  — "add login form..."
[ ] docs (main)              — 6h ago  — "write changelog"
    [Resume selected] [Skip — discard all] [Decide later — keep on disk]
```

Default: all preselected. "Decide later" leaves entries in DB so the picker reappears next launch.

### Re-spawn details

For each chosen session: `claude --resume <claude_session_id>` in the original `cwd`, with `CLAUDE_MULTIPLEX_SESSION_ID` set to the **same `our_session_id` as before**. The session keeps its identity in the app — same sidebar row, same sticky color — even though it is a fresh PID/PTY underneath. Claude itself loads the transcript and the conversation continues.

The terminal pane shows a small banner: `↻ Resumed session abc12345 — Claude has full conversation context from your prior run.`

**Spike finding (2026-04-30):** `claude --resume` prints the full prior transcript verbatim before re-prompting, and follow-up turns retain context — works as designed. One render quirk: the resumed transcript draws flush against whatever was last in the pane (typically the previous `[process exited]` line). Before re-spawning, the frontend writes a `\r\n` to xterm to insert a blank-line separator. The banner above is then written after Claude's resumed transcript settles.

### What's preserved vs. lost

- **Preserved:** the conversation itself (Claude prints prior turns into the terminal as part of `--resume`) and full conversation context for Claude's next turn.
- **Lost:** raw tool stdout that streamed inline (Claude's transcript stores its messages and tool calls but not every byte of tool output) and original ANSI styling/timing.

### Settings

"On app start, restore last sessions": **Ask me each time** (default) / Auto-resume / Never (discard).

### Edge cases

- Claude transcript deleted between runs → resume fails for that session; toast says "Resume failed — start fresh? [↻] [Discard]".
- App crashed mid-hook so DB is one event behind → still have the previously-persisted `claude_session_id`; resume works, only the preview text may be slightly stale.
- Session was spawned but never prompted (no hook ever fired) → no `claude_session_id`; not resumable; quietly discarded.

## 9. Repo discovery

### Mechanism

Combination of:
- **Auto-scan dev roots**: user-configured folders that the app walks looking for `.git` directories or worktree pointer files. Default depth limit: **10**. Configurable per-root.
- **Manual repos**: explicit folder picker for repos outside the dev roots.

There is **no default dev root** — the user must explicitly add at least one (or skip during onboarding and use manual-add only).

### Scan output

After a scan, if any path was truncated by hitting the depth limit while still having unentered subdirectories, the UI surfaces a soft banner:

> "Found 12 repos. Scan stopped at depth 10 in 3 paths — if you have repos deeper than this, raise the limit in Settings."

The banner appears both inline at the top of the main window (after onboarding scan) and in Settings → Repos when re-scan was truncated, with a one-click "Increase to 15" suggestion.

### Excludes

`**/node_modules/**` is implicit; users can add additional globs.

### Errors

Permission-denied paths and junction loops are skipped with a logged warning. Surfaced in the post-scan banner: "3 paths skipped due to access errors."

## 10. First-run onboarding

A short wizard shown on first launch; reachable later via Settings → Run wizard again.

1. **Welcome.** "Claude Multiplex helps you manage multiple Claude Code sessions side by side." [Continue]
2. **Detect Claude Code.** Searches PATH and standard install locations. If found, green check + path. If not, red banner with install link and a [Specify path manually] button.
3. **Hook installation (consent).** Plain-language explanation:
   > To show which sessions are processing, idle, or need your attention, this app installs five hooks in your Claude Code settings file (`%USERPROFILE%\.claude\settings.json`). The hooks call a small helper bundled with the app, which reports status to **localhost only** — nothing leaves your machine. You can uninstall them any time from Settings.
   A diff preview of exactly what will be added (collapsed by default, click "Show changes" to expand). Buttons: [Install hooks] [Skip — set up later].
4. **Pick dev roots.** No default. User adds zero or more folders, or skips.
5. **Done.** Drops into the main UI.

## 11. Settings

Modal overlay opened from the gear icon, sectioned tabs:

- **Claude Code integration**
  - Hook status: Healthy ✓ / Missing / Drifted (with diff explainer if drifted) — [Install] / [Re-install] / [Uninstall]
  - `claude.exe` path (auto-detected; override available)
  - Default args passed to spawned sessions (advanced; empty by default)
- **Repos**
  - Dev roots — list with add/remove, per-root depth limit
  - Manually-added repos — list with remove
  - Hide repos matching glob
- **Sessions**
  - Default scrollback per session (50k / 100k / 250k / 500k / Unlimited lines, default 100k)
  - Show last-prompt preview in row (default on)
  - Show per-session memory in row (always / on hover / off, default always)
  - On app start, restore last sessions (Ask each time / Auto-resume / Never, default Ask)
- **Notifications**
  - Toast on attention (default on)
  - Toast on error (default on)
  - Toast on waiting (default off)
- **Window**
  - Minimize-to-tray on close (default on)
  - Start with Windows (default off)
- **Theme** — System / Light / Dark
- **About** — version, build, hook-helper version, link to release notes

## 12. Memory accounting

Memory is surfaced explicitly so users can make informed decisions about which sessions to close.

- **Per-session** in the sidebar row, inline with time: `main · 30s ago · 412 MB`. Source: `GetProcessMemoryInfo` on the `claude.exe` child process; queried once/sec.
- **Top bar** shows app total: `Mem: 1.8 GB` (sum of Tauri app + all claude children + xterm buffers). Hover/click for breakdown popover (App 280 MB, Sessions 1.5 GB across 4, xterm buffers 65 MB).
- All xterm.js instances stay mounted while their session exists (hidden via CSS when not in the visible grid) so switching panes is instant and history is preserved. Memory cost is real but predictable, and visible to the user via the stats above.

## 13. Data model

### Persisted (SQLite at `%APPDATA%\ClaudeMultiplex\state.db`)

```
dev_roots(id, path, depth_limit, glob_excludes_json, last_scan_at)
manual_repos(id, path, name_override, added_at)
repo_cache(path PK, name, branch, dirty, last_scan_at)
app_settings(id PK = 1, json_blob)
hook_install_state(id PK = 1, installed_version, last_verified_at, target_settings_path)
sessions(
  our_session_id PK,
  claude_session_id,
  repo_path,
  args_json,
  last_known_status,
  last_active_at,
  last_prompt_preview,
  scheduled_for_resume BOOL
)
```

### In-memory only

- Active session records: PTY handle, child PID, status, env, last activity timestamp, current claude_session_id.
- Live repo state during a scan.
- Hook server connections.
- xterm.js terminal buffers (held by the frontend; never round-trip to disk).

## 14. Error handling

| Failure | Behavior |
|---------|----------|
| PTY spawn fails | Reject session creation; toast with reason; row never appears. |
| Claude exits non-zero | State `error`; row shows "exited (code N) — [↻ restart]" until dismissed. |
| Hook server can't bind port | Refuse to start; diagnostic dialog (auto-retry on different port, or open firewall settings). |
| Hook helper invoked while app not running | Helper exits 0 silently; zero impact on Claude. |
| Malformed `settings.json` | Never auto-write. Settings shows error with "Open file" + "Retry". |
| DB corruption | Start in safe mode (in-memory only); banner warns user; "Reset state" button in Settings. |
| Repo scan errors (perm, junction) | Skipped paths logged; surfaced in post-scan banner. |
| `proc_mem` query fails | Show `—` for that session's memory; never crash. |
| Two app instances launched | Tauri single-instance plugin focuses the existing window. |
| Resume fails for a session | Toast "Resume failed for X — start fresh? [↻] [Discard]". |

## 15. Testing strategy

### Unit (Rust)

- `settings_patcher` against a corpus of realistic `settings.json` shapes (empty, other tools' hooks present, our hooks present, our hooks drifted, malformed). Install and uninstall must round-trip cleanly without disturbing unrelated entries.
- `state_store` table-driven tests: every (current_state × hook_event) → expected_state transition.
- `repo_scanner` against synthetic dir trees with `.git` directories, worktree pointer files, depth limits, excludes, junction loops; including the "depth-truncation reporting" output.

### Integration

- Fake `claude.exe` test binary that emits canned stdout and reads stdin → exercises full PTY + hook + state-store + event-emit flow without needing real Claude.
- End-to-end: spawn fake session, fire each hook via the real helper exe, assert state transitions and frontend events.
- Resume: spawn fake session, persist a `claude_session_id`, restart app, verify resume picker and re-spawn invocation.

### Manual

- **Day-1 spike** with real `claude.exe`: verify slash-command menu, plan mode, `/loop`, arrow nav, image paste round-trip via `@<path>`, focus routing, and `claude --resume` output (to confirm the resume banner wording).
- **Pre-release smoke checklist**: 3 simultaneous sessions; sidebar status accuracy; Ctrl+click toggle and Auto layout sizing; fixed-layout empty-pane picker; attention toast; tray badge; minimize/restore; hook install / uninstall / drift detection; resume after quit.

## 16. Risks and prior art

- **Prior art reassurance:** xterm.js + ConPTY is the same combination used by VS Code's integrated terminal. Claude Code's full TUI (slash commands, plan mode, `/loop`, `/fast`, `/schedule`, etc.) works there in production daily. Day-1 spike confirmed: TUI fidelity, resize, long-session stability all PASS.
- **Image paste — handed off to Claude.** The day-1 spike (`docs/superpowers/spike-results/2026-04-30-day-1-spike.md`) found that `claude.exe` already handles image paste end-to-end via Alt+V and Win32 clipboard reads. Section 6 was rewritten accordingly; the Tauri host's only paste-related work is wiring Ctrl+V/Ctrl+C through `attachCustomKeyEventHandler` so xterm doesn't swallow them.
- **Day-1 spike scope (completed 2026-04-30):** Tauri shell + one xterm.js pane + spawn `claude` in ConPTY → manually verify slash menu, plan mode, arrow nav, Esc, Enter, image paste, and `claude --resume` behavior. Result: PARTIAL — image paste validated via Claude's native Alt+V; our paste/copy keyboard wiring deferred to Plan 2. Sufficient to unblock Plans 2–4. See spike-results doc for details.
- **WebView2 runtime dependency:** bundled by Tauri's MSI installer. Old Win10 builds may need an explicit install.
- **Hook helper relies on `runtime.json`:** if the file is locked, missing, or stale, the helper no-ops. Acceptable failure mode (sessions still work; just lose status updates).

## 17. Non-goals (explicit)

macOS / Linux ports; ARM Windows builds; full git client; shell panes; transcript export/replay; scrollback persistence across restarts; remote claude over SSH; team or sharing features; telemetry; auto-update infrastructure.
