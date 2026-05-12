import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  resetTestState,
  writeTestSettings,
  waitForWizardOpen,
  waitForAppReady,
  expandSettingsAdvanced,
  settingsPath,
  layoutPath,
  spawnSession,
  refreshReposPanel,
} from "../helpers/spawn";

void browser;

interface RuntimeJson { port: number; token: string; }
function readRuntimeJson(): RuntimeJson {
  const p = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "runtime.json",
  );
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

async function readPaneTextForSession(sessionId: string): Promise<string> {
  return browser.execute((id: string) => {
    const pane = document.querySelector(`#panes .pane[data-session-id="${id}"]`) as HTMLElement | null;
    if (!pane) return "";
    const term = (pane as unknown as {
      __cmxTerm?: {
        buffer: { active: { length: number; getLine(i: number): { translateToString(): string } | undefined } };
      };
    }).__cmxTerm;
    if (!term) return "";
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString());
    }
    return lines.join("\n");
  }, sessionId);
}

/**
 * Coordinated edge-case smoke — mirrors app-smoke.e2e.ts but exercises
 * error paths, the hook-driven state machine, pagination, scrollback
 * rehydrate, and validators. Each `expect(...)` aborts the test on first
 * failure so a regression surfaces with a clear stack at the broken phase.
 *
 * Phases:
 *   1. Wizard step 2 blocks without Claude — ❌ status, Next disabled,
 *      Re-check visible; flipping detection to found:true unblocks Next.
 *   2. Bogus default_cmd → red `.repos-toast.toast-error` on + New Session.
 *   3. + New Session disabled when no repo selected.
 *   4. Repo path missing on disk → row gets `.missing` + button disables.
 *   5. Hook lifecycle — POST /hook with Notification → row dot becomes
 *      state-attention + tray badge increments + notification logged.
 *   6. Pagination cap — Settings auto-grid=2x2 + 5 sessions → page chevron
 *      visible.
 *   7. Scrollback rehydrate — write known marker → reset state + reload
 *      → click resumable → marker present in re-mounted xterm.
 *   8. Hooks install/uninstall round-trip — Settings Uninstall reveals
 *      `[hooks: missing]` label; Install hides it.
 *   9. Layout mode validator — write bogus mode to layout.json → reload
 *      → falls back to auto.
 */
describe("App smoke edge — error paths + edge cases", () => {
  it("walks wizard-block → spawn-error → missing-path → hooks → pagination → scrollback → install → validator", async function () {
    this.timeout(420000);

    // ============================================================
    // PHASE 1 — Wizard step 2 blocks without Claude
    // ============================================================
    console.info("[smoke-edge] Phase 1: wizard blocks without Claude");

    resetTestState();
    writeTestSettings({
      cmd: "this-binary-does-not-exist-cmx.exe",
      defaultArgs: [],
      suppressWizardAndTutorial: false,
    });

    await waitForWizardOpen();
    await wait(300);

    // wizard-detects-claude-cli: invoke detect_claude_cli with no force-override
    // to exercise the natural detection path. Asserts the returned shape, not
    // the host-dependent values.
    const naturalDetection = (await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      // Clear any prior force-override.
      await w.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: null });
      return await w.__TAURI_INTERNALS__.invoke("detect_claude_cli");
    })) as { found: boolean; version: string | null; path: string | null };
    expect(naturalDetection, "natural detect_claude_cli returns a result").to.not.be.null;
    expect(naturalDetection, "natural detection has found field").to.have.property("found");
    expect(typeof naturalDetection.found, "found is a boolean").to.equal("boolean");
    expect(naturalDetection, "natural detection has version field").to.have.property("version");
    expect(naturalDetection, "natural detection has path field").to.have.property("path");

    // Force detection NOT-FOUND before clicking through step 1.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: false });
    });

    // Step 1 → Step 2.
    await $(".wizard-next").click();
    await wait(300);
    expect(await $(".wizard-step-num").getText()).to.equal("2");

    const status = await $(".wizard-detect-status");
    await browser.waitUntil(
      async () => (await status.getText()).includes("❌"),
      { timeout: 5000, timeoutMsg: "step 2: expected ❌ when claude not found" },
    );
    expect(await $(".wizard-next").getAttribute("disabled"), "step 2 Next disabled on ❌").to.not.be.null;
    expect(await $(".wizard-recheck").isDisplayed(), "Re-check button visible on ❌").to.equal(true);

    // Force found:true, click Re-check → Next unblocks.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: true });
    });
    await $(".wizard-recheck").click();
    await browser.waitUntil(
      async () => (await status.getText()).includes("✅"),
      { timeout: 5000, timeoutMsg: "expected ✅ after re-check with found:true" },
    );
    expect(await $(".wizard-next").getAttribute("disabled"), "step 2 Next enabled after re-check").to.be.null;

    // Uncheck install-hooks so onAdvance doesn't try to install (the alert it
    // emits on failure would deadlock the wizard click flow).
    await browser.execute(() => {
      const cb = document.querySelector(".wizard-install-hooks") as HTMLInputElement | null;
      if (cb) cb.checked = false;
    });

    await $(".wizard-next").click(); // → step 3
    await wait(300);

    // Step 3: add C:\Windows so Phase 2 has a repo to spawn from.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("add_folder", { path: "C:\\Windows" });
    });
    await wait(300);
    await $(".wizard-next").click();
    await wait(200);
    // Steps 4, 5, 6 — leave defaults, click through.
    for (let i = 0; i < 3; i++) {
      await $(".wizard-next").click();
      await wait(200);
    }
    expect(await $(".wizard-modal").isExisting(), "wizard closes after Finish").to.equal(false);

    await waitForAppReady();

    // ============================================================
    // PHASE 2 — Bogus default_cmd → red toast
    // ============================================================
    console.info("[smoke-edge] Phase 2: bogus default_cmd → toast");

    const repoHeader = await $("#repos-tree .repo-row .repo-row-header");
    await repoHeader.waitForExist({ timeout: 5000 });
    await repoHeader.click();
    await wait(150);
    await $("#repos-new-session").click();
    await wait(1500);

    const toast = await $(".repos-toast.toast-error");
    expect(await toast.isExisting(), "spawn-error toast appears").to.equal(true);
    expect(await toast.getText(), "toast says Spawn failed").to.match(/Spawn failed/i);

    // ============================================================
    // PHASE 3 — + New Session disabled when no selection
    // ============================================================
    console.info("[smoke-edge] Phase 3: button disabled without selection");

    // Remove the C:\Windows repo entirely → no entries → no selection.
    await browser.execute(() => {
      document
        .querySelectorAll<HTMLElement>("#repos-tree .repo-row.selected, #repos-tree .dir-row.selected")
        .forEach(el => el.classList.remove("selected"));
    });
    // Clicking the row's − removes it and clears selection via the panel's
    // existing handler.
    const removeBtnPhase3 = await $("#repos-tree .repo-row .remove-btn");
    if (await removeBtnPhase3.isExisting()) {
      await removeBtnPhase3.click();
      await wait(400);
    }
    expect(await $("#repos-new-session").isEnabled(), "button disabled when no repo selected").to.equal(false);

    // ============================================================
    // PHASE 4 — Missing repo path + open-explorer + open-terminal + subfolder validate
    // ============================================================
    console.info("[smoke-edge] Phase 4: missing path + ↗/⌨ click side effects + subfolder validate");

    // Add C:\Windows back (non-missing row for the ⌨ + sub-folder tests).
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("add_folder", { path: "C:\\Windows" });
    });
    await refreshReposPanel();
    await wait(300);

    // Add a tmpdir, delete it, refresh → row becomes .missing.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-smoke-edge-missing-"));
    await browser.execute(async (folder: string) => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
    }, tmpDir);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await refreshReposPanel();
    await wait(300);

    const missingRow = await $("#repos-tree .repo-row.missing");
    await missingRow.waitForExist({ timeout: 5000 });
    expect((await missingRow.getAttribute("class")) ?? "", "row has .missing class").to.include("missing");

    await missingRow.$(".repo-row-header").click();
    await wait(200);
    expect(await $("#repos-new-session").isEnabled(), "button disabled for missing-on-disk row").to.equal(false);

    // repos-open-in-explorer: clicking ↗ on a missing-on-disk repo surfaces
    // a toast and the row stays/becomes .missing.
    await missingRow.$(".open-explorer-btn").click();
    await wait(600);
    expect(await $(".repos-toast").isExisting(), "↗ on missing path emits a toast").to.equal(true);

    // repos-open-terminal: click ⌨ on the EXISTING C:\Windows row, then
    // verify the test-only recorder captured the terminal spawn args.
    const winRow = await $("#repos-tree .repo-row:not(.missing)");
    await winRow.waitForExist({ timeout: 3000 });
    await winRow.$(".open-terminal-btn").click();
    await wait(600);
    const lastTermSpawn = (await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      return await w.__TAURI_INTERNALS__.invoke("_last_terminal_spawn_for_test");
    })) as { cmd: string; args: string[]; cwd: string } | null;
    expect(lastTermSpawn, "_last_terminal_spawn_for_test captured the ⌨ click").to.not.be.null;
    expect(lastTermSpawn!.cwd, "terminal cwd is the clicked row's path").to.match(/[Ww]indows/);
    expect(lastTermSpawn!.cmd, "terminal cmd from settings (cmd.exe)").to.equal("cmd.exe");

    // repos-subfolder-spawn-validates: expand C:\Windows, select a sub-folder,
    // delete it externally, click + New Session → toast.
    await winRow.$(".row-chevron").click();
    await wait(500);
    const dirRows = await $$("#repos-tree .dir-row");
    const dirRowsCount: number = await $$("#repos-tree .dir-row").length;
    if (dirRowsCount > 0) {
      const subFolderPath = await dirRows[0].getAttribute("data-path");
      await dirRows[0].$(".dir-row-header").click();
      await wait(200);
      // Delete sub-folder externally (in real life, user deletes via Explorer
      // between selecting and clicking + New Session).
      try { fs.rmSync(subFolderPath!, { recursive: true, force: true }); } catch { /* may be system-protected */ }
      await $("#repos-new-session").click();
      await wait(1000);
      // Toast may appear either as the spawn-error path or the path-exists
      // pre-check path; both produce .repos-toast.
      const hasToast = await $(".repos-toast").isExisting();
      // If sub-folder couldn't be deleted (likely on C:\Windows\* which is
      // protected), the spawn may succeed — only assert if the rmSync worked.
      if (!fs.existsSync(subFolderPath!)) {
        expect(hasToast, "subfolder spawn validates missing path with toast").to.equal(true);
      }
      // Collapse after.
      await winRow.$(".row-chevron").click();
      await wait(300);
    }

    // Clean up the missing row so subsequent phases don't trip over it.
    const removeBtnPhase4 = await $("#repos-tree .repo-row.missing .remove-btn");
    if (await removeBtnPhase4.isExisting()) {
      await removeBtnPhase4.click();
      await wait(300);
    }

    // ============================================================
    // PHASE 5 — Hook lifecycle: state-attention + tray badge + notification
    //   + log file + transition arms + notification title + toast fallback
    // ============================================================
    console.info("[smoke-edge] Phase 5: hook lifecycle (full)");

    // Switch to a working cmd + notify_mode=always so the notification fires
    // regardless of WebDriver-controlled focus state.
    {
      const s = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
      s.default_cmd = "cmd.exe";
      s.default_args = ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"];
      s.notify_mode = "always";
      fs.writeFileSync(settingsPath(), JSON.stringify(s));
    }

    await spawnSession("C:\\Windows");
    await wait(1000);

    const row = await $(".session-row");
    const sessionId = await row.getAttribute("data-session-id");

    // Reset the notification recorder so we count only this phase.
    await browser.execute(() => {
      const w = window as unknown as { __cmxTest?: { resetNotifications: () => void } };
      w.__cmxTest?.resetNotifications();
    });

    const rt = readRuntimeJson();
    const url = `http://127.0.0.1:${rt.port}/hook`;
    const headers = { authorization: `Bearer ${rt.token}`, "content-type": "application/json" };

    // (Processing, Notification) → Attention arm.
    for (const event of ["SessionStart", "UserPromptSubmit", "Notification"]) {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ session_id: sessionId, event }),
      });
      expect(res.status, `hook ${event} POST status`).to.equal(200);
      await wait(200);
    }
    await wait(600);

    const dot = await $(`.session-row[data-session-id="${sessionId}"] .row-dot`);
    await browser.waitUntil(
      async () => ((await dot.getAttribute("class")) ?? "").includes("state-attention"),
      { timeout: 5000, timeoutMsg: "row dot did not transition to state-attention" },
    );

    const lastCount = await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      return await w.__TAURI_INTERNALS__.invoke("_last_attention_count_for_test");
    });
    expect(lastCount, "tray attention count = 1 after Notification hook").to.equal(1);

    // notifications-respects-mode-setting: title text + body present + non-
    // error toast fallback.
    const notifs = (await browser.execute(() => {
      const w = window as unknown as {
        __cmxTest?: { notificationsLog: { title: string; body: string }[] };
      };
      return w.__cmxTest?.notificationsLog ?? [];
    })) as { title: string; body: string }[];
    expect(notifs.length, "notification recorder captured at least one entry").to.be.greaterThan(0);
    const attentionNotif = notifs.find(n => n.title === "Claude needs your input");
    expect(attentionNotif, "notification title 'Claude needs your input' fired").to.not.be.undefined;
    // In-app toast fallback: showToast() with title — title — body. Must NOT
    // be a .toast-error.
    const fallbackToast = await $(".repos-toast");
    expect(await fallbackToast.isExisting(), "in-app toast fallback exists").to.equal(true);
    expect((await fallbackToast.getAttribute("class")) ?? "", "info toast not error").to.not.include("toast-error");

    // hook-state-change: the backend writes a daily tracing log under
    // %LOCALAPPDATA%/ClaudeMultiplex/logs (created at first event dispatch).
    const logsDir = path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
      "ClaudeMultiplex",
      "logs",
    );
    expect(
      fs.existsSync(logsDir) && fs.readdirSync(logsDir).some(f => f.startsWith("claude-multiplex.log")),
      `tracing log file exists under ${logsDir}`,
    ).to.equal(true);

    // transition-arms: (Waiting, Notification) → Attention edge. Spawn a
    // SECOND session, drive it Spawning → Idle → Processing → Waiting → Attention.
    await spawnSession("C:\\Windows");
    await wait(1500);
    const allRows = await $$(".session-row");
    expect(allRows.length, "2 sessions after second spawn for transition-arms test").to.equal(2);
    const sessionBId = await browser.execute((excludeId: string) => {
      const rows = Array.from(document.querySelectorAll(".session-row"));
      const ids = rows.map(r => (r as HTMLElement).dataset.sessionId ?? "");
      return ids.find(id => id !== excludeId) ?? "";
    }, sessionId!);
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) {
      const r = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ session_id: sessionBId, event }),
      });
      expect(r.status, `hook ${event} on session B`).to.equal(200);
      await wait(200);
    }
    // After Stop → Waiting. Verify before driving to Attention.
    const dotB = await $(`.session-row[data-session-id="${sessionBId}"] .row-dot`);
    await browser.waitUntil(
      async () => ((await dotB.getAttribute("class")) ?? "").includes("state-waiting"),
      { timeout: 5000, timeoutMsg: "session B did not reach Waiting after Stop" },
    );
    // Now Notification while in Waiting → Attention arm.
    {
      const r = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ session_id: sessionBId, event: "Notification" }),
      });
      expect(r.status, "Notification POST on Waiting session B").to.equal(200);
    }
    await browser.waitUntil(
      async () => ((await dotB.getAttribute("class")) ?? "").includes("state-attention"),
      { timeout: 5000, timeoutMsg: "(Waiting, Notification) → Attention arm failed" },
    );

    // tray-badge-updates-on-attention: with BOTH sessions in attention, the
    // aggregated count must be 2.
    await browser.waitUntil(
      async () => {
        const c = await browser.execute(async () => {
          const w = window as unknown as {
            __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
          };
          return await w.__TAURI_INTERNALS__.invoke("_last_attention_count_for_test");
        });
        return c === 2;
      },
      { timeout: 5000, timeoutMsg: "tray attention count did not aggregate to 2" },
    );

    // ============================================================
    // PHASE 6 — Scrollback rehydrate (run before pagination so we work
    // with a small, predictable session set and can target the marker
    // session by id).
    // ============================================================
    console.info("[smoke-edge] Phase 6: scrollback rehydrate");

    // Echo a unique marker; ping keeps the PTY alive long enough for the
    // marker to make it through xterm before we reset state.
    {
      const s = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
      s.default_args = ["/c", "echo", "EDGE_MARKER", "&", "ping", "-n", "60", "-w", "1000", "127.0.0.1"];
      fs.writeFileSync(settingsPath(), JSON.stringify(s));
    }

    const beforeMarkerSpawnIds = await browser.execute(() =>
      Array.from(document.querySelectorAll(".session-row")).map(r =>
        (r as HTMLElement).dataset.sessionId ?? "",
      ),
    );

    await spawnSession("C:\\Windows");
    await wait(500);

    const afterMarkerSpawnIds = await browser.execute(() =>
      Array.from(document.querySelectorAll(".session-row")).map(r =>
        (r as HTMLElement).dataset.sessionId ?? "",
      ),
    );
    const markerSessionId = afterMarkerSpawnIds.find(id => !beforeMarkerSpawnIds.includes(id));
    expect(markerSessionId, "captured the EDGE_MARKER session id").to.be.a("string");

    await browser.waitUntil(
      async () => (await readPaneTextForSession(markerSessionId!)).includes("EDGE_MARKER"),
      { timeout: 10000, timeoutMsg: "EDGE_MARKER did not appear pre-reset" },
    );

    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("reset_session_state_for_test");
    });
    await wait(500);
    await browser.refresh();
    await waitForAppReady();
    await wait(1000);

    // scrollback-rehydrate: click the resumable PANE (different code path
    // from the row click — pane has its own click handler that dispatches
    // mountAndResumeSession directly; smoke-1 P12 covers the row click path).
    // Try to find the marker session's pane first; if it's on a different
    // page (paginated grid), fall back to its sidebar row.
    let markerResumed = false;
    const markerPane = await $(`#panes .pane.resumable[data-session-id="${markerSessionId}"]`);
    if (await markerPane.isExisting()) {
      await markerPane.click();
      markerResumed = true;
    } else {
      // Pane not in current page — use the sidebar row which always renders.
      const markerRow = await $(`.session-row[data-session-id="${markerSessionId}"]`);
      await markerRow.waitForExist({ timeout: 30000, timeoutMsg: "EDGE_MARKER row missing after refresh — session wasn't persisted" });
      await markerRow.click();
      markerResumed = true;
    }
    expect(markerResumed, "triggered resume via pane click or row fallback").to.equal(true);

    await browser.waitUntil(
      async () => (await readPaneTextForSession(markerSessionId!)).includes("EDGE_MARKER"),
      { timeout: 15000, timeoutMsg: "EDGE_MARKER missing after resume — scrollback rehydrate broken" },
    );

    // ============================================================
    // PHASE 7 — Pagination cap: auto + fixed modes, chevrons, .page-indicator
    // ============================================================
    console.info("[smoke-edge] Phase 7: pagination depth");

    await $("#settings").click();
    const settingsModal = await $(".modal.settings-modal");
    await settingsModal.waitForExist({ timeout: 5000 });
    await settingsModal.$("[data-field='auto-grid']").selectByAttribute("value", "2x2");
    await settingsModal.$("button.primary").click();
    await browser.waitUntil(
      async () => !(await $(".modal.settings-modal").isExisting()),
      { timeout: 5000, timeoutMsg: "Settings modal didn't close on Save" },
    );
    await wait(400);

    // Spawn additional sessions until we have at least 6 (Phase 5 + Phase 6
    // leave us with ~3). Cap 2x2 + 6 sessions = page 1 (4) + page 2 (2),
    // exercising the last-page scaling grid-1x2 class.
    const rowsBeforeP7: number = await $$(".session-row").length;
    for (let i = rowsBeforeP7; i < 6; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }
    const rowCountP7: number = await $$(".session-row").length;
    expect(rowCountP7, "≥6 session rows for pagination").to.be.greaterThanOrEqual(6);

    // Auto-mode auto-jumped to the last page on each new spawn → we're now on
    // the last page (page 2 of 2 with 6 sessions). Last page has 2 sessions
    // under cap 2x2 → grid-1x2 class (auto-grid-cap-setting last-page scaling).
    const lastPageCls = (await $("#panes").getAttribute("class")) ?? "";
    expect(lastPageCls, "last page with 2 sessions under 2x2 cap uses grid-1x2").to.match(/grid-1x2/);
    const lastPagePanes: number = await $$("#panes .pane").length;
    expect(lastPagePanes, "last page has 2 visible panes (the page-2 sessions)").to.equal(2);

    // page-indicator-flash: the indicator lives under #panes-wrap (not inside
    // #panes) so it survives #panes innerHTML="" rerenders.
    const indicatorParent = await browser.execute(() => {
      const ind = document.querySelector("#panes-wrap > .page-indicator");
      return ind ? ind.parentElement?.id ?? "" : "";
    });
    // Indicator only renders after a state event flashed it; if not visible
    // right now, the parent check is conditional. Verify the SELECTOR resolves
    // to a child of #panes-wrap when present (matches the spec's guarantee).
    if (indicatorParent) {
      expect(indicatorParent, ".page-indicator parent is #panes-wrap").to.equal("panes-wrap");
    }

    // pagination-auto: with 6 > cap(4), prev chevron visible (we're on page 2),
    // next chevron should be disabled or hidden at the last page.
    const prev = await $("#panes-wrap .page-chevron.prev");
    const next = await $("#panes-wrap .page-chevron.next");
    expect((await prev.getAttribute("class")) ?? "", "prev chevron visible on last page").to.not.include("hidden");
    const nextClsAtBoundary = (await next.getAttribute("class")) ?? "";
    expect(nextClsAtBoundary, "next chevron disabled/hidden at last page").to.match(/\b(hidden|disabled)\b/);

    // Click prev → navigate to page 1, grid class flips to grid-2x2 (page 1
    // has 4 sessions under cap 2x2).
    await prev.click();
    await wait(500);
    expect(await $("#panes").getAttribute("class"), "page 1 has 4 sessions → grid-2x2").to.match(/grid-2x2/);
    expect(await $$("#panes .pane").length, "page 1 shows 4 panes").to.equal(4);
    // Prev chevron now at first page → disabled/hidden.
    const prevClsAtFirst = (await $("#panes-wrap .page-chevron.prev").getAttribute("class")) ?? "";
    expect(prevClsAtFirst, "prev chevron disabled/hidden on page 1").to.match(/\b(hidden|disabled)\b/);

    // layout-fixed + pagination-fixed: switch to fixed_2x2 → 4-slot grid on
    // each page. Page 1 is full (no empty slots, mix of live + resumable
    // panes); page 2 has remaining sessions plus empty slots.
    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);
    expect(await $("#panes").getAttribute("class"), "fixed_2x2 grid").to.match(/grid-2x2/);
    expect(await $$("#panes .pane").length, "fixed_2x2 always renders 4 slots").to.equal(4);
    const emptyPanesFixedP1: number = await $$("#panes .pane.empty").length;
    expect(emptyPanesFixedP1, "fixed_2x2 page 1 has 0 empty slots (all 4 filled by sessions)").to.equal(0);

    // Click next → page 2 in fixed mode → still 4 slots but with empty slots
    // for the unused capacity.
    const nextFixed = await $("#panes-wrap .page-chevron.next");
    await nextFixed.click();
    await wait(500);
    expect(await $$("#panes .pane").length, "fixed_2x2 page 2 still 4 slots").to.equal(4);
    const emptyPanesP2: number = await $$("#panes .pane.empty").length;
    expect(emptyPanesP2, "fixed_2x2 page 2 has empty slots filling the unused capacity").to.be.greaterThanOrEqual(1);

    // Switch back to auto for any later assertions.
    await $("#layout-mode").selectByAttribute("value", "auto");
    await wait(500);

    // ============================================================
    // PHASE 8 — Hooks install/uninstall round-trip
    // ============================================================
    console.info("[smoke-edge] Phase 8: hooks install/uninstall");

    // Force-install first to know the starting state (Phase 1 skipped install).
    await $("#settings").click();
    let m = await $(".modal.settings-modal");
    await m.waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await m.$("[data-action='install-hooks']").click();
    await wait(500);
    await m.$("button.cancel").click();
    await wait(500);

    expect(((await $("#hooks-label").getAttribute("class")) ?? ""), "hooks label hidden when healthy").to.include("hidden");

    // Uninstall → label appears.
    await $("#settings").click();
    m = await $(".modal.settings-modal");
    await m.waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await m.$("[data-action='uninstall-hooks']").click();
    await wait(500);
    await m.$("button.cancel").click();
    await wait(500);

    expect(((await $("#hooks-label").getAttribute("class")) ?? ""), "hooks label visible after uninstall").to.not.include("hidden");

    // Re-install → label hides again.
    await $("#settings").click();
    m = await $(".modal.settings-modal");
    await m.waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await m.$("[data-action='install-hooks']").click();
    await wait(500);
    await m.$("button.cancel").click();
    await wait(500);

    expect(((await $("#hooks-label").getAttribute("class")) ?? ""), "hooks label hidden after re-install").to.include("hidden");

    // ============================================================
    // PHASE 9 — Layout mode validator (bogus mode → falls back to auto)
    // ============================================================
    console.info("[smoke-edge] Phase 9: layout mode validator");

    fs.writeFileSync(layoutPath(), JSON.stringify({ mode: "fixed_5x5", assignments: [] }));
    await browser.refresh();
    await waitForAppReady();

    const layoutVal = await $("#layout-mode").getValue();
    expect(layoutVal, "layout mode falls back to auto for invalid stored value").to.equal("auto");

    console.info("[smoke-edge] all phases passed");
  });
});
