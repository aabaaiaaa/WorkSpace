# Claude Multiplex Plan 7 — Stabilization (Test Infrastructure + Cleanup) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stabilize the codebase post-Plan 6: lift e2e pass rate toward 100% within a 1-day investigation budget, restore the 2 deleted e2e specs via a new test-only Tauri command, eliminate accumulated tech debt (helper duplication, layout-bypass branches, devtools shims, unused parameters), and close the test-coverage gap on `spawn_pty`'s empty-cmd resolution.

**Architecture:** No new architecture. Three sequential passes over existing code: (1) cleanup sweep — six independent micro-refactors, (2) cold-start investigation — three sequential cheap fixes time-boxed at 1 day, (3) test infrastructure — `reset_session_state_for_test` Tauri command behind a Cargo feature flag, persistence test helper with `Mutex` guard, `resolve_cmd` extraction with unit tests.

**Tech Stack:** Rust (workspace already has anyhow, serde, tracing, tempfile), TypeScript (no new deps), Tauri 2 (Cargo feature flag for `test-utils`).

**Spec:** `docs/superpowers/specs/2026-05-05-claude-multiplex-plan-7-stabilization.md`

---

## Task 1: Feature branch

**Files:** none (git only)

- [ ] **Step 1: Fetch master**

```bash
git -C C:/Users/jeastaugh/source/repos/Experiments/WorkSpace fetch origin master
```

- [ ] **Step 2: Create feature branch**

```bash
git -C C:/Users/jeastaugh/source/repos/Experiments/WorkSpace checkout -b feat/plan-7-stabilization origin/master
```

Expected: branch created from master tip (`6496d62` or later).

- [ ] **Step 3: Verify clean state**

```bash
cd claude-multiplex && cargo check --workspace && npx tsc --noEmit
```

(With `export CARGO_HTTP_CHECK_REVOKE=false` if cert revocation fails.)

Expected: clean.

---

## Task 2: C3 — mountAndResumeSession fallback through layout

**Files:**
- Modify: `claude-multiplex/src/sessions.ts::mountAndResumeSession`

This is the **first** cleanup item because C5 (drop unused `_panesContainer`) depends on it.

- [ ] **Step 1: Read current mountAndResumeSession**

Run: `grep -n "panesContainer.appendChild" claude-multiplex/src/sessions.ts`

Expected: one hit inside `mountAndResumeSession`'s `else` branch (the fallback when `entry.paneEl == null`).

- [ ] **Step 2: Replace fallback branch**

Find this block in `claude-multiplex/src/sessions.ts::mountAndResumeSession` (post-Plan 6, lines around 263-269):

```ts
  } else {
    paneEl = document.createElement("div");
    paneEl.className = "pane live";
    paneEl.dataset.sessionId = sessionId;
    panesContainer.appendChild(paneEl);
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
    // Plan 7 C3: layout owns pane placement. onSessionAdded triggers reconcile,
    // which appends entry.paneEl to panesContainer in the correct layout slot.
    layout.onSessionAdded(sessionId);
  }
```

- [ ] **Step 3: Verify the import is already present**

Run: `grep -n "import \* as layout" claude-multiplex/src/sessions.ts`

Expected: one hit at the top of the file (Plan 6 T18 added it).

- [ ] **Step 4: tsc check**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/sessions.ts
git commit -m "refactor(plan-7): mountAndResumeSession fallback routes through layout (C3)"
```

---

## Task 3: C5 — drop unused `_panesContainer` parameter

**Files:**
- Modify: `claude-multiplex/src/sessions.ts`
- Modify: `claude-multiplex/src/main.ts`

Now that C3 has landed, no internal sessions.ts function needs `panesContainer` directly — layout owns placement.

- [ ] **Step 1: Drop param from `addSession`**

In `claude-multiplex/src/sessions.ts`, find `addSession`:

```ts
export async function addSession(
  payload: SessionAddedPayload,
  _panesContainer: HTMLElement,
): Promise<void> {
```

Replace with:

```ts
export async function addSession(payload: SessionAddedPayload): Promise<void> {
```

In the body of `addSession`, find the call to `mountLiveSession(payload, panesContainer)` (Plan 6's pre-T21 signature retained the parameter). Replace with:

```ts
  await mountLiveSession(payload);
```

- [ ] **Step 2: Drop param from `mountLiveSession`**

In `claude-multiplex/src/sessions.ts`, find `mountLiveSession`:

```ts
async function mountLiveSession(
  payload: SessionAddedPayload,
  _panesContainer: HTMLElement,
): Promise<void> {
```

Replace with:

```ts
async function mountLiveSession(payload: SessionAddedPayload): Promise<void> {
```

- [ ] **Step 3: Drop param from `mountAndResumeSession`**

In `claude-multiplex/src/sessions.ts`, find `mountAndResumeSession`:

```ts
export async function mountAndResumeSession(
  sessionId: string,
  panesContainer: HTMLElement,
): Promise<void> {
```

Replace with:

```ts
export async function mountAndResumeSession(sessionId: string): Promise<void> {
```

In the function body, the C3 fallback branch no longer references `panesContainer` (it calls `layout.onSessionAdded` which has access to the cached `panesContainer` from `hydrateLayoutState`). Verify with:

```bash
grep -n "panesContainer" claude-multiplex/src/sessions.ts
```

Expected: zero hits (parameter is gone, body never used it after C3).

- [ ] **Step 4: Drop param from `hydrateFromBackend`**

In `claude-multiplex/src/sessions.ts`, find `hydrateFromBackend`:

```ts
export async function hydrateFromBackend(
  _panesContainer: HTMLElement,
): Promise<void> {
```

Replace with:

```ts
export async function hydrateFromBackend(): Promise<void> {
```

If the body internally calls `mountLiveSession(payload, panesContainer)` or `mountAndResumeSession(sessionId, panesContainer)`, drop the second arg from those calls.

- [ ] **Step 5: Update call sites in main.ts**

In `claude-multiplex/src/main.ts`, find:

```ts
  unlistenAdded = await listen<SessionAddedPayload>("session:added", e => {
    addSession(e.payload, panes);
  });
```

Replace with:

```ts
  unlistenAdded = await listen<SessionAddedPayload>("session:added", e => {
    addSession(e.payload);
  });
```

Find:

```ts
  await hydrateFromBackend(panes);
```

Replace with:

```ts
  await hydrateFromBackend();
```

Find:

```ts
  window.addEventListener("cmx:resume-row-clicked", e => {
    const detail = (e as CustomEvent<{ sessionId: string }>).detail;
    mountAndResumeSession(detail.sessionId, panes).catch(err =>
      console.warn("mountAndResumeSession failed:", err),
    );
  });
```

Replace with:

```ts
  window.addEventListener("cmx:resume-row-clicked", e => {
    const detail = (e as CustomEvent<{ sessionId: string }>).detail;
    mountAndResumeSession(detail.sessionId).catch(err =>
      console.warn("mountAndResumeSession failed:", err),
    );
  });
```

The local `panes` const at the top of the DOMContentLoaded handler can stay — `layout.hydrateLayoutState(panes)` still uses it.

- [ ] **Step 6: tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean (zero errors).

- [ ] **Step 7: Commit**

```bash
git add claude-multiplex/src/sessions.ts claude-multiplex/src/main.ts
git commit -m "refactor(plan-7): drop unused panesContainer params from sessions.ts (C5)"
```

---

## Task 4: C1 — escapeHtml consolidation

**Files:**
- Modify: `claude-multiplex/src/modals/_helpers.ts`
- Modify: `claude-multiplex/src/modals/new_session.ts`
- Modify: `claude-multiplex/src/modals/settings.ts`
- Modify: `claude-multiplex/src/modals/slot_picker.ts`

- [ ] **Step 1: Add escapeHtml export to _helpers.ts**

In `claude-multiplex/src/modals/_helpers.ts`, add at the bottom:

```ts
/**
 * Escape HTML special characters for safe insertion into innerHTML attribute or text contexts.
 * Covers `&`, `<`, `>`, `"`. Single-quote not escaped (templates here use double quotes).
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
```

- [ ] **Step 2: Update new_session.ts**

In `claude-multiplex/src/modals/new_session.ts`, update the import line:

```ts
import { buildBackdrop, parseWhitespaceArgs } from "./_helpers";
```

to:

```ts
import { buildBackdrop, parseWhitespaceArgs, escapeHtml } from "./_helpers";
```

Then delete the local `function escapeHtml(s: string): string { ... }` definition near the bottom of the file (typically the last function).

- [ ] **Step 3: Update settings.ts**

In `claude-multiplex/src/modals/settings.ts`, update the import:

```ts
import { buildBackdrop, parseWhitespaceArgs } from "./_helpers";
```

to:

```ts
import { buildBackdrop, parseWhitespaceArgs, escapeHtml } from "./_helpers";
```

Delete the local `function escapeHtml` definition.

- [ ] **Step 4: Update slot_picker.ts**

In `claude-multiplex/src/modals/slot_picker.ts`, update the import:

```ts
import { buildBackdrop } from "./_helpers";
```

to:

```ts
import { buildBackdrop, escapeHtml } from "./_helpers";
```

Delete the local `function escapeHtml` definition.

- [ ] **Step 5: tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean. (Will fail with `noUnusedLocals` if a local `escapeHtml` is left somewhere — that's the signal to find and remove it.)

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src/modals/_helpers.ts claude-multiplex/src/modals/new_session.ts claude-multiplex/src/modals/settings.ts claude-multiplex/src/modals/slot_picker.ts
git commit -m "refactor(plan-7): lift escapeHtml into shared _helpers (C1)"
```

---

## Task 5: C2 — devtools hook shim removal

**Files:**
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Find the shim block**

Run: `grep -n "window.installHooks\|window.uninstallHooks\|window.refreshHooksHealth" claude-multiplex/src/main.ts`

Expected: 3 hits inside one `// devtools shims` block, around lines 42-52.

- [ ] **Step 2: Delete the block**

In `claude-multiplex/src/main.ts`, find the block (post-Plan 6 it looks roughly like):

```ts
  // Expose dev-only helpers on window for DevTools access.
  // Note: Settings modal is the canonical entry point; these are kept as a
  // convenience for ad-hoc debugging only.
  (window as unknown as { installHooks: typeof installHooks }).installHooks =
    installHooks;
  (window as unknown as { uninstallHooks: typeof uninstallHooks }).uninstallHooks =
    uninstallHooks;
  (window as unknown as { refreshHooksHealth: typeof refreshHooksHealth }).refreshHooksHealth =
    refreshHooksHealth;
```

Delete the entire block including the comment.

If `installHooks` and `uninstallHooks` are imported at the top of `main.ts` and become unused after the deletion, also remove them from the imports. Verify with:

```bash
grep -n "installHooks\|uninstallHooks" claude-multiplex/src/main.ts
```

Expected after cleanup: zero hits (both the assignments and the imports are gone). `refreshHooksHealth` is still defined locally in main.ts and used by the top-bar wiring, so keep it.

- [ ] **Step 3: tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/main.ts
git commit -m "refactor(plan-7): remove devtools window.*Hooks shims (C2 — Settings modal is canonical)"
```

---

## Task 6: C4 — skip persistLayout in Auto mode

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Update onSessionAdded**

In `claude-multiplex/src/layout.ts`, find `onSessionAdded`:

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

Replace with:

```ts
export function onSessionAdded(sessionId: string): void {
  let assignmentsChanged = false;
  if (state.mode !== "auto") {
    const idx = state.assignments.findIndex(s => s === null);
    if (idx >= 0) {
      state.assignments[idx] = sessionId;
      assignmentsChanged = true;
    }
  }
  rerender();
  // C4: Auto mode doesn't track assignments, so persist is wasted IPC + disk write.
  if (assignmentsChanged) persistLayout();
}
```

- [ ] **Step 2: Update onSessionRemoved**

Find `onSessionRemoved`:

```ts
export function onSessionRemoved(sessionId: string): void {
  if (state.mode !== "auto") {
    const idx = state.assignments.indexOf(sessionId);
    if (idx >= 0) state.assignments[idx] = null;
  }
  if (focusedSessionId === sessionId) focusedSessionId = null;
  rerender();
  persistLayout();
}
```

Replace with:

```ts
export function onSessionRemoved(sessionId: string): void {
  let assignmentsChanged = false;
  if (state.mode !== "auto") {
    const idx = state.assignments.indexOf(sessionId);
    if (idx >= 0) {
      state.assignments[idx] = null;
      assignmentsChanged = true;
    }
  }
  if (focusedSessionId === sessionId) focusedSessionId = null;
  rerender();
  // C4: skip persist in Auto mode (assignments unused there).
  if (assignmentsChanged) persistLayout();
}
```

- [ ] **Step 3: tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "perf(plan-7): skip persistLayout in Auto mode where assignments unused (C4)"
```

---

## Task 7: C6 — LayoutMode runtime validator

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Add the validator near the top of layout.ts**

In `claude-multiplex/src/layout.ts`, find the `export type LayoutMode` declaration (near the top). Right after the type and `LayoutState` interface declarations, add:

```ts
const VALID_LAYOUT_MODES: readonly LayoutMode[] = ["auto", "fixed_1x2", "fixed_2x2", "fixed_3x3"] as const;

function isValidLayoutMode(value: unknown): value is LayoutMode {
  return typeof value === "string" && (VALID_LAYOUT_MODES as readonly string[]).includes(value);
}
```

- [ ] **Step 2: Use the validator in hydrateLayoutState**

Find `hydrateLayoutState`:

```ts
export async function hydrateLayoutState(container: HTMLElement): Promise<void> {
  panesContainer = container;
  try {
    const loaded = await invoke<LayoutState>("get_layout_state");
    state = loaded;
  } catch (e) {
    console.warn("get_layout_state failed; using default:", e);
    state = { mode: "auto", assignments: [] };
  }
  state.assignments = state.assignments.map(id => (id && findSession(id) ? id : null));
  rerender();
  hydrating = false;
}
```

Replace with:

```ts
export async function hydrateLayoutState(container: HTMLElement): Promise<void> {
  panesContainer = container;
  try {
    const loaded = await invoke<LayoutState>("get_layout_state");
    state = loaded;
  } catch (e) {
    console.warn("get_layout_state failed; using default:", e);
    state = { mode: "auto", assignments: [] };
  }
  // C6: defend against future-version JSON downgrades — if mode isn't in the
  // allowed set (e.g. saved as fixed_4x4 by a future Plan 8), reset to auto.
  if (!isValidLayoutMode(state.mode)) {
    console.warn("layout.json mode invalid; resetting to auto:", state.mode);
    state.mode = "auto";
  }
  state.assignments = state.assignments.map(id => (id && findSession(id) ? id : null));
  rerender();
  hydrating = false;
}
```

- [ ] **Step 3: Add a unit test for the validator**

Create `claude-multiplex/e2e/specs/layout-mode-validator.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import { resetTestState, waitForAppReady, layoutPath } from "../helpers/spawn";

describe("LayoutMode runtime validation on hydrate", () => {
  it("invalid layout.json mode resets to auto", async () => {
    resetTestState();
    // Pre-write a layout.json with a bogus mode (simulating a Plan 8 downgrade).
    const dir = layoutPath().substring(0, layoutPath().lastIndexOf("\\"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(layoutPath(), JSON.stringify({ mode: "fixed_5x5", assignments: [] }));

    await waitForAppReady();

    const value = await $("#layout-mode").getValue();
    expect(value).to.equal("auto", "expected hydrate to reset bogus mode to auto");
  });
});
```

- [ ] **Step 4: tsc clean**

Run: `cd claude-multiplex/e2e && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/layout.ts claude-multiplex/e2e/specs/layout-mode-validator.e2e.ts
git commit -m "feat(plan-7): LayoutMode runtime validator on hydrate (C6)"
```

---

## Task 8: Pass 1 verification

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

(With `export CARGO_HTTP_CHECK_REVOKE=false` if cert fails.)

Expected: 50 tests pass (Plan 6 baseline). Pass 1 doesn't add or modify Rust tests.

- [ ] **Step 2: tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: tauri build clean**

Run: `cd claude-multiplex && npm run tauri build -- --debug --no-bundle`

Expected: clean build, ~26s.

- [ ] **Step 4: e2e baseline** (record current pass rate before B1)

Run: `cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-e2e-baseline.log | tail -3`

Expected: ~17/18 spec files pass (Plan 6's 17 + new C6 spec). Note the exact pass/fail count — this is the baseline B1 needs to improve.

- [ ] **Step 5: No commit** (Pass 1 verification has no file changes)

---

## Task 9: B1 baseline measurement

**Files:** none (measurement only)

- [ ] **Step 1: Run e2e suite twice consecutively**

Run:
```bash
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-baseline-run1.log | grep "Spec Files"
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-baseline-run2.log | grep "Spec Files"
```

Expected: each run reports something like `Spec Files: 15 passed, X retries, 3 failed, 18 total`. Record the exact `passed/failed` from each run; these are the reference points for measuring B1 improvements.

- [ ] **Step 2: Capture baseline number**

Take the WORSE of the two runs (e.g., if run 1 = 16/18 and run 2 = 14/18, baseline = 14/18). This is what B1 needs to beat consistently.

- [ ] **Step 3: No commit** (measurement only)

---

## Task 10: B1 Fix 1 — per-session WebView2 user-data-dir

**Files:**
- Modify: `claude-multiplex/e2e/wdio.conf.ts::beforeSession`

- [ ] **Step 1: Add per-session user-data-dir**

In `claude-multiplex/e2e/wdio.conf.ts::beforeSession`, after the existing LOCK file cleanup but before the state file deletion, add:

```ts
    // Plan 7 B1 Fix 1: rmtree the entire EBWebView profile dir per session.
    // The shared profile accumulates state between specs even after LOCK cleanup;
    // a wiped profile dir forces WebView2 to re-init from scratch.
    const ebDir = path.join(localAppData, "com.claudemultiplex.app", "EBWebView");
    try {
      if (fs.existsSync(ebDir)) {
        fs.rmSync(ebDir, { recursive: true, force: true });
      }
    } catch (e) {
      console.warn("[wdio.beforeSession] EBWebView rmtree failed:", e);
    }
```

(Note: the spec proposed `WEBVIEW2_USER_DATA_FOLDER` env var first. In practice, Tauri-launched WebView2 doesn't always honor it because Tauri sets its own profile path. Wholesale rmtree of the EBWebView dir is the fallback the spec called out and is more reliable.)

- [ ] **Step 2: Run e2e suite twice**

Run:
```bash
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-fix1-run1.log | grep "Spec Files"
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-fix1-run2.log | grep "Spec Files"
```

- [ ] **Step 3: Decision — keep or revert**

Compare each run's `passed` count against the baseline from T9.

If both runs have `passed >= max(baseline + 1, 17)` AND `failed <= 1`: **keep the change**, proceed to Step 4.

If either run is no better than baseline: **revert the change** (`git checkout claude-multiplex/e2e/wdio.conf.ts`), proceed to Task 11 to try Fix 2.

If 17/17 or 18/18 pass on both runs: **declare B1 success**, skip Tasks 11 + 12, proceed to Task 13 to write the spike notes summarizing what worked.

- [ ] **Step 4: Commit (only if kept)**

```bash
git add claude-multiplex/e2e/wdio.conf.ts
git commit -m "fix(plan-7): wipe EBWebView profile per session (B1 Fix 1 — eliminates state pollution)"
```

---

## Task 11: B1 Fix 2 — retry inside waitForAppReady

**Files:**
- Modify: `claude-multiplex/e2e/helpers/spawn.ts::waitForAppReady`

Skip this task if Fix 1 achieved 17+/17 on both runs.

- [ ] **Step 1: Replace waitForAppReady**

In `claude-multiplex/e2e/helpers/spawn.ts`, find `waitForAppReady`:

```ts
export async function waitForAppReady(timeoutMs = 90000): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      } catch {
        return false;
      }
    },
    { timeout: timeoutMs, timeoutMsg: "expected page to navigate away from about:blank", interval: 250 },
  );
  await $("#new-session").waitForExist({ timeout: timeoutMs });
}
```

Replace with:

```ts
export async function waitForAppReady(timeoutMs = 90000): Promise<void> {
  // Plan 7 B1 Fix 2: tauri-driver sometimes silently drops the initial navigate.
  // Try up to 3 attempts × 30s, re-issuing browser.url() between attempts.
  const perAttemptMs = Math.max(30000, Math.floor(timeoutMs / 3));
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            return !url.startsWith("about:");
          } catch {
            return false;
          }
        },
        { timeout: perAttemptMs, timeoutMsg: "about:blank", interval: 250 },
      );
      // Navigated — also wait for the Plan 6 top-bar to mount before returning.
      await $("#new-session").waitForExist({ timeout: 15000 });
      return;
    } catch (e) {
      lastError = e;
      // Re-issue navigation explicitly to nudge WebView2.
      try { await browser.url("http://tauri.localhost"); } catch { /* ignore */ }
    }
  }
  throw new Error(`waitForAppReady: 3 attempts × ${perAttemptMs}ms each failed: ${lastError}`);
}
```

- [ ] **Step 2: Run e2e suite twice**

Run:
```bash
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-fix2-run1.log | grep "Spec Files"
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-fix2-run2.log | grep "Spec Files"
```

- [ ] **Step 3: Decision — keep or revert**

Same logic as Task 10 Step 3. Reference baseline = whatever T9's worst-of-two was, OR T10's improved number if Fix 1 was kept.

- [ ] **Step 4: Commit (only if kept)**

```bash
git add claude-multiplex/e2e/helpers/spawn.ts
git commit -m "fix(plan-7): retry-on-about:blank inside waitForAppReady with explicit re-nav (B1 Fix 2)"
```

---

## Task 12: B1 Fix 3 — MSEdgeDriver version pin

**Files:**
- Modify: `claude-multiplex/e2e/wdio.conf.ts::onPrepare`
- Create: `claude-multiplex/e2e/README.md`

Skip this task if Fix 1 or Fix 2 already achieved 17+/17 on both runs.

- [ ] **Step 1: Add version detection + driver pin in onPrepare**

In `claude-multiplex/e2e/wdio.conf.ts::onPrepare`, after the existing `npm run tauri build` block but before the `tauriDriver = spawn(...)` line, add:

```ts
    // Plan 7 B1 Fix 3: Detect installed WebView2 runtime version and download
    // a matching MSEdgeDriver. tauri-driver delegates to MSEdgeDriver, and
    // version drift between the runtime and driver causes intermittent hangs.
    if (os.platform() === "win32" && !process.env["TAURI_DRIVER_NATIVE"]) {
      let runtimeVersion: string | null = null;
      try {
        const out = execSync(
          'reg query "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" /v pv',
          { encoding: "utf8", shell: "cmd.exe" },
        );
        const m = out.match(/pv\s+REG_SZ\s+(\S+)/i);
        if (m) runtimeVersion = m[1];
      } catch {
        // WebView2 evergreen runtime registry path may differ; fall back to default driver
      }
      if (runtimeVersion) {
        const cacheDir = path.join(__dirname, ".cache", "msedgedriver", runtimeVersion);
        const driverPath = path.join(cacheDir, "msedgedriver.exe");
        if (!fs.existsSync(driverPath)) {
          fs.mkdirSync(cacheDir, { recursive: true });
          const url = `https://msedgedriver.azureedge.net/${runtimeVersion}/edgedriver_win64.zip`;
          const zipPath = path.join(cacheDir, "edgedriver.zip");
          try {
            execSync(`curl -fsSL -o "${zipPath}" "${url}"`, { stdio: "inherit", shell: "cmd.exe" });
            execSync(`tar -xf "${zipPath}" -C "${cacheDir}"`, { stdio: "inherit", shell: "cmd.exe" });
            console.log(`[wdio] Pinned MSEdgeDriver ${runtimeVersion} at ${driverPath}`);
          } catch (e) {
            console.warn("[wdio] MSEdgeDriver download/extract failed; using PATH default:", e);
          }
        }
        if (fs.existsSync(driverPath)) {
          process.env["TAURI_DRIVER_NATIVE"] = driverPath;
        }
      }
    }
```

- [ ] **Step 2: Add README with the versioning scheme**

Create `claude-multiplex/e2e/README.md`:

```markdown
# Claude Multiplex E2E

WebDriverIO-based end-to-end tests driven by `tauri-driver` against a packaged
debug build of the app.

## Running

```
npm run e2e
```

`wdio.conf.ts::onPrepare` builds the binary (`npm run tauri build --debug --no-bundle`)
and spawns `tauri-driver` once per suite. Each spec gets a fresh WebView2 session
(slow cold-start; see "Reliability" below).

## Reliability

WebView2 cold-start via tauri-driver is environmentally flaky. Plan 7's
investigation landed three mitigations:

- **Plan 7 B1 Fix 1 (Plan 7 T10)**: `beforeSession` rmtrees the entire
  `%LOCALAPPDATA%\com.claudemultiplex.app\EBWebView\` profile dir each spec.
  Eliminates state pollution between specs.

- **Plan 7 B1 Fix 2 (Plan 7 T11)**: `waitForAppReady` does up to 3 attempts ×
  30s, re-issuing `browser.url()` between attempts. Recovers from silently-dropped
  initial navigations.

- **Plan 7 B1 Fix 3 (Plan 7 T12)**: `onPrepare` detects the installed WebView2
  runtime version and downloads/pins a matching MSEdgeDriver into
  `e2e/.cache/msedgedriver/<version>/`. Set `TAURI_DRIVER_NATIVE=<path>` to
  override.

Combined target: ≥17/17 (or ≥18/18 after C6) spec files passing on two
consecutive runs.

## Custom driver path

To override the auto-detected MSEdgeDriver:

```
set TAURI_DRIVER_NATIVE=C:\path\to\msedgedriver.exe
npm run e2e
```
```

- [ ] **Step 3: Run e2e suite twice**

Run:
```bash
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-fix3-run1.log | grep "Spec Files"
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b1-fix3-run2.log | grep "Spec Files"
```

- [ ] **Step 4: Decision — keep or revert**

Same logic as Task 10 Step 3.

- [ ] **Step 5: Commit (only if kept)**

```bash
git add claude-multiplex/e2e/wdio.conf.ts claude-multiplex/e2e/README.md
git commit -m "fix(plan-7): pin MSEdgeDriver to WebView2 runtime version (B1 Fix 3)"
```

If the README was created but Fix 3 reverted, also delete the README:

```bash
rm claude-multiplex/e2e/README.md
git checkout claude-multiplex/e2e/wdio.conf.ts
```

---

## Task 13: B1 spike-results doc

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-06-plan-7-b1-investigation.md`

- [ ] **Step 1: Write the spike doc**

Create `docs/superpowers/spike-results/2026-05-06-plan-7-b1-investigation.md`:

```markdown
# Plan 7 B1 — WebView2 Cold-Start Investigation

**Date:** 2026-05-06
**Branch:** `feat/plan-7-stabilization`
**Goal:** Lift e2e suite pass rate from Plan 6's 88% (15/17) toward 100% within a 1-day budget.

## Baseline (T9)

Run 1: <fill in pass/fail count from /tmp/plan-7-b1-baseline-run1.log>
Run 2: <fill in pass/fail count from /tmp/plan-7-b1-baseline-run2.log>
Worst-of-two baseline: X/Y

## Fix 1 — Per-session EBWebView profile rmtree (T10)

Hypothesis: Shared `EBWebView/Default/` profile accumulates state between specs.
Result run 1: <fill in>
Result run 2: <fill in>
Decision: <kept | reverted>
Notes: <observed behavior>

## Fix 2 — Retry-on-about:blank inside waitForAppReady (T11)

Hypothesis: tauri-driver silently drops initial navigate; explicit re-issue recovers.
Result run 1: <fill in>
Result run 2: <fill in>
Decision: <kept | reverted | not attempted>
Notes: <observed behavior>

## Fix 3 — MSEdgeDriver version pin (T12)

Hypothesis: MSEdgeDriver / WebView2 runtime drift causes hangs.
Detected runtime version: <fill in>
Downloaded driver path: <fill in>
Result run 1: <fill in>
Result run 2: <fill in>
Decision: <kept | reverted | not attempted>
Notes: <observed behavior>

## Outcome

<Choose one:>
- **17/17 (or 18/18) achieved on two consecutive runs.** B1 succeeded; Plan 7 e2e revival can land cleanly.
- **Improvement but not 100%.** Pass rate after Plan 7 fixes: X/Y. Remaining flake characterized as <pattern>. Plan 8 candidate: <approach>.
- **No improvement.** Reverted all 3 fixes. 88% baseline retained. Plan 8 candidate: switch off tauri-driver to a different WebView2 framework (direct MSEdgeDriver, Playwright, Spectron-style harness).

## Plan 8 follow-ups

<Bullet list of specific things to try next:>
- <e.g., "Investigate Tauri 2.x WebView2 user-data-folder support — newer versions may expose it">
- <e.g., "Try connectionRetryCount: 5 (currently 3)">
- <e.g., "Per-spec wdio worker (maxInstances >1 with independent driver processes)">
```

Fill in the `<fill in>` placeholders with the actual values from the e2e run logs (`/tmp/plan-7-b1-baseline-run1.log` etc.).

- [ ] **Step 2: Commit**

```bash
git add docs/superpowers/spike-results/2026-05-06-plan-7-b1-investigation.md
git commit -m "docs(plan-7): B1 cold-start investigation spike-results"
```

---

## Task 14: B3 — shared test_utils helper

**Files:**
- Create: `claude-multiplex/src-tauri/src/test_utils.rs`
- Create: `claude-multiplex/src-tauri/tests/common/mod.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create the src-side helper**

Create `claude-multiplex/src-tauri/src/test_utils.rs`:

```rust
//! Shared test helpers. Compiled only under `#[cfg(test)]` so it doesn't ship
//! in release builds.

#![cfg(test)]

use std::sync::Mutex;
use tempfile::TempDir;

/// Process-global lock serializing tests that mutate `LOCALAPPDATA`. Without
/// this, parallel tests in the same binary can race on the env var and one
/// test's tempdir override is observed by another.
static LOCALAPPDATA_LOCK: Mutex<()> = Mutex::new(());

/// Run `f` with `LOCALAPPDATA` pointing at a fresh tempdir. Restores the prior
/// value after `f` returns, even if `f` panics. Serialized across parallel
/// tests via `LOCALAPPDATA_LOCK`.
pub fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
    // Recover from a poisoned lock (a previous test panicked while holding it);
    // the env restore in our own Drop logic means the inner state is consistent.
    let _guard = LOCALAPPDATA_LOCK.lock().unwrap_or_else(|p| p.into_inner());

    let dir = TempDir::new().expect("tempdir");
    let prev = std::env::var("LOCALAPPDATA").ok();
    std::env::set_var("LOCALAPPDATA", dir.path());

    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));

    match prev {
        Some(v) => std::env::set_var("LOCALAPPDATA", v),
        None => std::env::remove_var("LOCALAPPDATA"),
    }

    if let Err(e) = result {
        std::panic::resume_unwind(e);
    }
}
```

- [ ] **Step 2: Create the integration-test-side helper**

Integration tests (in `tests/`) cannot import from `#[cfg(test)] mod` items inside `src/`, so the helper is duplicated for them. Create `claude-multiplex/src-tauri/tests/common/mod.rs`:

```rust
//! Shared helper for integration tests. Mirrors src/test_utils.rs but lives in
//! tests/ because Rust's test harness can't reach `#[cfg(test)]` items in src/.

use std::sync::Mutex;
use tempfile::TempDir;

static LOCALAPPDATA_LOCK: Mutex<()> = Mutex::new(());

pub fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
    let _guard = LOCALAPPDATA_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let dir = TempDir::new().expect("tempdir");
    let prev = std::env::var("LOCALAPPDATA").ok();
    std::env::set_var("LOCALAPPDATA", dir.path());
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
    match prev {
        Some(v) => std::env::set_var("LOCALAPPDATA", v),
        None => std::env::remove_var("LOCALAPPDATA"),
    }
    if let Err(e) = result {
        std::panic::resume_unwind(e);
    }
}
```

- [ ] **Step 3: Wire test_utils module into lib.rs**

Edit `claude-multiplex/src-tauri/src/lib.rs`. Add `pub mod test_utils;` (gated `#[cfg(test)]` is implicit because the file's `#![cfg(test)]` excludes it from release builds; module declaration in lib.rs needs no gate):

Find an existing `pub mod` line (e.g., `pub mod settings;`) and add right after it (alphabetical between `state_store` and `tracing_init` is reasonable, or just at the end of the `pub mod` group):

```rust
pub mod test_utils;
```

- [ ] **Step 4: cargo check**

Run: `cd claude-multiplex && cargo check --workspace`

Expected: clean. The `pub mod test_utils;` line in lib.rs imports a `#![cfg(test)]` file, which compiles to a no-op for release builds. Under test, the module is available.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/test_utils.rs claude-multiplex/src-tauri/tests/common/mod.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-7): shared test helper with Mutex guard for parallel-safe env mutation (B3 prep)"
```

---

## Task 15: B3 — refactor 5 call sites to use shared helper

**Files:**
- Modify: `claude-multiplex/src-tauri/src/dispatch.rs`
- Modify: `claude-multiplex/src-tauri/src/persistence.rs`
- Modify: `claude-multiplex/src-tauri/src/settings.rs`
- Modify: `claude-multiplex/src-tauri/src/layout_state.rs`
- Modify: `claude-multiplex/src-tauri/tests/persistence_pipeline.rs`
- Modify: `claude-multiplex/src-tauri/tests/settings_pipeline.rs`
- Modify: `claude-multiplex/src-tauri/tests/layout_pipeline.rs`

- [ ] **Step 1: Update src/dispatch.rs**

In `claude-multiplex/src-tauri/src/dispatch.rs`, find the inner `mod tests`. Find the local `with_tmp_local_appdata` definition and delete it. Add at the top of the `mod tests` block (after `use super::*;`):

```rust
    use crate::test_utils::with_tmp_local_appdata;
```

- [ ] **Step 2: Update src/persistence.rs**

Same pattern: in `claude-multiplex/src-tauri/src/persistence.rs::tests`, delete the local `with_tmp_local_appdata` and replace with:

```rust
    use crate::test_utils::with_tmp_local_appdata;
```

- [ ] **Step 3: Update src/settings.rs**

In `claude-multiplex/src-tauri/src/settings.rs::tests`, delete the local `with_tmp_local_appdata` and replace with:

```rust
    use crate::test_utils::with_tmp_local_appdata;
```

- [ ] **Step 4: Update src/layout_state.rs**

In `claude-multiplex/src-tauri/src/layout_state.rs::tests`, delete the local `with_tmp_local_appdata` and replace with:

```rust
    use crate::test_utils::with_tmp_local_appdata;
```

- [ ] **Step 5: Update tests/persistence_pipeline.rs**

In `claude-multiplex/src-tauri/tests/persistence_pipeline.rs`, delete the local `with_tmp_local_appdata` and add at the top after the `use` block:

```rust
mod common;
use common::with_tmp_local_appdata;
```

- [ ] **Step 6: Update tests/settings_pipeline.rs**

Same pattern in `claude-multiplex/src-tauri/tests/settings_pipeline.rs`:

```rust
mod common;
use common::with_tmp_local_appdata;
```

- [ ] **Step 7: Update tests/layout_pipeline.rs**

Same pattern in `claude-multiplex/src-tauri/tests/layout_pipeline.rs`:

```rust
mod common;
use common::with_tmp_local_appdata;
```

- [ ] **Step 8: Run all tests with --test-threads=1 (sanity)**

Run: `cd claude-multiplex && cargo test --workspace -- --test-threads=1`

Expected: all 50 tests pass. This confirms the refactor doesn't break behavior.

- [ ] **Step 9: Run all tests WITHOUT --test-threads=1 (the real win)**

Run: `cd claude-multiplex && cargo test --workspace`

Expected: all 50 tests pass — this is what the Mutex guard enables. If any test fails because of env races, the helper is buggy and needs revisit.

- [ ] **Step 10: Commit**

```bash
git add claude-multiplex/src-tauri/src/dispatch.rs claude-multiplex/src-tauri/src/persistence.rs claude-multiplex/src-tauri/src/settings.rs claude-multiplex/src-tauri/src/layout_state.rs claude-multiplex/src-tauri/tests/persistence_pipeline.rs claude-multiplex/src-tauri/tests/settings_pipeline.rs claude-multiplex/src-tauri/tests/layout_pipeline.rs
git commit -m "refactor(plan-7): all test sites use shared with_tmp_local_appdata (B3 — no more --test-threads=1)"
```

---

## Task 16: B4 — extract resolve_cmd helper

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Add resolve_cmd helper**

In `claude-multiplex/src-tauri/src/commands.rs`, find the existing `spawn_pty` function. Above it (or in a logical spot near the other helpers), add:

```rust
/// Resolve the cmd a spawn should run. If `passed` is empty, load
/// `Settings::default_cmd` (falling back to `"claude"` if settings can't be
/// read). Otherwise pass through `passed`. Extracted from `spawn_pty` so the
/// branch can be unit-tested without Tauri scaffolding.
pub fn resolve_cmd(passed: &str) -> String {
    if passed.is_empty() {
        crate::settings::load()
            .map(|s| s.default_cmd)
            .unwrap_or_else(|_| "claude".to_string())
    } else {
        passed.to_string()
    }
}
```

- [ ] **Step 2: Update spawn_pty to call resolve_cmd**

Find the inline empty-cmd resolution block in `spawn_pty` (added in Plan 6 T6, around lines 31-40):

```rust
    // If the frontend passes an empty cmd string, resolve from settings.
    // This lets the New Session modal omit the cmd field — the backend uses
    // settings.default_cmd ("claude" by default).
    let resolved_cmd = if cmd.is_empty() {
        crate::settings::load()
            .map(|s| s.default_cmd)
            .unwrap_or_else(|_| "claude".to_string())
    } else {
        cmd.clone()
    };
```

Replace with:

```rust
    // Plan 6 T6 + Plan 7 B4: empty-cmd resolution lives in resolve_cmd helper
    // (unit-tested directly).
    let resolved_cmd = resolve_cmd(&cmd);
```

- [ ] **Step 3: cargo check**

Run: `cd claude-multiplex && cargo check --workspace`

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs
git commit -m "refactor(plan-7): extract spawn_pty's empty-cmd resolution into resolve_cmd helper (B4)"
```

---

## Task 17: B4 — unit tests for resolve_cmd

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`

- [ ] **Step 1: Add the test module to commands.rs**

At the bottom of `claude-multiplex/src-tauri/src/commands.rs`, append (or extend an existing `#[cfg(test)] mod tests` block if one exists):

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn resolve_cmd_empty_with_settings_returns_default_cmd() {
        with_tmp_local_appdata(|| {
            let s = crate::settings::Settings {
                default_cmd: "fake-claude.exe".to_string(),
                default_model: String::new(),
                default_args: Vec::new(),
                default_cwd: None,
            };
            crate::settings::save(&s).expect("save settings");
            assert_eq!(resolve_cmd(""), "fake-claude.exe");
        });
    }

    #[test]
    fn resolve_cmd_empty_with_no_settings_returns_claude() {
        with_tmp_local_appdata(|| {
            // No settings.json on disk → settings::load returns Settings::default()
            // whose default_cmd is "claude".
            assert_eq!(resolve_cmd(""), "claude");
        });
    }

    #[test]
    fn resolve_cmd_non_empty_passes_through() {
        // Doesn't touch settings — non-empty branch never reads.
        assert_eq!(resolve_cmd("powershell.exe"), "powershell.exe");
    }
}
```

- [ ] **Step 2: Run the new tests**

Run: `cd claude-multiplex && cargo test --package claude-multiplex --lib commands::tests`

Expected: 3 passed.

- [ ] **Step 3: Run the full lib test suite (no --test-threads=1, thanks to B3)**

Run: `cd claude-multiplex && cargo test --workspace`

Expected: 53 tests pass total (Plan 6 baseline 50 + 3 new).

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs
git commit -m "test(plan-7): unit tests for resolve_cmd (B4)"
```

---

## Task 18: B2 — Cargo feature flag + reset_session_state_for_test command

**Files:**
- Modify: `claude-multiplex/src-tauri/Cargo.toml`
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`
- Modify: `claude-multiplex/src-tauri/src/state_store.rs` (or wherever `Store` lives)

- [ ] **Step 1: Add the feature flag to Cargo.toml**

Edit `claude-multiplex/src-tauri/Cargo.toml`. Find the `[dependencies]` or top of file. Add a `[features]` section if none exists (typically just before `[dependencies]`):

```toml
[features]
# Compile-gated test-only commands (e.g. reset_session_state_for_test). Enabled
# by the e2e harness via `cargo build --features test-utils`. NEVER ship in
# release builds — it provides a way to wipe in-memory session state which
# would let any frontend caller silently kill all live sessions.
test-utils = []
```

If a `[features]` section already exists (e.g., from `tauri` defaults), add `test-utils = []` to it.

- [ ] **Step 2: Add reset_session_state_for_test command**

In `claude-multiplex/src-tauri/src/commands.rs`, append at the bottom (after the existing commands, before any `#[cfg(test)] mod tests`):

```rust
/// Test-only: kill all live PTYs, clear in-memory session state. Disk JSON
/// files in `%LOCALAPPDATA%/ClaudeMultiplex/sessions/` are intentionally NOT
/// touched — the next `hydrateFromBackend` reads them and treats sessions as
/// Resumable, simulating cold-start without restarting the binary.
///
/// Gated behind `test-utils` Cargo feature — release builds without that
/// feature won't compile this code.
#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn reset_session_state_for_test(state: tauri::State<std::sync::Arc<crate::Store>>) -> Result<(), String> {
    state.kill_all_ptys_and_clear().map_err(|e| format!("reset: {e}"))
}
```

(`crate::Store` may need a different path — Plan 5 / Plan 6 used `crate::state_store::Store` or similar. Verify by reading `lib.rs` for the exact import and adjust the type path.)

- [ ] **Step 3: Add `kill_all_ptys_and_clear` to Store**

Find the `Store` impl block in `claude-multiplex/src-tauri/src/state_store.rs` (or wherever the state store struct lives — search with `grep -rn "impl Store" claude-multiplex/src-tauri/src/`).

Add a method:

```rust
    /// Test-only: terminate all PTY child processes and clear in-memory state.
    /// Disk JSON files are NOT touched (intentional — caller wants hydrate to
    /// see the persisted sessions on next refresh).
    #[cfg(feature = "test-utils")]
    pub fn kill_all_ptys_and_clear(&self) -> anyhow::Result<()> {
        let mut sessions = self.sessions.lock();
        for (_id, session) in sessions.drain() {
            // Terminate the PTY's Job Object — kills the process tree.
            let _ = session.job_handle.terminate();
        }
        // Clear any other state-store fields the project has (state map,
        // claude_session_id map, etc.). Verify by reading the Store struct
        // and clearing every field that holds session-keyed data.
        if let Some(state_map) = self.state_map_mut() { state_map.clear(); }
        Ok(())
    }
```

The exact field names (`self.sessions`, `self.state_map_mut`) depend on Store's actual structure — verify by reading the existing `Store` impl and adjust. The intent: drain the live-session map, terminate each PTY's Job Object, clear any session-keyed maps.

- [ ] **Step 4: Register the command in lib.rs**

In `claude-multiplex/src-tauri/src/lib.rs`, find the `tauri::generate_handler![...]` invocation. Add a feature-gated entry. Because `generate_handler!` is a macro, you can't easily put `#[cfg]` inside its arg list. Use this pattern:

Replace the existing handler invocation:

```rust
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            // ... other commands ...
            commands::save_layout_state,
        ])
```

With (split into a conditional-compile pattern):

```rust
        .invoke_handler({
            #[cfg(feature = "test-utils")]
            {
                tauri::generate_handler![
                    commands::spawn_pty,
                    // ... ALL other commands listed verbatim ...
                    commands::save_layout_state,
                    commands::reset_session_state_for_test
                ]
            }
            #[cfg(not(feature = "test-utils"))]
            {
                tauri::generate_handler![
                    commands::spawn_pty,
                    // ... ALL other commands listed verbatim ...
                    commands::save_layout_state
                ]
            }
        })
```

(The duplication is unfortunate but `generate_handler!` doesn't accept conditional list members. Future cleanup: a `with_test_commands!` helper macro.)

- [ ] **Step 5: Verify both build configurations compile**

Run: `cd claude-multiplex && cargo check --workspace`

Expected: clean (default features, no `test-utils`).

Run: `cd claude-multiplex && cargo check --workspace --features test-utils`

Expected: clean (both branches of the cfg compile).

- [ ] **Step 6: Update wdio.conf.ts onPrepare to build with test-utils**

In `claude-multiplex/e2e/wdio.conf.ts::onPrepare`, find the existing `npm run tauri build` line:

```ts
      execSync("npm run tauri build -- --debug --no-bundle", {
```

Replace with:

```ts
      execSync("npm run tauri build -- --debug --no-bundle --features test-utils", {
```

(`tauri build` forwards `--features` to cargo; verify by reading the command help if uncertain.)

- [ ] **Step 7: Verify e2e build still succeeds**

Run: `cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-b2-build.log | head -40`

Expected: the `[wdio] Building self-contained debug binary` step completes without error. The actual e2e suite may pass or fail depending on B1 outcomes, but the BUILD must succeed with the new feature flag.

If the build fails because of a `tauri build --features` syntax issue, the alternative is to call cargo build directly:

```ts
      execSync("cargo build --debug --features test-utils --bin claude-multiplex", {
        cwd: path.join(claudeMultiplexDir, "src-tauri"),
        // ...
      });
```

(Adjust as needed.)

- [ ] **Step 8: Commit**

```bash
git add claude-multiplex/src-tauri/Cargo.toml claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs claude-multiplex/src-tauri/src/state_store.rs claude-multiplex/e2e/wdio.conf.ts
git commit -m "feat(plan-7): reset_session_state_for_test Tauri command behind test-utils feature flag (B2)"
```

---

## Task 19: B2 — restore resumable-pane.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/resumable-pane.e2e.ts`

- [ ] **Step 1: Create the spec**

Create `claude-multiplex/e2e/specs/resumable-pane.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Resumable pane on cold-start (via reset_session_state_for_test)", () => {
  it("session shown as .resumable after backend state reset; click upgrades to .live", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(1000);

    // Trigger the test-only Tauri command to wipe in-memory state. Disk JSON
    // files survive, so the next refresh sees them and renders Resumable.
    await browser.execute(() => {
      // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
      return window.__TAURI_INTERNALS__.invoke("reset_session_state_for_test");
    });
    await wait(500);

    // Refresh the WebView. Now hydrateFromBackend reads from disk, treats the
    // session as Resumable since the in-memory state is gone.
    await browser.refresh();
    await waitForAppReady();

    let pane = await $("#panes .pane");
    await pane.waitForExist({ timeout: 10000 });
    let cls = (await pane.getAttribute("class")) ?? "";
    expect(cls).to.include("resumable");

    await pane.click();
    await browser.waitUntil(
      async () => {
        const p = await $("#panes .pane");
        const c = (await p.getAttribute("class")) ?? "";
        return c.includes("live") && !c.includes("resumable");
      },
      { timeout: 10000, timeoutMsg: "pane should upgrade to .live after click" },
    );
  });
});
```

- [ ] **Step 2: tsc clean**

Run: `cd claude-multiplex/e2e && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: Run just this spec**

Run: `cd claude-multiplex/e2e && npx wdio run wdio.conf.ts --spec specs/resumable-pane.e2e.ts`

Expected: 1 passing.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/e2e/specs/resumable-pane.e2e.ts
git commit -m "test(plan-7): restore resumable-pane.e2e.ts via reset_session_state_for_test (B2)"
```

---

## Task 20: B2 — restore scrollback-rehydrate.e2e.ts

**Files:**
- Create: `claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts`

- [ ] **Step 1: Create the spec**

Create `claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

// Read xterm buffer text via the __cmxTerm handle attached by sessions.ts.
async function readLivePaneText(): Promise<string> {
  return browser.execute(() => {
    const pane = document.querySelector("#panes .pane.live") as HTMLElement | null;
    if (!pane) return "";
    const term = (pane as unknown as { __cmxTerm?: { buffer: { active: { length: number; getLine(i: number): { translateToString(): string } | undefined } } } }).__cmxTerm;
    if (!term) return "";
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString());
    }
    return lines.join("\n");
  });
}

describe("scrollback rehydrate after backend state reset", () => {
  it("xterm content survives via get_scrollback after click-to-resume", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "echo", "HYDRATE_MARKER", "&", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");

    // Wait for the marker to land in the live xterm.
    await browser.waitUntil(
      async () => {
        const text = await readLivePaneText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER pre-reset" },
    );

    // Wipe in-memory state via the test-only Tauri command. PTY is killed but
    // its scrollback was already pumped into state_store, AND the PTY is no
    // longer alive to write more — so when the user clicks-to-resume after
    // refresh, the new live pane should hydrate the historical scrollback.
    await browser.execute(() => {
      // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
      return window.__TAURI_INTERNALS__.invoke("reset_session_state_for_test");
    });
    await wait(500);

    await browser.refresh();
    await waitForAppReady();

    // Pane should be Resumable. Click to upgrade.
    const resumablePane = await $("#panes .pane.resumable");
    await resumablePane.waitForExist({ timeout: 10000 });
    await resumablePane.click();

    // After upgrade, the live pane's xterm should contain the marker (rehydrated
    // via get_scrollback).
    await browser.waitUntil(
      async () => {
        const text = await readLivePaneText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER post-resume" },
    );
  });
});
```

- [ ] **Step 2: tsc clean**

Run: `cd claude-multiplex/e2e && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: Run just this spec**

Run: `cd claude-multiplex/e2e && npx wdio run wdio.conf.ts --spec specs/scrollback-rehydrate.e2e.ts`

Expected: 1 passing. (If `reset_session_state_for_test` doesn't preserve scrollback in state_store, this test will fail — that's a real signal that state_store needs auditing in Task 18 Step 3.)

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/e2e/specs/scrollback-rehydrate.e2e.ts
git commit -m "test(plan-7): restore scrollback-rehydrate.e2e.ts via reset_session_state_for_test (B2)"
```

---

## Task 21: Pre-flight verification (full)

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace (no --test-threads=1, thanks to B3)**

Run: `cd claude-multiplex && cargo test --workspace`

Expected: 53 tests pass (Plan 6's 50 + 3 new resolve_cmd unit tests).

- [ ] **Step 2: tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: tauri build with feature flag**

Run: `cd claude-multiplex && npm run tauri build -- --debug --no-bundle --features test-utils`

Expected: clean build.

- [ ] **Step 4: Full e2e suite**

Run: `cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/plan-7-final-e2e.log | grep "Spec Files"`

Expected: 19/19 spec files pass (or whatever final B1 outcome was — see T13 spike doc). Two added (resumable-pane, scrollback-rehydrate restored, plus C6's layout-mode-validator), one new for C6 = +3 specs vs Plan 6's 17. So 20 specs total.

If pass count is below the success criterion in the spec (§8), debug. Don't proceed to merge with regressions.

- [ ] **Step 5: Verify zero unintentional eprintln**

Run: `grep -rn "eprintln!" claude-multiplex/src-tauri/src/`

Expected: only the intentional `lib.rs:49` tracing-init fallback.

- [ ] **Step 6: Commit any pre-flight fixes (only if needed)**

```bash
git add -A
git commit -m "chore(plan-7): pre-flight test fixes"
```

(Skip if no fixes needed.)

---

## Task 22: Manual smoke + spike-results doc

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-06-plan-7-smoke.md`

- [ ] **Step 1: Launch dev binary + walk Plan 6 smoke checklist**

Run: `cd claude-multiplex && npm run tauri dev`

(Or use `target/debug/claude-multiplex.exe` if already built.)

Walk the 4 manual-only steps from Plan 6's smoke (these aren't covered by e2e):

1. **Browse picker** — click + New Session → Browse… → native folder picker opens, selection populates cwd, Cancel closes.
2. **Auto grid visual reflow** — set cmd.exe + ping in Settings, spawn 4 sessions, observe grid: 1→1×1, 2→1×2, 3→2×2 (one empty), 4→2×2 filled.
3. **Sidebar focus + xterm keystroke** — click an inactive row, focused border on pane + active class on row, keystrokes route to focused pane.
4. **Close + reopen Resumable** — close app → relaunch → sessions appear as Resumable placeholders → click → live xterm.

If anything regressed from Plan 6's smoke results (`docs/superpowers/spike-results/2026-05-05-plan-6-smoke.md`), fix before proceeding.

- [ ] **Step 2: Write the spike-results doc**

Create `docs/superpowers/spike-results/2026-05-06-plan-7-smoke.md`:

```markdown
# Plan 7 Smoke Verification — 2026-05-06

**Spec:** `docs/superpowers/specs/2026-05-05-claude-multiplex-plan-7-stabilization.md`
**Plan:** `docs/superpowers/plans/2026-05-06-claude-multiplex-plan-7-stabilization.md`
**Tester:** jeastaugh
**Branch / HEAD:** `feat/plan-7-stabilization` / <fill in commit SHA>

## Summary

<PASS | PARTIAL | FAIL — fill in>

## Pre-flight (T21)

- [x] cargo test --workspace (no --test-threads=1) — <fill in count> passed
- [x] tsc --noEmit — clean
- [x] tauri build --debug --no-bundle --features test-utils — clean
- [x] Full e2e suite — <fill in> /<total> spec files pass
- [x] zero unintentional eprintln!

## Pass 1: Cleanup (T2-T7)
- C1 escapeHtml consolidation — <PASS | regression>
- C2 devtools shim removal — <PASS | regression>
- C3 mountAndResumeSession through layout — <PASS | regression>
- C4 skip persist in Auto — <PASS | regression>
- C5 unused panesContainer drop — <PASS | regression>
- C6 LayoutMode validator — <PASS | regression> (also covered by new e2e)

## Pass 2: B1 cold-start (T9-T13)

See `docs/superpowers/spike-results/2026-05-06-plan-7-b1-investigation.md`. Final pass rate: <fill in>.

## Pass 3: Test infra (T14-T20)
- B3 shared test helper — `cargo test --workspace` runs without --test-threads=1
- B4 resolve_cmd unit tests — 3 pass
- B2 reset-state command — restored e2e specs pass

## Manual smoke (4 steps)

### Step 1: Browse picker
<fill in observations>

### Step 2: Auto grid visual reflow
<fill in observations>

### Step 3: Sidebar focus + xterm keystroke
<fill in observations>

### Step 4: Close + reopen Resumable
<fill in observations>

## Plan 8 follow-ups

<Items surfaced during Plan 7 execution that need their own plan:>
- (deferred from Plan 7 spec) Disk-based scrollback persistence
- (deferred from Plan 7 spec) Right-click context menu on rows
- (deferred from Plan 7 spec) Settings UI polish (themes, keyboard shortcuts)
- (deferred from Plan 7 spec) Sidecar bundling for release builds
- (if B1 didn't reach 100%) e2e cold-start framework switch (direct MSEdgeDriver, Playwright)
- <other items surfaced during execution>

## Residual debt
<fill in>
```

Fill in the placeholders with actual values from your run.

- [ ] **Step 3: Commit smoke doc**

```bash
git add docs/superpowers/spike-results/2026-05-06-plan-7-smoke.md
git commit -m "docs(plan-7): smoke verification — <PASS|PARTIAL|FAIL>"
```

- [ ] **Step 4: Merge into master**

```bash
git checkout master
git merge --no-ff feat/plan-7-stabilization -m "Merge plan 7: stabilization (test infra + cleanup)

Test infrastructure:
- B1 cold-start investigation (1-day budget): see
  spike-results/2026-05-06-plan-7-b1-investigation.md. Final e2e
  pass rate: <fill in>.
- B2: new reset_session_state_for_test Tauri command behind a
  test-utils Cargo feature flag (release builds don't compile it).
  Restores resumable-pane.e2e.ts and scrollback-rehydrate.e2e.ts
  that were dropped during Plan 6 e2e migration.
- B3: shared with_tmp_local_appdata helper with Mutex guard +
  panic-safe env restore. cargo test --workspace no longer needs
  --test-threads=1.
- B4: extracted spawn_pty's empty-cmd resolution into resolve_cmd
  helper with 3 direct unit tests (closes Plan 6's flagged
  test-coverage gap).

Cleanup sweep:
- C1: lifted escapeHtml into shared modals/_helpers.ts (3 sites).
- C2: removed window.installHooks/uninstallHooks/refreshHooksHealth
  devtools shims from main.ts (Settings modal is canonical).
- C3: mountAndResumeSession's null-paneEl fallback routes through
  layout.onSessionAdded — layout owns 100% of pane placement.
- C4: layout.onSessionAdded/Removed skip persistLayout in Auto
  mode (assignments unused there).
- C5: dropped unused panesContainer parameter from addSession,
  hydrateFromBackend, mountLiveSession, mountAndResumeSession.
- C6: LayoutMode runtime validator on hydrate — invalid mode
  (e.g. from a Plan 8 downgrade) resets to auto."
```

---

## Plan complete

22 tasks ship Plan 7's full scope:

1. **Pass 1 (Cleanup, T2-T7)**: 6 micro-refactors with C3→C5 dependency respected
2. **Pass 2 (B1 cold-start, T9-T13)**: 3 sequential cheap fixes within 1-day budget, with measure-and-decide gates between each
3. **Pass 3 (Test infrastructure, T14-T20)**: shared test helper, resolve_cmd extraction + tests, reset-state Tauri command + 2 restored e2e specs

Plan 8 candidates documented in spike-results: disk-based scrollback persistence, right-click context menus, sidecar bundling, settings UI polish, e2e framework-switch escalation (if B1 didn't reach 100%).
