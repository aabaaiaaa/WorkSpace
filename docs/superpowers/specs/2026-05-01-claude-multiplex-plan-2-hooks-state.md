# Claude Multiplex Plan 2 — Hooks & State Machine

**Date:** 2026-05-01
**Status:** Design approved, ready for implementation planning
**Parent design:** `docs/superpowers/specs/2026-04-30-claude-multiplex-design.md`
**Plan 1 (predecessor):** `docs/superpowers/plans/2026-04-30-claude-multiplex-foundation-spike.md`
**Spike findings consumed:** `docs/superpowers/spike-results/2026-04-30-day-1-spike.md`

## 1. Goal

End-to-end hook flow proven in the existing single-pane app: `claude.exe` → hook helper → local HTTP server → Rust state machine → Tauri event → frontend indicator in the control bar. Plan 2 exercises the riskiest unknowns left in v1 (sidecar helper binary, port/token rotation, `settings.json` patcher correctness, state machine transitions) without yet building any new UI surface beyond a single status dot.

## 2. Scope

### In

- Cargo workspace converting `claude-multiplex/` into a multi-crate project.
- `hook-helper/` — minimal Rust binary that POSTs hook events to the local server.
- `hook_server` — HTTP server inside the Tauri app on `127.0.0.1:<random>` with bearer-token auth.
- `state_store` — in-memory session registry plus a pure `transition(state, event) -> state` function covering all 7 states from the parent design's Section 4.
- `settings_patcher` — install / uninstall / verify our 5 hook entries in a `settings.json`, round-trip-tested against a fixture corpus.
- `paths::runtime_json_path` writer — port and token rotated on every app launch.
- Tauri commands `install_hooks`, `uninstall_hooks`, `verify_hooks` exposed but **invoked from devtools console only**; no consent UI yet.
- `spawn_pty` modified to set `CLAUDE_MULTIPLEX_SESSION_ID=<our_uuid>` automatically (frontend stops passing the spike's hardcoded `"spike-session"`).
- A 12px colored status dot plus a `[hooks: Healthy | Missing | Drifted]` text label in the existing control bar.
- `fake-claude/` — test-only Rust binary that drives the helper from a stdin script, used by an integration test that proves the full pipeline.

### Out (deferred to Plans 3–4)

Sidebar, multi-pane grid, repo discovery, consent UI / onboarding wizard, persistence (SQLite), resume picker, OS toast notifications, tray icon, per-session memory display, multi-session simultaneous spawn. The `install_hooks` / `uninstall_hooks` / `verify_hooks` commands exist but stay devtools-only; Plan 3 wraps them in the consent dialog.

## 3. Workspace layout

Plan 2 introduces a Cargo workspace at `claude-multiplex/Cargo.toml`. The existing `src-tauri/` becomes a workspace member; two new sibling crates join.

```
claude-multiplex/
├── Cargo.toml                       # NEW workspace manifest
├── package.json                     # unchanged
├── src-tauri/                       # member: existing Tauri app
│   ├── Cargo.toml
│   └── src/
│       ├── lib.rs                   # registers state_store + hook_server on launch
│       ├── commands.rs              # adds install_hooks / uninstall_hooks / verify_hooks
│       ├── pty.rs                   # untouched
│       ├── paths.rs                 # adds runtime_json_path()
│       ├── hook_server.rs           # NEW
│       ├── state_store.rs           # NEW (subsumes Plan 1's AppState)
│       └── settings_patcher.rs      # NEW
│   └── fixtures/settings/           # NEW fixture corpus for patcher tests
│   └── tests/hook_pipeline.rs       # NEW integration test
├── hook-helper/                     # NEW workspace member
│   ├── Cargo.toml                   # ureq, serde_json, anyhow only
│   └── src/main.rs
└── fake-claude/                     # NEW workspace member (test-only)
    ├── Cargo.toml
    └── src/main.rs
```

Tauri's `src-tauri/tauri.conf.json` adds `bundle.externalBin` referencing `hook-helper` so it ships alongside the app installer.

## 4. Module responsibilities

- **`state_store`** owns `HashMap<our_session_id, SessionRecord>` where each `SessionRecord` carries `(state: State, last_event_at: Instant, claude_session_id: Option<String>, pty: PtySession)`. The `pty` field absorbs Plan 1's `AppState.sessions: HashMap<String, PtySession>` so there is one map keyed by `our_session_id`, not two. Pure function `transition(current: State, event: HookEvent) -> State` is the heart of the module and is unit-tested table-driven; it operates on `State` only and never touches the `PtySession`. The `commands.rs` thin wrappers (`pty_write`, `pty_resize`, `pty_kill`) now read `record.pty` from the store instead of a separate sessions map.
- **`hook_server`** spins up at app launch. Binds `127.0.0.1` on a random port; generates a 256-bit token; writes both to `runtime.json`. Accepts `POST /hook` with `Authorization: Bearer <token>` and a JSON body `{ session_id, event, claude_session_id, transcript_path, ts }` per the parent spec Section 5. Validates token (constant-time compare), looks up the record, calls `state_store::transition`, updates the record, emits Tauri event `session:state:<our_uuid>` with the new state and any captured `claude_session_id`. Unknown sessions are dropped with a `tracing::warn!` and a 200 OK (so the helper never sees errors that affect Claude's behavior).
- **`settings_patcher`** is a pure module operating on JSON files via `serde_json::Value`. Public functions: `install(settings_path: &Path, helper_path: &Path) -> Result<Diff>`, `uninstall(settings_path: &Path) -> Result<Diff>`, `verify(settings_path: &Path) -> Result<HookHealth>` where `HookHealth = Healthy | Missing | Drifted { details: Vec<String> }`. Match logic identifies our entries by exact-match on the command string `claude-multiplex-hook <Event>`. Symlink target is resolved via `std::fs::canonicalize`; refuse to write if the target escapes `%USERPROFILE%`.
- **`paths::runtime_json_path`** returns `%LOCALAPPDATA%\ClaudeMultiplex\runtime.json`. The hook server writes `{ "port": <u16>, "token": "<base64>" }` here on every app launch. The directory is `local_app_dir()` (added in Plan 1; preserved through cleanup).
- **`commands`** — adds three Tauri commands matching the patcher's signatures, plus a `hooks_health` command the frontend calls on app load. `spawn_pty` is modified to add `CLAUDE_MULTIPLEX_SESSION_ID=<our_uuid>` to the env it builds (the frontend's existing `env: [string, string][]` parameter still works as an override / supplement).

## 5. Data flow (one full cycle)

1. App start → `hook_server::start()` binds a random port, generates a token, writes `runtime.json`.
2. User clicks Spawn → frontend calls `spawn_pty(cwd, args)` (no longer needs to pass the session id env var). Backend generates `our_uuid`, sets `CLAUDE_MULTIPLEX_SESSION_ID=<our_uuid>` on the child env, registers `SessionRecord(state=spawning, last_event_at=now)` in `state_store`.
3. `claude.exe` starts; per the user's `settings.json`, it invokes `claude-multiplex-hook SessionStart` with the hook payload on stdin.
4. The helper reads `runtime.json`, reads stdin, POSTs `{ session_id: $env:CLAUDE_MULTIPLEX_SESSION_ID, event: "SessionStart", claude_session_id, transcript_path, ts }` to `http://127.0.0.1:NNN/hook` with the bearer token. Helper exits 0 silently if the server doesn't respond — Claude's behavior is unaffected.
5. `hook_server` validates the token, looks up the record, runs `transition(spawning, SessionStart) -> idle`, captures `claude_session_id` onto the record, emits `session:state:<our_uuid>` with the new state.
6. Frontend listener updates the dot color and (if first hook of the session) records `claude_session_id` into a tooltip-accessible variable.
7. Each subsequent hook (`UserPromptSubmit`, `Stop`, `Notification`, `SessionEnd`) loops the same path; the dot updates each time.

## 6. State machine

Seven states from parent Section 4 are wired in full. Transition table (verbatim from the parent spec, repeated here so this doc is self-contained):

| From | Event | To |
|------|-------|----|
| (init) | `spawn` issued | `spawning` |
| `spawning` | `SessionStart` | `idle` |
| `idle` / `waiting` / `attention` | `UserPromptSubmit` | `processing` |
| `processing` | `Notification` | `attention` |
| `attention` | `PostToolUse` or `UserPromptSubmit` | `processing` |
| `processing` | `Stop` | `waiting` |
| any | `SessionEnd` | `closed` |
| any | child process exits non-zero | `error` |

Implementation notes:
- `transition` is a pure function. Unknown `(state, event)` pairs return the current state unchanged with a `tracing::warn!`. A dedicated test asserts this is the behavior for every undefined pair.
- `PostToolUse` is in the table for future use; Plan 2 doesn't install that hook into `settings.json` (only the five from Section 5 of the parent spec).
- The `error` transition is driven by the PTY's child-exit signal (Plan 1 already emits `pty:exit:<id>` on EOF). On a non-zero exit code, the state store transitions to `error`; on zero, the prior `closed` (from `SessionEnd`) wins.

## 7. `settings_patcher` fixture corpus

Each fixture is a JSON file under `claude-multiplex/src-tauri/fixtures/settings/`. The patcher's tests round-trip every one:

| Fixture | Starting contents | Assertion |
|---------|-------------------|-----------|
| `empty.json` | `{}` | install adds our 5 entries; verify = Healthy; uninstall returns to `{}` |
| `unrelated_hooks.json` | Other tools' hook entries with different command strings | install adds ours alongside; verify = Healthy; uninstall removes only ours |
| `ours_present.json` | Our 5 entries already installed (no drift) | install = no-op; verify = Healthy |
| `ours_drifted.json` | Our 5 entries with a stale command path | verify = Drifted; reinstall fixes; verify = Healthy |
| `malformed.json` | Trailing-comma JSON | install / verify return `Err`; nothing is written |

Symlink-escape case is tested without a fixture file: a temp symlink to a path outside `%USERPROFILE%` is created in `setup`, the patcher refuses to write, the test cleans up.

The patcher writes via "load JSON, mutate, write to a temp file in the same dir, atomic rename" so a crash mid-write never leaves the user's settings half-edited.

## 8. Fake `claude.exe` (test-only)

`fake-claude/src/main.rs` is a stdin-driven harness for the integration test. Reads commands from stdin, one per line:

```
emit-hook SessionStart
emit-hook UserPromptSubmit
emit-hook Stop
emit-hook Notification
emit-hook SessionEnd
exit 0
```

For each `emit-hook <Event>`, it shells out to the `claude-multiplex-hook` binary with a synthesized hook payload on stdin (a fixed `claude_session_id` UUID, a fixed `transcript_path`, the current ts). On `exit N` it exits with code `N`.

The helper crate's `Cargo.toml` declares the binary explicitly so its on-disk name is stable and matches what `settings.json` will reference:

```toml
[[bin]]
name = "claude-multiplex-hook"
path = "src/main.rs"
```

This makes `CARGO_BIN_EXE_claude-multiplex-hook` available to integration tests in other workspace members per Cargo's standard env-var contract, and produces `claude-multiplex-hook.exe` on Windows regardless of the crate's package name.

`fake-claude` is a separate workspace member rather than a `[[bin]]` inside `src-tauri` so its dependency tree stays minimal (just `serde_json` and `chrono`); it never gets bundled into a shipped Tauri build.

## 9. Frontend status indicator

A 12px round dot is added to the existing control bar between the `args` input and the Spawn button. State → color:

| State | Color | Animation | Tooltip |
|-------|-------|-----------|---------|
| `spawning` | grey (`#888`) | none | "Starting…" |
| `idle` | dim green (`#3a3`) | none | "Idle" |
| `processing` | blue (`#36c`) | pulse | "Processing" |
| `waiting` | bright green (`#3f3`) | none | "Waiting for prompt" |
| `attention` | amber (`#fa3`) | pulse | "Needs input" |
| `closed` | grey (`#888`) | solid | "Closed" |
| `error` | red (`#c33`) | solid | "Exited with error" |

A small text label `[hooks: Healthy]`, `[hooks: Missing]`, or `[hooks: Drifted]` sits next to the dot, derived from `hooks_health` invoked on app load. Hover tooltip on the dot shows `state · claude_session_id` once captured.

No notifications, no badges, no sidebar — Plan 3 / 4 territory.

## 10. Testing strategy

- **Unit (Rust):**
  - `state_store::transition` table-driven over every defined `(state, event)` pair plus a "fallback no-op for undefined pairs" test.
  - `settings_patcher` round-trips every fixture; symlink-escape rejection; malformed JSON `Err` return.
  - `paths::runtime_json_path` write + read.
- **Integration (Rust, `tests/hook_pipeline.rs`):**
  - Spawns the Tauri backend in test mode (no window), spawns `fake-claude` in a PTY with `CLAUDE_MULTIPLEX_SESSION_ID` set.
  - Drives the script `SessionStart → UserPromptSubmit → Notification → UserPromptSubmit → Stop → SessionEnd`.
  - Asserts the `state_store`'s record progresses `spawning → idle → processing → attention → processing → waiting → closed` — every transition in this script is defined in the table, so the test catches any missing arms.
  - Asserts the helper's POSTs include the bearer token and reach the server.
- **Manual smoke (real claude):**
  - One Task 8-style checklist at the end of Plan 2: invoke `install_hooks` from devtools, run real `claude.exe` for 5 turns, observe the indicator transitioning correctly, invoke `uninstall_hooks`, verify `settings.json` is back to its prior shape.

## 11. Done criteria

- `cargo test --workspace` is green: state-machine table tests, patcher fixture tests, `paths` tests (existing), `hook_pipeline.rs` integration test.
- `npx tsc --noEmit` is clean.
- `npm run tauri dev` opens the app; clicking Spawn on `claude.exe` produces a status dot that updates through `idle → processing → waiting → attention → closed` as you converse and finish a session.
- `verify_hooks` correctly reports Healthy / Missing / Drifted for the corpus the manual smoke documents.
- Helper binary is bundled as a Tauri sidecar; the user's `settings.json` after `install_hooks` references the bundled exe path (resolved at install time from Tauri's app handle).

## 12. Open questions / risks

- **Helper-binary path stability:** when the user upgrades the app, the bundled helper may move (e.g. version-numbered install dirs). Plan 2 records the helper path in `settings.json` at install time; Plan 3's verify-and-reinstall flow handles drift on upgrade. For now, "settings.json points at the install-time path" is acceptable.
- **Fake claude in CI without real PTY:** `portable-pty` works on Windows CI runners with ConPTY available (the same Plan 1 test already runs there). No new infra needed.
- **Token rotation racing with in-flight helper invocations:** acceptable. If a hook fires while the app is restarting and `runtime.json` is mid-rewrite, the helper's POST will fail with a connection error and the helper exits 0 silently. Loss of one status update is not user-visible (the next event re-syncs).
- **No multi-session in Plan 2:** state_store is keyed by session id and ready for it; Plan 3's sidebar wires multiple panes against the same store.
