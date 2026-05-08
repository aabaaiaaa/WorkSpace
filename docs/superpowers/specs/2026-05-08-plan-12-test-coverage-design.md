# Claude-Multiplex Plan 12 — Test Coverage Pass

**Date:** 2026-05-08
**Goal:** Cover the load-bearing behaviours that landed during Plan 11's smoke walk (T24–T44) but didn't get tests, plus run the full e2e suite end-to-end to catch any regression from the resume-PTY signature change.
**Out of scope:** new features. This plan is testing-exclusive.

## Why a dedicated plan

Plan 11 tasks T24–T44 were smoke-walk-derived fixes that landed quickly without TDD because the user was iterating on the packaged build. The Plan 11 spike-results catalogues the gaps; this plan addresses them.

## In scope

### High-value (likely-bug catchers)

1. **Full e2e suite end-to-end re-run.** Plan 11's late tasks changed the `resume_session` signature (added optional `cols`/`rows` Plan 11 T41) — only targeted specs were re-run after that change. A full run is needed to detect any pre-existing spec that calls `resume_session` directly with the old shape, plus regressions across the larger UI changes (T28 sidebar, T29 Settings reorg, T36 modal scroll).

2. **e2e: `default_effort` propagates to spawn args.** The spawn-args wiring (T44) maps `default_effort: "high"` → `--effort high` in the args sent to `spawn_pty`. Currently round-trip tested; not arg-flow tested. New approach:
   - Add a `_last_spawn_args_for_test` Tauri command (mirroring the `_last_terminal_spawn_for_test` pattern from Plan 11 T6) that records the args of the most recent `spawn_pty` invocation. Gated on `cfg(feature = "test-utils")`.
   - New spec `effort-spawn-arg.e2e.ts`: set `default_effort: "high"`, click `+ New Session` (sessions panel), assert the recorded args contain `["--effort", "high"]`.

3. **e2e: spawn-error toast.** T27 surfaces spawn failures as a red toast. Currently console-only-tested. New spec `spawn-error-toast.e2e.ts`:
   - Seed `default_cmd: "this-binary-does-not-exist.exe"`.
   - Click `+ New Session` (sessions panel `+ New Session` opens a New Session modal; click Create with the default).
   - Assert `.repos-toast.toast-error` appears with text matching `/Spawn failed/`.

4. **e2e: in-app notification toast fallback.** T36 added `showToast(...)` alongside the OS notification call. Existing `notifications-respects-mode-setting.e2e.ts` asserts the OS-notification log entry; extend it (or add a sibling) to also assert `.repos-toast` (without `.toast-error`) appears when a notification fires.

### Medium-value

5. **Rust unit test for `pty::spawn` env inheritance** (T30). Refactor `pty::spawn` to expose the `CommandBuilder` setup as a separately-testable function (or assert on the `command.envs` collection before spawning the actual PTY). Verify `PATH` and `USERPROFILE` are present in the child's env block when the parent has them.

6. **e2e: tutorial right-edge tooltip placement** (T26 + T41 follow-up). The right-edge auto-flip was a follow-up bug-fix; current `tutorial-flow.e2e.ts` walks all 5 steps but doesn't assert the tooltip stays inside the viewport for the layout-dropdown / settings-gear steps. Extend the spec with a viewport-bounds assertion on each step's tooltip rect.

### Low-value (skip — accept as residual debt)

- T34 (`SetCurrentProcessExplicitAppUserModelID`), T38 (`FlashWindowEx`), T39 (Start Menu .lnk via PowerShell-COM): Windows runtime calls, hard to assert from a test.
- T40 (icons): visual; needs eyeballs.
- T42 (pane outline flash): CSS animation; needs eyeballs.
- T29 Settings → Advanced expand UX: trivial CSS; not worth testing.

## Architecture

This plan adds:
- One new test-only Tauri command: `_last_spawn_args_for_test()` (Rust + TS test build only).
- Refactor of `pty::spawn` to expose its env-population as a testable helper.
- Three new e2e specs: `effort-spawn-arg.e2e.ts`, `spawn-error-toast.e2e.ts`, plus an extension to `notifications-respects-mode-setting.e2e.ts`.
- One new Rust unit test for env inheritance.
- One e2e extension for tutorial-tooltip viewport bounds.

No new product behaviour. No backend command changes outside the test-only recorder.

## Tech notes

- `_last_spawn_args_for_test` should record on EVERY `spawn_pty` call (test build only), so tests don't need a separate "start recording" step.
- The recorder should clear on `reset_session_state_for_test` (so test isolation holds).
- Snapshot the args as `Vec<String>` plus the `cmd`, `cwd`, and the resolved-cmd value (post-`resolve_cmd`), so the test can match against the full surface.
- For env-inheritance unit tests, mock by setting a known env var with `std::env::set_var` in the test, then asserting the CommandBuilder picks it up. (Restore at test end.)

## Tasks (target ~8)

1. Add `_last_spawn_args_for_test` Tauri command + recorder static, gated on test-utils. Register in `lib.rs`.
2. New e2e spec: `effort-spawn-arg.e2e.ts`. Cargo build + run. Should pass.
3. New e2e spec: `spawn-error-toast.e2e.ts`. Should pass.
4. Extend `notifications-respects-mode-setting.e2e.ts` to assert `.repos-toast` appears.
5. Refactor `pty::spawn` to expose env-population testably; new Rust unit test for env inheritance.
6. Extend `tutorial-flow.e2e.ts` with viewport-bounds assertions on each step.
7. Run full e2e suite end-to-end. Investigate any first-attempt failures that aren't the documented about:blank flake. Address regressions; add specs for any new bugs discovered.
8. Spike-results doc + tag v0.1.1 if any product code changed; otherwise no version bump.

## Out of scope (push to Plan 13)

- Coverage for cross-cutting Windows runtime calls (AUMID register, taskbar flash, Start Menu .lnk).
- Visual regression suite (icon, pane flash, tutorial spotlight).
- About:blank flake real fix.
