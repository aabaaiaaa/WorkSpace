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
    // PHASE 4 — Repo path missing on disk
    // ============================================================
    console.info("[smoke-edge] Phase 4: missing repo path");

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

    // Clean up the missing row so subsequent phases don't trip over it.
    const removeBtnPhase4 = await $("#repos-tree .repo-row.missing .remove-btn");
    if (await removeBtnPhase4.isExisting()) {
      await removeBtnPhase4.click();
      await wait(300);
    }

    // ============================================================
    // PHASE 5 — Hook lifecycle: state-attention + tray badge + notification
    // ============================================================
    console.info("[smoke-edge] Phase 5: hook lifecycle");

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

    const notifs = await browser.execute(() => {
      const w = window as unknown as {
        __cmxTest?: { notificationsLog: { title: string; body: string }[] };
      };
      return w.__cmxTest?.notificationsLog ?? [];
    });
    expect(notifs.length, "notification recorder captured at least one entry").to.be.greaterThan(0);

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

    // After refresh, click the EDGE_MARKER sidebar row to trigger resume.
    // Targeting the row (not the pane) sidesteps any auto-grid/pagination
    // race where the resumable pane for this session isn't on the current
    // page when the test queries — sidebar rows are always rendered.
    const markerRow = await $(`.session-row[data-session-id="${markerSessionId}"]`);
    await markerRow.waitForExist({ timeout: 30000, timeoutMsg: "EDGE_MARKER row missing after refresh — session wasn't persisted" });
    await markerRow.click();

    await browser.waitUntil(
      async () => (await readPaneTextForSession(markerSessionId!)).includes("EDGE_MARKER"),
      { timeout: 15000, timeoutMsg: "EDGE_MARKER missing after resume — scrollback rehydrate broken" },
    );

    // ============================================================
    // PHASE 7 — Pagination cap (auto-grid=2x2, ≥5 sessions → chevron visible)
    // ============================================================
    console.info("[smoke-edge] Phase 7: pagination cap");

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

    // After Phase 6 we have 2 rows (Phase 5's + EDGE_MARKER). Spawn 3 more = 5.
    for (let i = 0; i < 3; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    const rowCountP7: number = await $$(".session-row").length;
    expect(rowCountP7, "≥5 session rows after spawning 3 more").to.be.greaterThanOrEqual(5);

    // With cap 2x2 (4/page) + ≥5 sessions, at least one page chevron must be
    // visible — either prev (we're on page 2) or next (we're on page 1).
    const prevCls = (await $("#panes-wrap .page-chevron.prev").getAttribute("class")) ?? "";
    const nextCls = (await $("#panes-wrap .page-chevron.next").getAttribute("class")) ?? "";
    expect(
      !prevCls.includes("hidden") || !nextCls.includes("hidden"),
      "expected at least one page chevron visible when total > cap(4)",
    ).to.equal(true);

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
