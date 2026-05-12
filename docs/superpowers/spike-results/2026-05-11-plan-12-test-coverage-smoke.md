# Plan 12 Test Coverage Smoke Verification — 2026-05-11

**Spec:** `docs/superpowers/specs/2026-05-08-plan-12-test-coverage-design.md`
**Plan:** `docs/superpowers/plans/2026-05-08-plan-12-test-coverage.md`
**Branch / HEAD:** `feat/plan-12-test-coverage` / `db598b0`

## Summary

PASS — full e2e suite green for the first time since Plan 11 landed. All 8 plan tasks complete; 4 new e2e specs + 1 extended spec + 1 Rust module refactor + 4 new Rust unit tests landed. The full-suite re-run surfaced a substantial regression (52/64 first-attempt failures) caused by the Plan 11 first-launch wizard auto-opening for every spec that didn't seed `wizard_completed: true`. Fixed by changing the default behaviour of `writeTestSettings` + `resetTestState` and adding helpers.

## Tasks

| Task | Outcome | Commit |
|---|---|---|
| T1 — `_last_spawn_args_for_test` recorder | DONE | `640ccd3` |
| T2 — e2e `effort-spawn-arg` | DONE | `3cc9694` (+ env recovery fix `fa5bacd`) |
| T3 — e2e `spawn-error-toast` | DONE | `9011bb6` |
| T4 — extend `notifications-respects-mode-setting` with in-app toast assertion | DONE | `c900e25` (+ wizard-seeding fix `7cb3c98`) |
| T5 — `build_child_env` refactor + 4 unit tests | DONE | `ae49c7c` |
| T6 — tutorial tooltip viewport bounds assertion | DONE | `67a6e42` |
| T7 — full suite + regression triage | DONE | `8cb3bb1`, `474c776`, `343085a`, `db598b0` |
| T8 — spike-results + merge | DONE (this doc) | (this commit) |

## Final pre-flight

- `cargo test --workspace --no-fail-fast` — **105 lib tests** + integration tests, all green.
- `tsc --noEmit` and `tsc --noEmit -p e2e` — clean.
- **Full e2e suite: 64 passed, 6 retries, 0 failed, 64 total in 00:53:57.** All retries were on the documented about:blank cold-start flake (Plan 7 residual debt); no hard failures.

## What landed

### Test surface

- `_last_spawn_args_for_test` Tauri command + `record_spawn` helper in `commands.rs`. Gated on `cfg(feature = "test-utils")`. Cleared by `reset_session_state_for_test`. (Mirrors Plan 11 T6's `_last_terminal_spawn_for_test` pattern.)
- New e2e specs:
  - `effort-spawn-arg.e2e.ts` — 2 cases: `default_effort: "high"` → `--effort high` in args; empty → no flag.
  - `spawn-error-toast.e2e.ts` — bogus `default_cmd` → red `.repos-toast.toast-error` with `/Spawn failed/i` text.
- Extended e2e specs:
  - `notifications-respects-mode-setting.e2e.ts` — also asserts in-app `.repos-toast` fires alongside the OS-notification log entry, and the toast is NOT `.toast-error`.
  - `tutorial-flow.e2e.ts` — every step asserts the tooltip rect stays within viewport bounds.
- Rust unit tests:
  - `pty::build_child_env` extracted from `pty::spawn` (single-line refactor at the call-site, no behavioural change). 4 new tests covering parent-preserved, overrides-appended, key-collision resolution, and real-PATH inheritance from `std::env::vars()`.

### Test infrastructure (T7 yak shave)

The full-suite re-run surfaced an immediate 52/64 failure rate. Root causes + fixes:

- **Plan 11's first-launch wizard auto-opens in every spec** that doesn't seed `wizard_completed: true`. Fixed by changing `writeTestSettings` defaults to set both flags to `true`, and adding `suppressWizardAndTutorial: false` opt-out for the 7 wizard specs. Also wired the seeded baseline into `resetTestState` for specs that don't call `writeTestSettings` at all (5 specs).
- **Static buttons (e.g. `#sessions-new-session`) exist in the DOM before main.ts wires their click listeners.** `waitForAppReady` was checking only `waitForExist`, so specs would click on dead buttons. Added a `document.body.dataset.cmxReady = "1"` marker at the END of main.ts's `DOMContentLoaded` handler, and changed `waitForAppReady` to gate on the marker. The same gate also covers post-`browser.refresh()` re-loads correctly.
- **WebView2 + tauri-driver sometimes hangs on about:blank** at cold-start. `waitForAppReady` now has a 30s fast-path (covers healthy cold-starts) and falls back to a `tryRecoverFromAboutBlank` step that force-navigates to `http://tauri.localhost/`.
- **Settings → Advanced section** (Plan 11 T29) hides default cmd / args / cwd / terminal_* / hooks / Scan roots / Tools controls behind a collapsed `<details>`. Existing pre-Plan-11 specs that interacted with those controls failed with "element not interactable". Added `expandSettingsAdvanced()` helper; called from `settings-modal`, `hooks-conditional-label`, `refresh-all-shows-feedback`, and `wizard-from-settings` specs.
- **Post-wizard tutorial opens after wizard finish** unless `tutorial_completed` is also pre-set. Wizard specs that walk to completion + reload were stuck because the tutorial would re-open. Fixed by keeping `tutorial_completed: true` even when `suppressWizardAndTutorial: false` (only `tutorial-flow.e2e.ts` needs the tutorial, and it patches the flag explicitly).
- **tutorial-flow can't use `waitForAppReady`** because the tutorial blocks main.ts from setting the cmx-ready marker. Added `waitForTutorialOpen` helper that gates on `.tutorial-tooltip` instead.
- **`repos-spawn-from-selection.e2e.ts` EBUSY on rmdir** in finally — the spawned cmd.exe ping holds the tmp dir as cwd. Wrapped in try/catch; the next spec's beforeSession kills the app and OS reaps the dir.

### Notes

- `pty::build_child_env` refactor was the only product-code change. Functionally identical (same Vec, same insertion order, same CommandBuilder semantics) — refactored for test isolation. No version bump warranted.
- One pre-existing spec assertion bug surfaced and got fixed in passing: `hooks-conditional-label.e2e.ts` was calling `install-hooks` in the middle step where it should have been calling `uninstall-hooks` (the test's narrative required Uninstall before re-Install). Caught by the cleanup pass.

## Regressions found + fixed

| Spec | Issue | Fix |
|---|---|---|
| 52 specs | first-launch wizard intercepts clicks | `resetTestState` seeds wizard_completed=true; `writeTestSettings` defaults to suppress |
| close-session, hook-state-change, etc. | cmx-ready marker timing | added marker to main.ts; `waitForAppReady` gates on it |
| about:blank stuck (intermittent) | cold-start WebView2 hangs | `tryRecoverFromAboutBlank` force-navigates after 30s |
| settings-modal, hooks-conditional-label, refresh-all-shows-feedback, wizard-from-settings | controls moved into Advanced `<details>` | `expandSettingsAdvanced` helper |
| tutorial-flow | waitForAppReady blocks on cmx-ready that tutorial prevents | new `waitForTutorialOpen` helper |
| wizard-* (completion-persists, from-settings, ...) | tutorial reopens after wizard finish | `tutorial_completed: true` stays even when un-suppressing wizard |
| repos-spawn-from-selection | EBUSY rmdir in finally | try/catch on cleanup |

## Residual debt going into Plan 13

Inherits from Plan 11 spike-results. Plus:

- **About:blank cold-start flake** — still requires a retry on ~6 specs per full-suite run. The recovery helper kicks in when truly stuck but doesn't prevent the slow path. Real fix would require diving into tauri-driver / WebView2 startup race.
- **Coverage for cross-cutting Windows runtime calls** (AUMID register, taskbar flash, Start Menu .lnk) — Plan 12 explicitly out-of-scope; still uncovered.
- **Visual regression suite** (icon, pane flash, tutorial spotlight) — out-of-scope; uncovered.
- **macOS / Linux variants** — uncovered.
- **Test isolation around tmp dirs** — `repos-spawn-from-selection` accepts EBUSY in finally. A cleaner approach would be to spawn with a kill-on-exit watcher so the cwd handle releases before cleanup; not blocking.
