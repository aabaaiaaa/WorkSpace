# Claude Multiplex Plan 7 — Stabilization Pass (Test Infrastructure + Cleanup) Design

**Date:** 2026-05-05
**Branch (target):** `feat/plan-7-stabilization`
**Predecessor:** Plan 6 merge `6496d62` on master

## 1. Goal

Plan 7 is a stabilization plan, not a feature plan. After Plan 6's substantial UX and multi-pane work, several items were flagged by review and surfaced in the smoke walkthrough that don't justify their own independent plan but do collectively shore up code health and test reliability. This plan bundles them so the codebase is ready for Plan 8+ feature work.

Three goals:

1. Lift the e2e suite pass rate from 88% (15/17) toward 100% if achievable inside a 1-day investigation budget — and bring back the two e2e specs (`resumable-pane`, `scrollback-rehydrate`) that were deleted in Plan 6 because they couldn't be tested without binary-restart semantics.
2. Eliminate accumulated tech debt (helper duplication, unused parameters, layout-bypass branches, devtools shims) that would compound if left alone.
3. Close the test-coverage gap on `spawn_pty`'s empty-cmd resolution path (currently only exercised indirectly by integration tests).

## 2. Scope

### In scope

**Bucket B — Test infrastructure (4 items):**

- **B1**: WebView2 cold-start flake investigation, time-boxed at 1 day. Three sequential cheap fixes; stop on first that achieves 17/17 e2e pass twice in a row.
- **B2**: New `reset_session_state_for_test` Tauri command, gated behind a `test-utils` Cargo feature so it's not in release builds. Restore the deleted `resumable-pane` and `scrollback-rehydrate` e2e specs against this new command.
- **B3**: Lift `with_tmp_local_appdata` into a shared helper with a `Mutex` guard. Removes the `--test-threads=1` requirement from cargo test invocations and CI.
- **B4**: Extract `spawn_pty`'s empty-cmd resolution into a pure helper (`resolve_cmd`) and add 3 unit tests.

**Bucket C — Cleanup (6 items):**

- **C1**: Lift `escapeHtml` from `new_session.ts`/`settings.ts`/`slot_picker.ts` into `_helpers.ts`.
- **C2**: Delete `window.installHooks`/`uninstallHooks`/`refreshHooksHealth` shims from `main.ts`.
- **C3**: Route `mountAndResumeSession`'s null-paneEl branch through `layout.onSessionAdded` instead of appending directly to `panesContainer`.
- **C4**: `onSessionAdded` early-returns before `persistLayout()` when `state.mode === "auto"`.
- **C5**: Drop unused `_panesContainer` parameter from `addSession` and `hydrateFromBackend`.
- **C6**: Add a `LayoutMode` runtime validator in `hydrateLayoutState` (TS side, since `invoke` returns untyped JSON).

### Out of scope

The following Plan 7 candidates from the smoke doc are deferred to a future plan because they're independently large:

- Disk-based scrollback persistence (Plan 8 candidate — would need its own design pass on file format, eviction, scrollback size limits)
- Right-click context menu on rows (rename, delete-multiple)
- Settings UI polish (themes, keyboard shortcuts)
- Sidecar bundling for release builds (`claude` binary + cmd-helpers shipped with the app)
- Any deeper B1 escalation that requires switching off `tauri-driver` (e.g., direct MSEdgeDriver, Playwright). If the three cheap B1 fixes don't achieve 17/17, write up findings as a Plan 8 spike candidate; do not pursue framework changes inside Plan 7.

### Scope check

This is two related buckets totaling 10 small, mostly-independent items. Roughly Plan 4-sized. Decomposing further into multiple plans isn't worth the overhead — each item is small enough that bundling them into one stabilization sweep is the right shape.

## 3. Sequencing

Per Approach A (chosen during brainstorming):

```
Pass 1: C cleanup (~half-day)        [C1, C2, C3, C4, C5, C6]
Pass 2: B1 cold-start (~1 day max)   [Fix 1 → measure → Fix 2 → measure → Fix 3 → measure]
Pass 3: Test infrastructure          [B2 reset-state, B3 helper, B4 resolver]
```

Pass ordering rationale:
- C first: easy wins, low risk, gives a clean baseline before B1 measurement
- B1 next: biggest unknown, needs to fail fast within budget so the rest doesn't get squeezed
- B2-B4 last: B2 depends on a stable e2e suite (so newly-restored specs aren't trying to debug both new behavior and pre-existing flakes). B3/B4 are independent and could land any time but go at the end for simpler review boundary.

Within Pass 1, items are mostly independent except: **C5 depends on C3** (after C3 routes the fallback through layout, `panesContainer` is unused; without C3, dropping the parameter would break the fallback's direct append). Recommended order: C3 → C5, then C1, C2, C4, C6 in any order.

Within Pass 3, B2/B3/B4 are independent and can ship in any order.

## 4. Designs per task

### C1 — `escapeHtml` consolidation

**Files modified:**
- `claude-multiplex/src/modals/_helpers.ts` (new export)
- `claude-multiplex/src/modals/new_session.ts` (delete local, add import)
- `claude-multiplex/src/modals/settings.ts` (delete local, add import)
- `claude-multiplex/src/modals/slot_picker.ts` (delete local, add import)

Add to `_helpers.ts`:

```ts
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
```

Each modal imports `{ buildBackdrop, parseWhitespaceArgs, escapeHtml }` instead of redefining locally. Net deletion: ~18 lines (3 × 6-line copies replaced by 1 import line each).

**Verification:** `tsc --noEmit` clean; existing modal e2e specs continue to pass (no behavior change).

### C2 — Devtools hook shim removal

**File modified:** `claude-multiplex/src/main.ts`

Delete the block at lines 42-52 (the three `window.*` assignments). Settings modal already provides Install/Uninstall UI that fires `cmx:hooks-status-changed`, so the shims are redundant and slightly inconsistent (they don't dispatch the event, so they bypass any future listeners).

**Verification:** `tsc --noEmit` clean; `hooks-conditional-label.e2e.ts` continues to pass.

### C3 — `mountAndResumeSession` fallback through layout

**File modified:** `claude-multiplex/src/sessions.ts::mountAndResumeSession`

Current code (lines ~263-269 from Plan 6):

```ts
} else {
  paneEl = document.createElement("div");
  paneEl.className = "pane live";
  paneEl.dataset.sessionId = sessionId;
  panesContainer.appendChild(paneEl);   // <-- direct append, bypasses layout
  entry.paneEl = paneEl;
}
```

Replace with:

```ts
} else {
  paneEl = document.createElement("div");
  paneEl.className = "pane live";
  paneEl.dataset.sessionId = sessionId;
  entry.paneEl = paneEl;
  layout.onSessionAdded(sessionId);   // layout reconciles + appends
}
```

This means layout owns 100% of pane placement after the change.

**Verification:** Manual smoke step 8 still works (close + reopen → click resumable → live pane shows). Existing e2e specs continue to pass.

### C4 — Skip persist in Auto mode

**File modified:** `claude-multiplex/src/layout.ts::onSessionAdded`

Add a 1-line guard:

```ts
export function onSessionAdded(sessionId: string): void {
  if (state.mode !== "auto") {
    const idx = state.assignments.findIndex(s => s === null);
    if (idx >= 0) state.assignments[idx] = sessionId;
  }
  rerender();
  if (state.mode !== "auto") persistLayout();   // <-- only persist if state actually changed
}
```

(The same guard applies to `onSessionRemoved`'s `persistLayout` call too.)

Saves an unnecessary IPC + disk write per spawn/remove in Auto mode.

**Verification:** `layout-persistence.e2e.ts` continues to pass (Fixed mode still persists). Manual: spawn 4 sessions in Auto mode, observe `layout.json` mtime stays at hydrate time, not at spawn time.

### C5 — Drop unused `_panesContainer`

**Files modified:** `claude-multiplex/src/sessions.ts`, `claude-multiplex/src/main.ts`

After C3 lands (mountAndResumeSession fallback uses layout), no internal sessions.ts function needs `panesContainer`. Drop the parameter from:
- `addSession(payload, panesContainer)` → `addSession(payload)`
- `hydrateFromBackend(panesContainer)` → `hydrateFromBackend()`

Update call sites in `main.ts` (`addSession(e.payload, panes)` → `addSession(e.payload)`, `hydrateFromBackend(panes)` → `hydrateFromBackend()`).

`mountAndResumeSession` keeps its `panesContainer` parameter even though after C3 it doesn't use it directly — `layout.onSessionAdded` does — wait, actually after C3 it doesn't need it either. Drop from `mountAndResumeSession` too. The `cmx:resume-row-clicked` listener in main.ts updates from `mountAndResumeSession(detail.sessionId, panes)` to `mountAndResumeSession(detail.sessionId)`.

**Net: ~6 lines of parameter-passing deleted across 4 functions.**

**Verification:** `tsc --noEmit` clean.

### C6 — `LayoutMode` runtime validator

**File modified:** `claude-multiplex/src/layout.ts::hydrateLayoutState`

Add at the top of `layout.ts`:

```ts
const VALID_LAYOUT_MODES: LayoutMode[] = ["auto", "fixed_1x2", "fixed_2x2", "fixed_3x3"];

function isValidLayoutMode(value: unknown): value is LayoutMode {
  return typeof value === "string" && (VALID_LAYOUT_MODES as string[]).includes(value);
}
```

Inside `hydrateLayoutState`, after `state = loaded`:

```ts
if (!isValidLayoutMode(state.mode)) {
  console.warn("layout.json mode invalid; resetting to auto:", state.mode);
  state.mode = "auto";
}
```

Defends against future-version JSON downgrades (a Plan 8 might add `fixed_4x4`; a user who runs Plan 8 then downgrades to Plan 7 would otherwise have an invalid `mode` value).

**Verification:** new tiny TS unit test (in `layout.test.ts` or via an e2e spec asserting that pre-writing `layout.json` with a bogus mode resets to "auto" on hydrate).

### B1 — WebView2 cold-start investigation

**Time-box:** 1 day maximum total. Stop on first fix achieving 17/17 e2e pass on two consecutive runs.

**Fix 1 — Per-session WebView2 user-data-dir** (~1-2 hours)

Hypothesis: the shared `EBWebView/Default/` profile directory accumulates state between specs even after the LOCK file cleanup. Fresh profile = no state to inherit.

Approach in `wdio.conf.ts::beforeSession`:
1. First, try setting `WEBVIEW2_USER_DATA_FOLDER` env var to a unique tmp dir per session before tauri-driver spawns the binary. (WebView2 reads this env var at init.)
2. If WebView2 doesn't respect the env var when launched via Tauri, fallback: rmtree the entire `EBWebView/` dir each session (more aggressive than just LOCK).

Success criterion: 17/17 e2e pass × 2 consecutive runs.

**Fix 2 — Retry inside `waitForAppReady`** (~1 hour)

Hypothesis: `tauri-driver` issues the navigate command but WebView2 sometimes silently drops it. A second `browser.url("http://tauri.localhost")` re-triggers.

Approach in `helpers/spawn.ts::waitForAppReady`:
- Wrap the about:blank wait in 3 attempts × 30s each (instead of the current 1 × 90s).
- On each retry, explicitly call `await browser.url("http://tauri.localhost")` to nudge navigation.

Success criterion: same as Fix 1.

**Fix 3 — MSEdgeDriver version pinning** (~2-3 hours)

Hypothesis: drift between installed WebView2 runtime and MSEdgeDriver causes some sessions to hang.

Approach in `wdio.conf.ts::onPrepare`:
1. Detect installed WebView2 runtime version via `reg query "HKLM\SOFTWARE\Microsoft\EdgeUpdate\ClientState\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" /v pv`.
2. Download matching MSEdgeDriver from `https://msedgedriver.azureedge.net/<version>/edgedriver_win64.zip`, extract to a cache dir.
3. Set `TAURI_DRIVER_NATIVE` to point at the cached driver.
4. Document the versioning scheme in `claude-multiplex/e2e/README.md` (create the file if it doesn't exist).

Success criterion: same.

**On exhaustion (all 3 fixes fail to reach 17/17):**

- Write findings to `docs/superpowers/spike-results/2026-05-XX-plan-7-b1-investigation.md`: which fixes were tried, observed pass rates, hypotheses about deeper causes.
- Keep the working state at whatever pass rate B1 left us at (88% baseline or better).
- Plan 7's other tasks (B2-B4 + C) all still ship.
- A future Plan 8 can pick up framework-switch options (direct MSEdgeDriver, Playwright).

### B2 — `reset_session_state_for_test` Tauri command

**Files added/modified:**
- `claude-multiplex/src-tauri/Cargo.toml`: add `[features] test-utils = []`
- `claude-multiplex/src-tauri/src/commands.rs`: new command, gated `#[cfg(any(test, feature = "test-utils"))]`
- `claude-multiplex/src-tauri/src/lib.rs`: register command in `generate_handler!` (also gated)
- `claude-multiplex/e2e/wdio.conf.ts::onPrepare`: build with `--features test-utils`
- `claude-multiplex/e2e/specs/resumable-pane.e2e.ts`: restore (deleted during Plan 6 e2e migration at commit `d90d5e8`)
- `claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts`: restore (deleted at `d7325af`)

Command body:

```rust
#[cfg(any(test, feature = "test-utils"))]
#[tauri::command]
pub fn reset_session_state_for_test(state: tauri::State<Arc<Store>>) -> Result<(), String> {
    // Kill all live PTYs (Job Object terminates each process tree).
    state.kill_all_ptys();
    // Clear in-memory session map and state_store.
    state.clear_all();
    // Disk JSON files in %LOCALAPPDATA%/ClaudeMultiplex/sessions/ are NOT touched —
    // that's the whole point: hydrateFromBackend on next refresh sees them.
    Ok(())
}
```

(Exact `Store` API may need a small `kill_all_ptys` + `clear_all` addition; both are simple iteration over the existing map.)

Frontend usage in restored specs:

```ts
await spawnSession("C:\\Windows");
// ... wait for live xterm ...
await browser.execute(() => (window as any).__TAURI__.invoke("reset_session_state_for_test"));
await browser.refresh();
await waitForAppReady();
// Pane should now be Resumable
const pane = await $("#panes .pane.resumable");
await pane.waitForExist({ timeout: 5000 });
```

**Verification:** the 2 restored e2e specs pass.

### B3 — Persistence test helper refactor

**Files added/modified:**
- `claude-multiplex/src-tauri/src/test_utils.rs` (new, gated `#[cfg(test)]`)
- `claude-multiplex/src-tauri/tests/common/mod.rs` (new, for integration tests)
- 5 update sites: `dispatch.rs`, `persistence.rs`, `settings.rs`, `layout_state.rs` (all in `#[cfg(test)] mod tests`); `settings_pipeline.rs`, `layout_pipeline.rs`, `persistence_pipeline.rs` (integration tests)

Helper body (in both files, since `#[cfg(test)]` modules in `src/` can't be imported from `tests/`):

```rust
use std::sync::{Mutex, MutexGuard};
use tempfile::TempDir;

static LOCALAPPDATA_LOCK: Mutex<()> = Mutex::new(());

pub struct LocalAppDataGuard {
    _guard: MutexGuard<'static, ()>,
    _tmp: TempDir,
    prev: Option<String>,
}

impl Drop for LocalAppDataGuard {
    fn drop(&mut self) {
        match self.prev.take() {
            Some(v) => std::env::set_var("LOCALAPPDATA", v),
            None => std::env::remove_var("LOCALAPPDATA"),
        }
    }
}

pub fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
    let _guard = LOCALAPPDATA_LOCK.lock().unwrap();
    let dir = TempDir::new().expect("tempdir");
    let prev = std::env::var("LOCALAPPDATA").ok();
    std::env::set_var("LOCALAPPDATA", dir.path());
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
    match prev {
        Some(v) => std::env::set_var("LOCALAPPDATA", v),
        None => std::env::remove_var("LOCALAPPDATA"),
    }
    if let Err(e) = result { std::panic::resume_unwind(e); }
}
```

Key changes vs current pattern:
- `Mutex` serializes env mutations across parallel-running tests in the same binary.
- `catch_unwind` makes the helper panic-safe (env var is restored even if the test panics).

Update each call site:
```rust
// before:
fn with_tmp_local_appdata<F: FnOnce()>(f: F) { /* duplicated 30 lines */ }

// after:
use crate::test_utils::with_tmp_local_appdata;   // src tests
// or
use common::with_tmp_local_appdata;              // integration tests
```

Remove `--test-threads=1` from any documentation that mentions it.

**Verification:** all 50 cargo tests pass with default `cargo test --workspace` (no `--test-threads=1`).

### B4 — `resolve_cmd` extraction + unit tests

**Files modified:**
- `claude-multiplex/src-tauri/src/commands.rs` (extract helper) OR `claude-multiplex/src-tauri/src/cmd_resolve.rs` (new module if commands.rs is already large)

Helper:

```rust
/// Resolve cmd: empty → settings.default_cmd, fallback "claude" if settings unloadable.
pub fn resolve_cmd(passed: &str) -> String {
    if passed.is_empty() {
        crate::settings::load()
            .map(|s| s.default_cmd)
            .unwrap_or_else(|_| "claude".to_string())
    } else {
        passed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn empty_with_settings_returns_default_cmd() {
        with_tmp_local_appdata(|| {
            let s = crate::settings::Settings {
                default_cmd: "fake-claude.exe".to_string(),
                ..Default::default()
            };
            crate::settings::save(&s).unwrap();
            assert_eq!(resolve_cmd(""), "fake-claude.exe");
        });
    }

    #[test]
    fn empty_with_no_settings_falls_back_to_claude() {
        with_tmp_local_appdata(|| {
            // No settings file written; load returns Ok(default), default_cmd="claude"
            assert_eq!(resolve_cmd(""), "claude");
        });
    }

    #[test]
    fn non_empty_passes_through() {
        // Doesn't even need a settings sandbox — non-empty branch never reads settings.
        assert_eq!(resolve_cmd("powershell.exe"), "powershell.exe");
    }
}
```

Update `spawn_pty` to call `resolve_cmd(&cmd)` instead of inlining the logic.

**Verification:** 3 new tests pass; existing integration tests continue to pass (now actually exercising the helper end-to-end).

## 5. Testing strategy

| Bucket | Existing tests | New tests |
|---|---|---|
| C (cleanup) | 50 cargo + 17 e2e (88% pass) | 0 new (existing tests cover behavior) |
| B1 | (e2e suite is the test) | 0 new |
| B2 | + 2 restored e2e specs | `resumable-pane.e2e.ts`, `scrollback-rehydrate.e2e.ts` |
| B3 | refactored existing | 0 new (refactor; behavior unchanged) |
| B4 | extracted from existing | 3 new unit tests in `cmd_resolve` module |

**Net test counts after Plan 7:**
- Cargo: 50 → 53
- E2e: 17 → 19
- E2e pass rate target: 19/19 (100%) if B1 succeeds; else 17/19 (89%) with documented carry-forward to Plan 8

## 6. Risks

- **B1 timeline overrun:** the 1-day budget might still be too tight if all three fixes need to be tried. Mitigation: hard stop and document at the budget boundary. Plan 7's other tasks ship regardless.
- **WebView2 user-data-dir env var doesn't work:** some Tauri-spawned WebView2 instances ignore `WEBVIEW2_USER_DATA_FOLDER`. Fallback to rmtree on each session is documented but slightly heavier-handed.
- **B2 reset-state command leaks via release builds:** mitigated by Cargo feature flag (`test-utils`) — release builds without that feature won't compile the command into the binary at all.
- **B3 Mutex starvation:** if a test panics inside the helper while holding the lock, the lock is poisoned. Mitigation: `catch_unwind` re-raises after restoring env, and the `Mutex` lock is released by `MutexGuard::drop` even on poisoning. Worst case: subsequent tests see a `PoisonError` on `lock()` — handle by `.lock().unwrap_or_else(|p| p.into_inner())`.

## 7. Deliverables

| Pass | Tasks | Commits | Estimated time |
|---|---|---|---|
| Cleanup (C) | C1-C6 | 6 atomic | ~3-4 hr |
| Cold-start (B1) | Fix 1 → measure → Fix 2 → measure → Fix 3 → measure | 1-3 commits + spike doc | 1 day max |
| Test infra (B2) | reset-state command + 2 restored e2e specs | 1 commit | ~3-4 hr |
| Test infra (B3) | shared helper + 5 call-site updates | 1 commit | ~2 hr |
| Test infra (B4) | resolver + 3 unit tests | 1 commit | ~1 hr |

**Total: ~10-12 commits, 2-3 days.**

**Branch:** `feat/plan-7-stabilization` → no-ff merge into master per Plan 4-6 pattern.

## 8. Success criteria

- All 6 cleanup items shipped with passing existing tests.
- B1 either reaches 17/17 e2e pass × 2 consecutive runs, OR exhausts the budget with a documented spike-notes follow-up.
- B2's restored e2e specs pass.
- All 50+3 cargo tests pass without `--test-threads=1` after B3.
- B4's `resolve_cmd` has direct unit-test coverage.
- `tsc --noEmit` clean.
- `tauri build --debug --no-bundle` clean.
- Manual smoke (re-using Plan 6's checklist) — no regressions on the 4 manually-verified steps.
