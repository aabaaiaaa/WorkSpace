import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import {
  resetTestState,
  writeTestSettings,
  waitForWizardOpen,
  waitForTutorialOpen,
  waitForAppReady,
  expandSettingsAdvanced,
  settingsPath,
} from "../helpers/spawn";

void browser;

/**
 * Coordinated app smoke — one browser session, one `it`, every major feature
 * exercised on the happy path. State is preserved across phases (earlier
 * phases seed repos / sessions / settings that later phases interact with).
 * Each `expect(...)` aborts the test on first failure, so a regression
 * surfaces with a clear stack at the broken assertion.
 *
 * Phases:
 *   1. Setup wizard (6 steps, force-detect Claude, install hooks, pick model + grid + notify_mode in step 4)
 *   2. Post-wizard tutorial (5 steps, viewport-bounds-checked)
 *   3. App ready — Settings footer shows version
 *   4. Repos panel — wizard's starter folder shown; search filter; sub-folder expand; ↗/⌨ hover buttons
 *   5. Spawn from repo panel — pane + sidebar row appear; _last_spawn_args reflects wizard defaults
 *   6. Multi-session via New Session modal — 2 panes, 2 rows
 *   7. Layout mode switch (Auto → 2×2 → Auto) — grid class flips
 *   8. Hide pane via − + restore via sidebar row click
 *   9. Sidebar collapse toggle + restore
 *  10. Settings → Run tutorial — tutorial reopens; Skip closes it
 *  11. Settings → Run wizard — wizard reopens; Cancel closes it
 *  12. Resumable + resume — reset_session_state_for_test simulates cold-start;
 *      rows render as resumable; click upgrades back to live
 *  13. Close session — row × removes the row
 *
 * Out of scope: hook-driven state transitions (require runtime.json token
 * negotiation; covered by per-feature specs in the full suite), per-repo
 * Open-in-Explorer / Open-terminal click side effects (platform-dependent,
 * exercised in dedicated specs).
 */
describe("App smoke — full happy path", () => {
  it("walks wizard → tutorial → app → re-runners → resume in one session", async function () {
    // Generous per-test timeout: this single spec replaces ~30 individual
    // specs and needs ~3-5 min for the coordinated flow.
    this.timeout(420000);

    // ============================================================
    // SETUP — fresh state with wizard + tutorial enabled
    // ============================================================
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
      suppressWizardAndTutorial: false,
    });
    // The shared default keeps tutorial_completed: true to keep wizard-only
    // specs simple. Smoke needs both — force tutorial back to false.
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.tutorial_completed = false;
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForWizardOpen();

    // Force claude detection green so wizard step 2 can advance.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: true });
    });

    // ============================================================
    // PHASE 1 — Wizard (6 steps)
    // ============================================================
    console.info("[smoke] Phase 1: wizard");

    // Step 1: Welcome.
    expect(await $(".wizard-step-num").getText(), "wizard step counter").to.equal("1");
    await $(".wizard-next").click();
    await wait(200);

    // Step 2: Claude CLI detection + Install hooks checkbox.
    expect(await $(".wizard-step-num").getText()).to.equal("2");
    await browser.waitUntil(
      async () => (await $(".wizard-detect-status").getText()).includes("✅"),
      { timeout: 5000, timeoutMsg: "wizard step 2: expected ✅ detection after force-found" },
    );
    expect(await $(".wizard-install-hooks").isSelected(), "install-hooks checkbox default").to.equal(true);
    await $(".wizard-next").click();  // also runs install_hooks via onAdvance
    await wait(1500);

    // Step 3: Starter folder — seed C:\Windows via the test API.
    expect(await $(".wizard-step-num").getText()).to.equal("3");
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("add_folder", { path: "C:\\Windows" });
    });
    await wait(400);
    await $(".wizard-next").click();
    await wait(200);

    // Step 4: Defaults — pick model + grid + notify mode.
    expect(await $(".wizard-step-num").getText()).to.equal("4");
    await $(".wizard-default-model").selectByAttribute("value", "sonnet");
    await wait(150);
    await $(".wizard-default-auto-grid").selectByAttribute("value", "2x2");
    await wait(150);
    await $(".wizard-notify-mode").selectByAttribute("value", "always");
    await wait(300);

    // Verify those persisted to disk (the wizard writes through immediately).
    let settings = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    expect(settings.default_model, "wizard step 4: model persists").to.equal("sonnet");
    expect(settings.default_auto_grid, "wizard step 4: auto-grid persists").to.equal("2x2");
    expect(settings.notify_mode, "wizard step 4: notify mode persists").to.equal("always");

    await $(".wizard-next").click();
    await wait(200);

    // Step 5: Persistence explainer (text only).
    expect(await $(".wizard-step-num").getText()).to.equal("5");
    await $(".wizard-next").click();
    await wait(200);

    // Step 6: Finish.
    expect(await $(".wizard-step-num").getText()).to.equal("6");
    expect(await $(".wizard-next").getText(), "step 6 button reads Finish").to.equal("Finish");
    await $(".wizard-next").click();
    await wait(600);
    expect(await $(".wizard-modal").isExisting(), "wizard closes after Finish").to.equal(false);

    settings = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    expect(settings.wizard_completed, "wizard_completed flag set after Finish").to.equal(true);

    // ============================================================
    // PHASE 2 — Tutorial (5 steps + viewport bounds at each)
    // ============================================================
    console.info("[smoke] Phase 2: tutorial");

    await waitForTutorialOpen();
    for (let step = 1; step <= 5; step++) {
      const tooltip = await $(".tutorial-tooltip");
      await tooltip.waitForExist({ timeout: 3000 });
      const rect = (await browser.execute(() => {
        const el = document.querySelector(".tutorial-tooltip") as HTMLElement | null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight };
      })) as { left: number; top: number; right: number; bottom: number; vw: number; vh: number } | null;
      expect(rect, `tutorial step ${step}: tooltip not in DOM`).to.not.be.null;
      expect(rect!.left, `step ${step}: tooltip left=${rect!.left} off-screen`).to.be.gte(0);
      expect(rect!.top, `step ${step}: tooltip top=${rect!.top} off-screen`).to.be.gte(0);
      expect(rect!.right, `step ${step}: tooltip right=${rect!.right} > vw=${rect!.vw}`).to.be.lte(rect!.vw);
      expect(rect!.bottom, `step ${step}: tooltip bottom=${rect!.bottom} > vh=${rect!.vh}`).to.be.lte(rect!.vh);
      await $(".tutorial-next").click();
      await wait(300);
    }
    expect(await $(".tutorial-tooltip").isExisting(), "tutorial closes after Finish").to.equal(false);

    settings = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    expect(settings.tutorial_completed, "tutorial_completed flag set after Finish").to.equal(true);

    // ============================================================
    // PHASE 3 — App ready, version footer present
    // ============================================================
    console.info("[smoke] Phase 3: app ready + version footer");

    await waitForAppReady();

    await $("#settings").click();
    await $(".modal.settings-modal").waitForExist({ timeout: 5000 });
    const footerText = await $("#version-footer").getText();
    expect(footerText, "Settings footer shows version + sha + date").to.match(
      /claude-multiplex v\d+\.\d+\.\d+\s+\(.+\s+\/\s+\d{4}-\d{2}-\d{2}\)/,
    );
    await $(".modal.settings-modal button.cancel").click();
    await wait(200);

    // ============================================================
    // PHASE 4 — Repos panel: starter folder + filter + sub-folder + hover btns
    // ============================================================
    console.info("[smoke] Phase 4: repos panel");

    await $("#repos-tree .repo-row").waitForExist({ timeout: 3000 });

    // Search filter narrows + clears. The panel does treeContainer.innerHTML=""
    // on every input event, so any cached element refs become stale; do the
    // filter dance first, then re-find after it settles.
    const searchInput = await $("#repos-search");
    await searchInput.setValue("Windows");
    await wait(300);
    expect(await $$("#repos-tree .repo-row").length, "search filter keeps Windows row").to.be.greaterThan(0);
    // Clear by direct DOM (setValue("") doesn't fire input event reliably).
    await browser.execute(() => {
      const el = document.getElementById("repos-search") as HTMLInputElement | null;
      if (el) {
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await wait(300);

    // Re-find AFTER filter operations re-rendered the tree.
    const reposRow = await $("#repos-tree .repo-row");
    await reposRow.waitForExist({ timeout: 3000 });

    // Hover affordances on the repo row.
    expect(await reposRow.$(".open-explorer-btn").isExisting(), "↗ button on repo row").to.equal(true);
    expect(await reposRow.$(".open-terminal-btn").isExisting(), "⌨ button on repo row").to.equal(true);

    // Expand sub-folders. toggleExpand appends .children without re-rendering
    // the row itself, so `reposRow` stays valid for Phase 5.
    await reposRow.$(".row-chevron").click();
    await wait(500);
    expect(await $$("#repos-tree .dir-row").length, "sub-folders rendered after expand").to.be.greaterThan(0);

    // Hover affordances on sub-folder row (no remove-btn).
    const firstDirRow = (await $$("#repos-tree .dir-row"))[0];
    expect(await firstDirRow.$(".open-explorer-btn").isExisting(), "↗ on dir row").to.equal(true);
    expect(await firstDirRow.$(".open-terminal-btn").isExisting(), "⌨ on dir row").to.equal(true);
    expect(await firstDirRow.$(".remove-btn").isExisting(), "no − on dir row").to.equal(false);

    // ============================================================
    // PHASE 5 — Spawn from repo panel; verify wizard defaults applied
    // ============================================================
    console.info("[smoke] Phase 5: spawn from repo panel");

    // Collapse sub-folders first so the click target is the repo row header.
    await reposRow.$(".row-chevron").click();
    await wait(200);

    await reposRow.$(".repo-row-header").click();
    await wait(150);
    expect(await $("#repos-new-session").isEnabled(), "+ New Session enables on selection").to.equal(true);
    await $("#repos-new-session").click();
    await wait(1500);

    expect((await $$("#panes .pane")).length, "one pane after first spawn").to.equal(1);
    expect((await $$(".session-row")).length, "one row after first spawn").to.equal(1);

    // Spawn args carry the wizard's step-4 settings (model=sonnet) + ping args.
    const lastSpawn = (await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      return await w.__TAURI_INTERNALS__.invoke("_last_spawn_args_for_test");
    })) as { cmd: string; args: string[]; cwd: string } | null;
    expect(lastSpawn, "spawn recorder captured the spawn").to.not.be.null;
    expect(lastSpawn!.cmd).to.equal("cmd.exe");
    expect(lastSpawn!.cwd, "cwd is the selected repo path").to.match(/[Ww]indows/);
    expect(lastSpawn!.args, "spawn includes --model").to.include("--model");
    const modelIdx = lastSpawn!.args.indexOf("--model");
    expect(lastSpawn!.args[modelIdx + 1], "model arg value").to.equal("sonnet");
    expect(lastSpawn!.args, "spawn includes ping").to.include("ping");

    // ============================================================
    // PHASE 6 — Second session via New Session modal
    // ============================================================
    console.info("[smoke] Phase 6: multi-session");

    await $("#sessions-new-session").click();
    const newSessionModal = await $(".modal.new-session-modal");
    await newSessionModal.waitForExist({ timeout: 5000 });
    await newSessionModal.$("[data-field='cwd']").setValue("C:\\Windows\\System32");
    await newSessionModal.$("button.primary").click();
    await wait(1500);

    expect((await $$(".session-row")).length, "two rows after second spawn").to.equal(2);
    expect((await $$("#panes .pane")).length, "two panes after second spawn").to.equal(2);

    // ============================================================
    // PHASE 7 — Layout mode switch
    // ============================================================
    console.info("[smoke] Phase 7: layout switch");

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);
    expect(await $("#panes").getAttribute("class"), "grid-2x2 class after Fixed 2×2").to.match(/grid-2x2/);
    await $("#layout-mode").selectByAttribute("value", "auto");
    await wait(500);

    // ============================================================
    // PHASE 8 — Hide pane (−), restore via sidebar click
    // ============================================================
    console.info("[smoke] Phase 8: hide + restore");

    const panesBefore = await $$("#panes .pane");
    const rowsBefore = await $$(".session-row");
    const firstRowId = await rowsBefore[0].getAttribute("data-session-id");
    await panesBefore[0].$(".remove-btn").click();
    await wait(600);

    expect((await $$("#panes .pane")).length, "one pane after hide").to.equal(1);
    const hiddenRow = await $(`.session-row[data-session-id="${firstRowId}"]`);
    expect(await hiddenRow.getAttribute("class"), "hidden row dims via hidden-from-grid").to.include("hidden-from-grid");

    // Click row to restore.
    await hiddenRow.click();
    await wait(800);
    expect((await $$("#panes .pane")).length, "two panes after restore").to.equal(2);
    expect(await hiddenRow.getAttribute("class"), "restored row no longer dimmed").to.not.include("hidden-from-grid");

    // ============================================================
    // PHASE 9 — Sidebar collapse toggle
    // ============================================================
    console.info("[smoke] Phase 9: sidebar collapse");

    const sidebar = await $("#sidebar");
    expect(await sidebar.getAttribute("class"), "sidebar starts expanded").to.not.match(/\bcollapsed\b/);
    await $("#sidebar-toggle").click();
    await wait(400);
    expect(await sidebar.getAttribute("class"), "sidebar collapses").to.match(/\bcollapsed\b/);
    await $("#sidebar-toggle").click();
    await wait(400);
    expect(await sidebar.getAttribute("class"), "sidebar restores").to.not.match(/\bcollapsed\b/);

    // ============================================================
    // PHASE 10 — Settings → Run tutorial (re-runner from Settings)
    // ============================================================
    console.info("[smoke] Phase 10: Settings → Run tutorial");

    await $("#settings").click();
    await $(".modal.settings-modal").waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await $("#run-tutorial-btn").click();
    await wait(600);

    expect(await $(".tutorial-tooltip").isExisting(), "tutorial reopens from Settings").to.equal(true);
    await browser.execute(() => { window.confirm = () => true; });
    await $(".tutorial-skip").click();
    await wait(400);
    expect(await $(".tutorial-tooltip").isExisting(), "tutorial closes after Skip").to.equal(false);

    // ============================================================
    // PHASE 11 — Settings → Run wizard (re-runner from Settings)
    // ============================================================
    console.info("[smoke] Phase 11: Settings → Run wizard");

    await $("#settings").click();
    await $(".modal.settings-modal").waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await $("#run-wizard-btn").click();
    await wait(600);

    expect(await $(".wizard-modal").isExisting(), "wizard reopens from Settings").to.equal(true);
    await browser.execute(() => { window.confirm = () => true; });
    await $(".wizard-cancel").click();
    await wait(400);
    expect(await $(".wizard-modal").isExisting(), "wizard closes after Cancel").to.equal(false);

    // ============================================================
    // PHASE 12 — Cold-start simulation: sessions become resumable
    // ============================================================
    console.info("[smoke] Phase 12: resume after cold-start");

    // reset_session_state_for_test kills live PTYs, clears the in-memory
    // Store, then re-hydrates from disk — equivalent to an app restart.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("reset_session_state_for_test");
    });
    await browser.refresh();
    await waitForAppReady();
    await wait(1000);

    const resumableRows = await $$(".session-row");
    expect(resumableRows.length, "two persisted sessions hydrate as rows").to.equal(2);
    for (const row of resumableRows) {
      expect(await row.getAttribute("class"), "row is resumable after cold-start").to.include("resumable");
    }
    expect(
      await $("#panes .pane.resumable").isExisting(),
      "first pane rendered as Resumable placeholder",
    ).to.equal(true);

    // Click first resumable row → click upgrades to live.
    await resumableRows[0].click();
    await wait(2000);

    const upgradedRows = await $$(".session-row");
    const firstAfterResume = await upgradedRows[0].getAttribute("class");
    expect(firstAfterResume, "row no longer marked resumable after click").to.not.include("resumable");

    // ============================================================
    // PHASE 13 — Close session via row × button
    // ============================================================
    console.info("[smoke] Phase 13: close session via × button");

    const rowsBeforeClose: number = await $$(".session-row").length;
    const firstRow = (await $$(".session-row"))[0];
    await firstRow.$(".row-close").click();
    await wait(3500); // closed→fade animation completes after ~3s
    const rowsAfterClose: number = await $$(".session-row").length;
    expect(rowsAfterClose, "row count decreases after × close").to.be.lessThan(rowsBeforeClose);

    console.info("[smoke] all phases passed");
  });
});
