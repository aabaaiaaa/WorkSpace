# Claude-Multiplex Plan 12 — Test Coverage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cover the load-bearing behaviours that landed during Plan 11's smoke walk (T24–T44) but didn't get tests, plus run the full e2e suite end-to-end to catch any regression from the resume-PTY signature change.

**Architecture:** Adds one test-only Tauri command (`_last_spawn_args_for_test`), refactors `pty::build_command_env` out of `pty::spawn` for testability, adds three new e2e specs, extends two existing specs, runs the full suite to identify regressions.

**Tech Stack:** Same as Plan 11 — Rust + Tauri 2 + WebDriverIO + tauri-driver.

**Branch:** `feat/plan-12-test-coverage` (already created from `master` after the v0.1.0 tag).

---

## Task 1: `_last_spawn_args_for_test` recorder + Tauri command

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add recorder + getter at the top of `commands.rs`.**

Near the top of the file (after the `use` block), add:

```rust
#[cfg(feature = "test-utils")]
use std::sync::Mutex;

#[cfg(feature = "test-utils")]
#[derive(Debug, Clone, Serialize)]
pub struct LastSpawn {
    pub cmd: String,
    pub args: Vec<String>,
    pub cwd: String,
}

#[cfg(feature = "test-utils")]
static LAST_SPAWN: Mutex<Option<LastSpawn>> = Mutex::new(None);

#[cfg(feature = "test-utils")]
fn record_spawn(cmd: &str, args: &[String], cwd: &str) {
    *LAST_SPAWN.lock().unwrap() = Some(LastSpawn {
        cmd: cmd.to_string(),
        args: args.to_vec(),
        cwd: cwd.to_string(),
    });
}

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_spawn_args_for_test() -> Option<LastSpawn> {
    LAST_SPAWN.lock().unwrap().clone()
}
```

`Serialize` is already imported from `serde` at the top of `commands.rs` — confirm before re-importing.

- [ ] **Step 2: Call the recorder inside `spawn_pty`.**

In `spawn_pty`, immediately after `let resolved_cmd = resolve_cmd(&cmd);` (line ~47) and BEFORE the `pty::spawn` call, add:

```rust
    #[cfg(feature = "test-utils")]
    record_spawn(&resolved_cmd, &args, &cwd);
```

This captures every `spawn_pty` invocation in test builds. The recorder overwrites on each call (we only care about "most recent").

- [ ] **Step 3: Clear the recorder in `reset_session_state_for_test`.**

Find `reset_session_state_for_test` in `commands.rs`. Inside its body, add a line that clears the recorder so test isolation holds:

```rust
    #[cfg(feature = "test-utils")]
    {
        *LAST_SPAWN.lock().unwrap() = None;
    }
```

- [ ] **Step 4: Register the command in `lib.rs`.**

In `claude-multiplex/src-tauri/src/lib.rs`, locate the `cfg(feature = "test-utils")` `generate_handler!` block. Add:

```rust
                    commands::_last_spawn_args_for_test,
```

DO NOT add it to the `cfg(not(feature = "test-utils"))` block — production must not ship the recorder.

- [ ] **Step 5: Sanity build.**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo build --features test-utils 2>&1 | tail -5
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo build 2>&1 | tail -5
```

Both must be clean.

- [ ] **Step 6: Commit.**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-12): T1 — _last_spawn_args_for_test recorder for spawn_pty"
```

---

## Task 2: e2e — `default_effort` propagates to spawn args

**Files:**
- Create: `claude-multiplex/e2e/specs/effort-spawn-arg.e2e.ts`

- [ ] **Step 1: Write the spec.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, settingsPath } from "../helpers/spawn";

void browser;

interface LastSpawn { cmd: string; args: string[]; cwd: string; }

describe("Plan 12 — default_effort propagates to spawn args", () => {
  it("setting default_effort='high' results in --effort high in the spawn args", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });
    // Inject default_effort into the seeded settings.
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.default_effort = "high";
    seeded.wizard_completed = true;
    seeded.tutorial_completed = true;
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForAppReady();
    await wait(500);

    // Click + New Session on the sessions panel — fastest path that calls
    // spawn_pty via the panel-side flow (which is the path that wires
    // default_effort through the args).
    // Using the sessions panel button triggers openNewSessionModal which
    // would then need its own Create click; instead drive via the repos
    // panel's New Session button after seeding a repo, OR programmatically
    // invoke spawn_pty via the test-only API used elsewhere.
    //
    // Simpler: invoke spawn_pty directly to mirror main.ts's onSpawn callback.
    // We need to re-execute the same arg-construction logic, so go through
    // a synthetic add_folder + click flow.
    //
    // The path used by the user (Image #X) is the repo-panel + New Session
    // button. Reproduce that:

    const tmp = `C:\\Windows`;  // any existing folder; pick one Windows always has
    await browser.execute(async (p: string) => {
      // @ts-expect-error
      await window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
    }, tmp);
    await browser.execute(() => {
      // @ts-expect-error
      return window.__cmxTest?.refreshRepos();
    });
    await wait(300);

    // Click the repo row to select, then click + New Session.
    const repoRowHeader = await $("#repos-tree .repo-row .repo-row-header");
    await repoRowHeader.click();
    await wait(100);
    await $("#repos-new-session").click();
    await wait(500);

    const last = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_last_spawn_args_for_test");
    }) as LastSpawn | null;

    expect(last).to.not.be.null;
    expect(last!.args).to.include("--effort");
    const effortIdx = last!.args.indexOf("--effort");
    expect(last!.args[effortIdx + 1]).to.equal("high");
    expect(last!.cwd).to.equal(tmp);
  });

  it("empty default_effort produces no --effort arg", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.default_effort = "";
    seeded.wizard_completed = true;
    seeded.tutorial_completed = true;
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForAppReady();
    await wait(500);

    const tmp = `C:\\Windows`;
    await browser.execute(async (p: string) => {
      // @ts-expect-error
      await window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
    }, tmp);
    await browser.execute(() => {
      // @ts-expect-error
      return window.__cmxTest?.refreshRepos();
    });
    await wait(300);

    const repoRowHeader = await $("#repos-tree .repo-row .repo-row-header");
    await repoRowHeader.click();
    await wait(100);
    await $("#repos-new-session").click();
    await wait(500);

    const last = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_last_spawn_args_for_test");
    }) as LastSpawn | null;

    expect(last).to.not.be.null;
    expect(last!.args).to.not.include("--effort");
  });
});
```

- [ ] **Step 2: Run the spec.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/effort-spawn-arg.e2e.ts 2>&1 | tail -25
```

Expected: 2 passing.

- [ ] **Step 3: Commit.**

```bash
git add claude-multiplex/e2e/specs/effort-spawn-arg.e2e.ts
git commit -m "test(plan-12): T2 — default_effort propagates to spawn args (with/without)"
```

---

## Task 3: e2e — spawn-error toast

**Files:**
- Create: `claude-multiplex/e2e/specs/spawn-error-toast.e2e.ts`

- [ ] **Step 1: Write the spec.**

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, settingsPath } from "../helpers/spawn";

void browser;

describe("Plan 12 — spawn-error toast appears when default_cmd is not found", () => {
  it("clicking + New Session with a bogus default_cmd shows a red toast", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "this-binary-does-not-exist-cmx.exe",
      defaultArgs: [],
    });
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.wizard_completed = true;
    seeded.tutorial_completed = true;
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForAppReady();
    await wait(500);

    // Seed a repo then click + New Session — the panel-side path is the one
    // that surfaces the spawn-error toast (T27).
    const tmp = "C:\\Windows";
    await browser.execute(async (p: string) => {
      // @ts-expect-error
      await window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
    }, tmp);
    await browser.execute(() => {
      // @ts-expect-error
      return window.__cmxTest?.refreshRepos();
    });
    await wait(300);

    const repoRowHeader = await $("#repos-tree .repo-row .repo-row-header");
    await repoRowHeader.click();
    await wait(100);
    await $("#repos-new-session").click();
    await wait(1500);

    const toast = await $(".repos-toast.toast-error");
    expect(await toast.isExisting()).to.equal(true);
    const txt = await toast.getText();
    expect(txt).to.match(/Spawn failed/i);
  });
});
```

- [ ] **Step 2: Run.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/spawn-error-toast.e2e.ts 2>&1 | tail -20
```

Expected: 1 passing.

- [ ] **Step 3: Commit.**

```bash
git add claude-multiplex/e2e/specs/spawn-error-toast.e2e.ts
git commit -m "test(plan-12): T3 — spawn-error red toast surfaces when default_cmd not found"
```

---

## Task 4: e2e extension — in-app notification toast fallback

**Files:**
- Modify: `claude-multiplex/e2e/specs/notifications-respects-mode-setting.e2e.ts`

- [ ] **Step 1: Add an in-app toast assertion alongside the existing OS-notification log assertion.**

After the existing assertions at the end of the `it(...)`:

```ts
    expect(log.length).to.be.greaterThan(0);
    expect(log[0].title).to.equal("Claude needs your input");

    // Plan 11 T36 + T41: the in-app toast fallback fires alongside the OS
    // notification so users see the message even when Windows drops the toast.
    const toast = await $(".repos-toast");
    expect(await toast.isExisting()).to.equal(true);
    const toastText = await toast.getText();
    expect(toastText).to.match(/Claude needs your input/);
    // The info toast must not carry the .toast-error class (those are for
    // spawn-failed / missing-path).
    const cls = await toast.getAttribute("class");
    expect(cls).to.not.match(/toast-error/);
```

- [ ] **Step 2: Run.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/notifications-respects-mode-setting.e2e.ts 2>&1 | tail -20
```

Expected: still 1 passing.

- [ ] **Step 3: Commit.**

```bash
git add claude-multiplex/e2e/specs/notifications-respects-mode-setting.e2e.ts
git commit -m "test(plan-12): T4 — assert in-app toast fires alongside OS notification"
```

---

## Task 5: Refactor `pty::spawn` env population + unit test

**Files:**
- Modify: `claude-multiplex/src-tauri/src/pty.rs`

- [ ] **Step 1: Extract the env-population logic into a testable helper.**

Replace the `for (k, v) in std::env::vars() { command.env(k, v); }` block with a call to a new function. Add this helper above the existing `spawn` function:

```rust
/// Build the env block for the child process: parent's full env first,
/// then caller-supplied overrides. This is its own function so the
/// "PATH/USERPROFILE/etc. are inherited" invariant is unit-testable
/// without spawning a PTY. Returns a Vec of (key, value) pairs in
/// insertion order (caller overrides come last so they win on collisions
/// when fed to CommandBuilder, which de-dups by key).
pub fn build_child_env(
    parent: impl IntoIterator<Item = (String, String)>,
    overrides: &[(String, String)],
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = parent.into_iter().collect();
    out.extend(overrides.iter().cloned());
    out
}
```

- [ ] **Step 2: Use the helper in `spawn`.**

Replace the existing two loops:

```rust
    for (k, v) in std::env::vars() {
        command.env(k, v);
    }
    for (k, v) in env {
        command.env(k, v);
    }
```

with:

```rust
    for (k, v) in build_child_env(std::env::vars(), env) {
        command.env(k, v);
    }
```

- [ ] **Step 3: Add unit tests for `build_child_env`.**

Append a `#[cfg(test)] mod tests` block at the end of `pty.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::build_child_env;

    #[test]
    fn parent_env_is_preserved_when_no_overrides() {
        let parent = vec![
            ("PATH".to_string(), "C:\\Windows\\System32".to_string()),
            ("USERPROFILE".to_string(), "C:\\Users\\test".to_string()),
        ];
        let out = build_child_env(parent.clone(), &[]);
        assert_eq!(out, parent);
    }

    #[test]
    fn overrides_are_appended_after_parent() {
        let parent = vec![
            ("PATH".to_string(), "C:\\Windows\\System32".to_string()),
        ];
        let overrides = vec![
            ("CLAUDE_MULTIPLEX_SESSION_ID".to_string(), "abc-123".to_string()),
        ];
        let out = build_child_env(parent.clone(), &overrides);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0], parent[0]);
        assert_eq!(out[1], overrides[0]);
    }

    #[test]
    fn overrides_win_on_key_collision() {
        // CommandBuilder de-dupes by key, taking the last value, so the
        // override comes AFTER the parent's same-keyed entry in our Vec.
        let parent = vec![
            ("PATH".to_string(), "C:\\Windows\\System32".to_string()),
        ];
        let overrides = vec![
            ("PATH".to_string(), "C:\\Custom\\Bin".to_string()),
        ];
        let out = build_child_env(parent, &overrides);
        // Parent first, override second.
        assert_eq!(out[0].1, "C:\\Windows\\System32");
        assert_eq!(out[1].1, "C:\\Custom\\Bin");
    }

    #[test]
    fn inheriting_real_parent_env_includes_path() {
        // Asserts the live invariant: invoking with std::env::vars() as
        // parent gives a vec containing at least PATH (every Windows shell
        // has it set).
        let out = build_child_env(std::env::vars(), &[]);
        assert!(out.iter().any(|(k, _)| k.eq_ignore_ascii_case("PATH")),
            "expected PATH in inherited env");
    }
}
```

- [ ] **Step 4: Run the unit tests.**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --lib pty::tests 2>&1 | tail -15
```

Expected: 4 passing.

- [ ] **Step 5: Commit.**

```bash
git add claude-multiplex/src-tauri/src/pty.rs
git commit -m "test(plan-12): T5 — extract build_child_env from pty::spawn + 4 unit tests"
```

---

## Task 6: e2e extension — tutorial tooltip viewport bounds

**Files:**
- Modify: `claude-multiplex/e2e/specs/tutorial-flow.e2e.ts`

- [ ] **Step 1: Add a viewport-bounds assertion to each step.**

Replace the existing walk-through loop with one that captures the tooltip's bounding-rect at every step and asserts it's inside the viewport:

```ts
    // Walk all 5 steps via Next.
    for (let step = 1; step <= 5; step++) {
      // Wait for the tooltip to be visible and laid out.
      const tooltip = await $(".tutorial-tooltip");
      await tooltip.waitForExist({ timeout: 3000 });
      const rect = await browser.execute(() => {
        const el = document.querySelector(".tutorial-tooltip") as HTMLElement | null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight };
      }) as { left: number; top: number; right: number; bottom: number; vw: number; vh: number } | null;
      expect(rect, `step ${step}: tooltip not in DOM`).to.not.be.null;
      expect(rect!.left, `step ${step}: tooltip left off-screen`).to.be.gte(0);
      expect(rect!.top, `step ${step}: tooltip top off-screen`).to.be.gte(0);
      expect(rect!.right, `step ${step}: tooltip right off-screen (right=${rect!.right} vw=${rect!.vw})`).to.be.lte(rect!.vw);
      expect(rect!.bottom, `step ${step}: tooltip bottom off-screen (bottom=${rect!.bottom} vh=${rect!.vh})`).to.be.lte(rect!.vh);

      await $(".tutorial-next").click();
      await wait(300);
    }

    expect(await $(".tutorial-tooltip").isExisting()).to.equal(false);
```

- [ ] **Step 2: Run.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e -- --spec specs/tutorial-flow.e2e.ts 2>&1 | tail -20
```

Expected: 1 passing.

- [ ] **Step 3: Commit.**

```bash
git add claude-multiplex/e2e/specs/tutorial-flow.e2e.ts
git commit -m "test(plan-12): T6 — tutorial tooltip stays within viewport bounds at every step"
```

---

## Task 7: Full e2e suite re-run + regression triage

**Files:** None (verification + investigation).

- [ ] **Step 1: Run the full suite.**

```bash
cd claude-multiplex/e2e && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npm run e2e 2>&1 | tail -10
```

Expected outcome: first-attempt rate ≥ 90% (Plan 10 baseline 49/51). Two specs are known about:blank cold-start flakes per Plan 7 residual debt.

- [ ] **Step 2: Identify regressions.**

If more than the documented 2 specs fail first-attempt, OR any spec that previously passed in isolation now fails in isolation, list each failure with its spec name + the assertion/error message.

For each:
- If it's a Plan 11 T28+ regression (sidebar layout, modal scroll, Advanced reorg, etc.), open the affected spec, fix the selector / assertion, and re-run.
- If it's the about:blank flake (`expected page to navigate away from about:blank`), re-run that spec in isolation to confirm.
- If a test calls `resume_session` directly with the OLD signature (no `cols`/`rows`), update to pass the new optional params.

- [ ] **Step 3: Commit any fixes.**

```bash
git add claude-multiplex/e2e/specs/<fixed-specs>
git commit -m "test(plan-12): T7 — fix regressions surfaced by full-suite re-run"
```

If no fixes are needed, skip this commit.

- [ ] **Step 4: Document final rate.**

Capture the final spec-files passed/failed/retried numbers for the spike-results doc (Task 8).

---

## Task 8: Spike-results + close-out

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-08-plan-12-test-coverage-smoke.md`

- [ ] **Step 1: Write the spike-results doc.**

```markdown
# Plan 12 Test Coverage Smoke Verification — 2026-05-08

**Spec:** `docs/superpowers/specs/2026-05-08-plan-12-test-coverage-design.md`
**Plan:** `docs/superpowers/plans/2026-05-08-plan-12-test-coverage.md`
**Branch / HEAD:** `feat/plan-12-test-coverage` / `<HEAD>`

## Summary

[PASS / PARTIAL] — [one-line summary]

## What landed

- `_last_spawn_args_for_test` recorder + Tauri command (test-utils only).
- e2e: `effort-spawn-arg.e2e.ts` (2 cases: --effort high lands; empty → no flag).
- e2e: `spawn-error-toast.e2e.ts` (red toast on missing binary).
- e2e extension: `notifications-respects-mode-setting.e2e.ts` now also asserts in-app toast.
- e2e extension: `tutorial-flow.e2e.ts` now asserts tooltip viewport bounds at every step.
- Rust unit tests: `build_child_env` (4 cases — parent preserved, overrides appended, collisions resolved, real PATH inherited).
- pty::spawn refactor exposing build_child_env for testability.

## Full e2e suite run

- Total specs: [N]
- First-attempt passes: [N]
- Retries needed: [N]
- True failures: [N]
- About:blank flake count: [N]

## Regressions found + fixed

[List any regressions discovered + their fixes, or "None".]

## Residual debt going into Plan 13

Inherits from Plan 11. Plus anything new found during this pass.
```

Fill in actual numbers + findings.

- [ ] **Step 2: Commit.**

```bash
git add docs/superpowers/spike-results/2026-05-08-plan-12-test-coverage-smoke.md
git commit -m "docs(plan-12): test-coverage spike results"
```

- [ ] **Step 3: Final pre-flight.**

```bash
cd claude-multiplex && PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" cargo test --workspace --no-fail-fast 2>&1 | grep -E "test result:" | tail -20
npx tsc --noEmit
npx tsc --noEmit -p e2e
PATH="/c/Users/jeastaugh/.cargo/bin:$PATH" npx tauri build --debug --no-bundle --features test-utils 2>&1 | tail -5
```

All clean.

- [ ] **Step 4: Merge to master.**

```bash
git -C "C:\Users\jeastaugh\source\repos\Experiments\WorkSpace" checkout master
git -C "C:\Users\jeastaugh\source\repos\Experiments\WorkSpace" merge --no-ff feat/plan-12-test-coverage -m "Merge plan 12: test coverage pass for P11 smoke fixes (T24-T44)"
```

No version bump — Plan 12 changes are test-only. The `v0.1.0` tag stays on master at the previous commit.

---

## Self-review notes (controller, before kicking off)

- `_last_spawn_args_for_test` mirrors the existing `_last_terminal_spawn_for_test` pattern (Plan 11 T6) — implementer should reuse that file's structure for consistency.
- Test isolation: `resetTestState` already truncates settings.json and other state; Task 1 Step 3 makes sure the spawn recorder also clears.
- e2e spec scaffolds (Tasks 2, 3) bypass the New Session modal flow (which would require clicking Create on a sub-modal) and use the repo-panel `+ New Session` button after `add_folder` + `refreshRepos`. This is the path that exercises the main.ts arg-construction logic (model + effort + default_args).
- Task 5's `build_child_env` returns a `Vec<(String, String)>` rather than a `HashMap` so the call site can preserve insertion order (CommandBuilder de-dupes by key, taking the last value).
- Task 7 is the highest-risk step — full suite re-run may surface unknown unknowns. Budget extra time.
- Plan 12 doesn't bump the app version; no new product code ships.

## Residual debt going into Plan 13

Inherits from Plan 11 Plan-11-spike-results + Plan 12 spec "Out of scope":
- Cross-cutting Windows runtime coverage (AUMID, FlashWindowEx, Start Menu .lnk).
- Visual regression suite (icon, pane flash, tutorial spotlight).
- About:blank cold-start flake real fix.
- macOS / Linux variants.
