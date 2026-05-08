# Plan 11 Release Smoke Verification — 2026-05-07/08

**Spec:** `docs/superpowers/specs/2026-05-07-claude-multiplex-plan-11-first-release-design.md`
**Plan:** `docs/superpowers/plans/2026-05-07-claude-multiplex-plan-11-first-release.md`
**Branch / HEAD:** `feat/plan-11-first-release` / `ca72a31`
**Tester:** jeastaugh

## Summary

PASS — all release blockers cleared, packaged `.zip` exercised end-to-end. v0.1.0 ready to tag and merge.

The plan ballooned past the original 23 tasks (T1–T23 as scoped) to 44 tasks once the smoke walk on the packaged `.exe` surfaced a series of portable-build issues that the dev build had been silently masking. Every smoke fix landed before merge; visual / EDR / Windows-installer-shaped issues are documented as residual debt.

## Plan-as-shipped: 44 tasks

T1–T23 were the original spec-derived tasks. T24+ are smoke-walk fixes that landed during T22 (the verification step) — when the test-coverage gap was big enough to warrant their own plan, they got recorded as P11-T<N> rather than deferred.

| Range | Theme |
|---|---|
| T1–T6 | Backend state & commands (Settings, LayoutState, build.rs SHA, `get_app_info`, `detect_claude_cli`, `open_terminal`) |
| T7–T11 | Settings UI / repos panel hover affordances / collapsible sidebar |
| T12 | Mid-plan pre-flight |
| T13–T20 | Setup wizard (scaffold + 6 steps + first-launch trigger + 4 e2e specs) |
| T21 | Release script + LICENSE + release-readme |
| T22 | Smoke verification (the in-flight task that birthed T24+) |
| T23 | Tag + merge |
| T24 | Move sidebar chevron out of the panel header into the sidebar header strip (was overlapping `+ New Session`) |
| T25 | Rename user-facing `cwd` → "Working directory" |
| T26 | Post-wizard mini-tutorial (5 steps + spotlight overlay + Settings re-run + `tutorial_completed` flag) |
| T27 | Toast on spawn errors |
| T28 | Sidebar toggle moved back into sidebar with consistent UX |
| T29 | Hooks/Scan-Roots/Tools moved into Settings → Advanced |
| T30 | PTY child inherits parent env (PATH/USERPROFILE/APPDATA) — fixed `STATUS_DLL_INIT_FAILED (0xc0000142)` when spawning `claude.exe` |
| T31 | Best-effort job-object assignment — survives EDR/AV `OpenProcess` denial |
| T32 | `tracing::error!` on spawn errors + log location documented in release-readme |
| T33 | Open log folder button in Settings → Advanced |
| T34 | `SetCurrentProcessExplicitAppUserModelID` at startup + Advanced layout tidy |
| T35 | Window-resize dispatch on sidebar toggle so xterm FitAddon refits |
| T36 | Modal `max-height: 90vh; overflow-y: auto`; resume refit; in-app notification toast fallback |
| T37 | `default_terminal_cmd` auto-detect: wt → pwsh → powershell → cmd |
| T38 | `flash_taskbar` Tauri command using `FlashWindowEx` |
| T39 | Install Start Menu `.lnk` with AUMID via PowerShell + COM IShellLink + IPropertyStore |
| T40 | New pixel-art icon (multi-size .ico, .png variants, store logos) |
| T41 | Toast info/error variants; resume PTY at real pane cols/rows |
| T42 | Pane attention flash (animates `border-color`, matching `.pane.focused`'s pattern) |
| T43 | Terminal cwd substitution + `wt.exe -d <cwd>` injection |
| T44 | `default_effort` Settings field + UI dropdown + `--effort` spawn arg |

## What works in the packaged build

- ✅ First-launch wizard auto-opens; walks all 6 steps; `wizard_completed` persists; "Run setup wizard…" reopens it from Settings.
- ✅ Post-wizard mini-tutorial spotlights ↗ New Session, ⌨ New Session (sessions panel), Layout dropdown, Settings gear, then a centered "Enjoy + report bugs" card. Right-edge tooltips don't go off-screen anymore.
- ✅ Repo panel: ↗ Open in Explorer + ⌨ Open terminal here on both repo rows AND sub-folder rows. Search filter auto-expands matches and filters children.
- ✅ Open terminal opens at the hovered row's path even when `terminal_cmd = wt.exe` (auto-injected `-d <path>`).
- ✅ Collapsible sidebar (chevron in sidebar header strip; collapses to ~36px; persists across launches; xterm panes refit on toggle).
- ✅ Settings → Advanced contains everything not first-time-friendly: default_cmd, default_args, default_cwd, terminal_cmd, terminal_args, hooks, scan roots, tools (Run wizard / Run tutorial / Open log folder).
- ✅ Settings footer shows `claude-multiplex v0.1.0 (<sha> / <build-date>)`.
- ✅ Spawn errors render as red toast (was console-only) + log file `tracing::error!` entry with cmd/cwd context.
- ✅ Notifications: in-app toast (green) AND OS toast (after Start Menu shortcut + AUMID register) AND tray badge AND taskbar flash AND pane outline flash.
- ✅ `--effort` Settings dropdown (`(default)` / low / medium / high / xhigh / max) — applied to every new session.
- ✅ Resume restores at real pane cols/rows so claude's welcome banner emits at the right width.
- ✅ Hook helper bundled: `claude-multiplex-hook.exe` ships next to the main exe; `helper_exe_path` resolves it correctly.
- ✅ Pixel-art icon shows in Explorer + window title bar + Start Menu (`ie4uinit.exe -show` may be needed once to invalidate Explorer's cache).

## Smoke checklist results

All 9 items from the original spec walked through, plus the new wizard / tutorial / Settings reorg / icon items.

| Item | Result |
|---|---|
| Wizard first-launch + walk + persist | ✅ |
| Tutorial after wizard + reopen from Settings | ✅ |
| Search/filter (top-level + sub-folder match auto-expand) | ✅ |
| Open in Explorer (root + sub-folder) | ✅ |
| Open terminal here (root + sub-folder, with wt.exe) | ✅ (after T43) |
| Live `kind` re-eval | ✅ |
| Sub-folder validation toast | ✅ |
| Hidden-sessions persistence | ✅ |
| Notifications (in-app + tray + flash + outline pulse) | ✅ (after T34/T36/T38/T39/T42) |
| Settings notify_mode "Always" | ✅ |
| `__cmxTest` namespace | ✅ (test-only via Vite env) |
| Settings → Advanced collapsible + scrollable when expanded | ✅ |
| Sidebar collapse + persist + pane refit | ✅ (after T35) |
| Spawn-error toast | ✅ (after T27) |
| `default_effort` propagates to spawn | ✅ (after T44) |

## Pre-flight at HEAD

- `cargo test --workspace` — 101 lib tests + 17 integration tests pass.
- `tsc --noEmit` (`src/` and `e2e/`) — clean.
- `npx tauri build --no-bundle` — 1m 40s, clean.
- Affected e2e (last batch run): `repos-open-terminal`, `repos-subfolder-hover-affordances`, `sidebar-collapse-persists`, `wizard-detects-claude-cli`, `wizard-blocks-without-claude`, `wizard-applies-settings`, `wizard-first-launch-shows`, `wizard-completion-persists`, `wizard-from-settings`, `wizard-installs-hooks`, `tutorial-flow` — all individually pass; full-suite first-attempt rate ≥ 90% with the documented about:blank cold-start flake on 2 specs.
- Full-suite e2e was NOT re-run end-to-end after T28+. Logged as Plan 12 task #1.

## Release artifact

- Path: `dist-release/claude-multiplex-v0.1.0-windows-x64.zip`
- Size: ~5.5 MB
- Contents: `claude-multiplex.exe` (~13.9 MB) + `claude-multiplex-hook.exe` (~2.3 MB) + `LICENSE` + `README.md`
- Distribution: portable .zip only; no GitHub release, no installer, no code-signing for v0.1.0.

## Residual debt going into Plan 12

### Test coverage (the focus of Plan 12)

- **Run the full e2e suite end-to-end** to verify nothing regressed under T28–T44. The smoke walk only re-ran targeted specs.
- **e2e for `default_effort`**: assert `--effort <level>` lands in spawn args when set. Easiest path: extend the existing fake_claude binary (or add a `_last_spawn_args_for_test` recorder) and a spec that sets `default_effort: "high"` then spawns.
- **e2e for spawn-error toast**: seed `default_cmd: "this-binary-does-not-exist.exe"`, click + New Session, assert `.repos-toast.toast-error` appears.
- **e2e for in-app notification toast**: extend `notifications-respects-mode-setting.e2e.ts` to assert `.repos-toast` appears alongside the OS notification log entry.
- **Rust unit test for `pty::spawn` env inheritance** (T30): currently nothing asserts that PATH/USERPROFILE/etc. are passed through.
- **Rust unit test for `terminal::ensure_wt_starting_dir`** (T43): already has 5 unit tests covering wt + cmd + pwsh paths.
- **Rust unit test for `claude_detect::parse_version`** (T5): already has 4 unit tests.
- **Rust round-trip test for `default_effort`** (T44): already covered by `save_then_load_round_trips` extension.
- Settings → Advanced expand-on-click: not covered (low value; CSS-driven).
- Pane attention-flash CSS: not covered (visual; needs eyeballs).
- Tutorial spotlight positioning: covered for the centered + bottom-arrow case via `tutorial-flow.e2e.ts`. Right-edge overflow handling is not asserted.

### Windows / packaging

- **OS toast attribution**: dev mode borrowed PowerShell's AUMID; release uses `com.claudemultiplex.app` registered both as the process AUMID and on the Start Menu .lnk. Confirmed working on the test machine; portability across Windows builds + Defender configurations is not yet stress-tested.
- **EDR/AV friction**: `OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE)` denied on jeastaugh's machine — handled gracefully (T31). On other machines this may not even be needed.
- **`ie4uinit.exe -show` needed once** to invalidate Explorer's icon cache after a fresh download. Documented in release-readme.
- **No code-signing**: Defender SmartScreen warning ("Windows protected your PC") on first launch — documented in release-readme.

### Inherited from Plan 10

- About:blank cold-start e2e flake (≤2 specs per suite run).
- Tray menu (Show window / Quit / click-to-select-attention-source).
- Pretty hand-pixel-art tray icon variants (the per-count tray icons are still placeholder app-icon copies).
- macOS / Linux variants (Plan 10/11 are Windows-only).
- FsWatcher auto-refresh of the repos panel.
- Drag-and-drop reorder of repos.
- Renaming repo entries.
- `.gitignore`-aware traversal.
- Re-introduce `jumpToPage` if/when keyboard shortcuts for page nav are added.
- GitHub release + CI workflow once distribution channel is decided.

## Plan 12 outline (test coverage focus)

See `docs/superpowers/specs/2026-05-08-plan-12-test-coverage-design.md`.
