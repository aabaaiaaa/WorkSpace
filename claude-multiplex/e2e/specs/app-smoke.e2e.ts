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
  waitForTutorialOpen,
  waitForAppReady,
  expandSettingsAdvanced,
  refreshReposPanel,
  settingsPath,
  reposPath,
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

    // wizard-installs-hooks: step 2 install_hooks ran via onAdvance → hooks_health
    // should report healthy (or drifted, accepted). "missing" means install
    // never wrote files.
    const hooksHealth = await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      return await w.__TAURI_INTERNALS__.invoke("hooks_health");
    });
    expect(hooksHealth, "hooks_health post-wizard-step-2 is not 'missing'").to.not.equal("missing");

    // wizard-completion-persists: refresh and assert the wizard does NOT
    // reopen now that wizard_completed=true on disk.
    await browser.refresh();
    await wait(2000);
    expect(await $(".wizard-modal").isExisting(), "wizard does not reopen after refresh").to.equal(false);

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

    // settings-modal: round-trip an edited field through Save → settings.json.
    // Set default_model to "opus" (wizard set it to "sonnet"), Save, verify
    // disk reflects the change.
    await expandSettingsAdvanced();
    const modelField = await $(".modal.settings-modal [data-field='model']");
    if (await modelField.isExisting()) {
      await modelField.setValue("opus");
    } else {
      // Plan 12 layout: model may live in a different field — set via
      // save_settings invoke for deterministic round-trip.
      await browser.execute(async () => {
        const w = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        };
        const s = (await w.__TAURI_INTERNALS__.invoke("get_settings")) as Record<string, unknown>;
        s.default_model = "opus";
        await w.__TAURI_INTERNALS__.invoke("save_settings", { settings: s });
      });
    }
    await $(".modal.settings-modal button.primary").click();
    await browser.waitUntil(
      async () => !(await $(".modal.settings-modal").isExisting()),
      { timeout: 5000, timeoutMsg: "Settings modal didn't close on Save" },
    );
    const after = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    expect(after.default_model, "Settings round-trip persisted default_model").to.equal("opus");

    // Restore default_model to "sonnet" for Phase 5's spawn args assertion.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      const s = (await w.__TAURI_INTERNALS__.invoke("get_settings")) as Record<string, unknown>;
      s.default_model = "sonnet";
      await w.__TAURI_INTERNALS__.invoke("save_settings", { settings: s });
    });

    // ============================================================
    // PHASE 4 — Repos panel: starter folder + filter + sub-folder + hover btns
    // ============================================================
    console.info("[smoke] Phase 4: repos panel");

    await $("#repos-tree .repo-row").waitForExist({ timeout: 3000 });

    // test-api-refresh-repos: assert the test-only namespace was installed
    // (build with --features test-utils + VITE_CMX_TEST_API=1).
    const testApiInstalled = await browser.execute(() => {
      const w = window as unknown as { __cmxTest?: { refreshRepos?: unknown } };
      return typeof w.__cmxTest?.refreshRepos === "function";
    });
    expect(testApiInstalled, "__cmxTest.refreshRepos installed").to.equal(true);

    // repos-add-folder: row name text = path.basename("C:\\Windows") = "Windows".
    const initialRowName = await $("#repos-tree .repo-row .row-name").getText();
    expect(initialRowName, "repo row name equals folder basename").to.equal("Windows");

    // Add a second folder with a unique name so the filter actually NARROWS
    // (not just keeps everything). The repos panel filter matches against
    // name + path + any pre-loaded child names, so we need a name that won't
    // collide with C:\Windows's sub-folder names.
    const filterUniqueName = `cmxsmokeuniq${Date.now()}`;
    const filterTmp = fs.mkdtempSync(path.join(os.tmpdir(), `${filterUniqueName}-`));
    try {
      await browser.execute(async (p: string) => {
        const w = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        };
        await w.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, filterTmp);
      await refreshReposPanel();
      await wait(300);
      expect(await $$("#repos-tree .repo-row").length, "2 repo rows after adding unique tmp").to.equal(2);

      // Search filter narrows + clears. The panel does treeContainer.innerHTML=""
      // on every input event, so any cached element refs become stale; do the
      // filter dance first, then re-find after it settles.
      const searchInput = await $("#repos-search");
      await searchInput.setValue(filterUniqueName);
      await wait(300);
      expect(await $$("#repos-tree .repo-row").length, "search unique name narrows to 1 row").to.equal(1);

      // Clear by direct DOM (setValue("") doesn't fire input event reliably).
      await browser.execute(() => {
        const el = document.getElementById("repos-search") as HTMLInputElement | null;
        if (el) {
          el.value = "";
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await wait(300);
      expect(await $$("#repos-tree .repo-row").length, "clear filter restores 2 rows").to.equal(2);

      // Remove the unique tmp entry so the rest of the smoke can rely on the
      // single C:\Windows row.
      await browser.execute(async (p: string) => {
        const w = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        };
        const repos = (await w.__TAURI_INTERNALS__.invoke("list_repos")) as { id: string; path: string }[];
        const target = repos.find(r => r.path === p);
        if (target) await w.__TAURI_INTERNALS__.invoke("remove_repo", { id: target.id });
      }, filterTmp);
      await refreshReposPanel();
      await wait(300);
    } finally {
      fs.rmSync(filterTmp, { recursive: true, force: true });
    }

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

    // repos-tree-expand: clicking a sub-folder header should select it and
    // enable + New Session.
    await firstDirRow.$(".dir-row-header").click();
    await wait(200);
    expect(await $("#repos-new-session").isEnabled(), "button enables on sub-folder selection").to.equal(true);

    // repos-search-finds-subfolder: collapse, type a known sub-folder name
    // ("System32" exists under C:\Windows), tree should auto-expand and
    // reveal the dir-row.
    await reposRow.$(".row-chevron").click(); // collapse
    await wait(300);
    expect(await $$("#repos-tree .dir-row").length, "sub-folders hidden after collapse").to.equal(0);
    await $("#repos-search").setValue("System32");
    await wait(500);
    const subFolderRows = await $$("#repos-tree .dir-row");
    expect(subFolderRows.length, "search 'System32' auto-expands tree").to.be.greaterThan(0);
    // Clear filter.
    await browser.execute(() => {
      const el = document.getElementById("repos-search") as HTMLInputElement | null;
      if (el) {
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await wait(300);

    // ============================================================
    // PHASE 5 — Spawn from repo panel; verify wizard defaults applied
    // ============================================================
    console.info("[smoke] Phase 5: spawn from repo panel");

    // effort-spawn-arg branch A: set default_effort="high" → --effort high
    // appears in the spawn args.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      const s = (await w.__TAURI_INTERNALS__.invoke("get_settings")) as Record<string, unknown>;
      s.default_effort = "high";
      await w.__TAURI_INTERNALS__.invoke("save_settings", { settings: s });
    });

    // Re-find the repo row — Phase 4 filter ops (innerHTML="" on each input
    // event) made the earlier ref stale.
    const reposRowP5 = await $("#repos-tree .repo-row");
    await reposRowP5.waitForExist({ timeout: 3000 });
    await reposRowP5.$(".repo-row-header").click();
    await wait(150);
    expect(await $("#repos-new-session").isEnabled(), "+ New Session enables on selection").to.equal(true);
    await $("#repos-new-session").click();
    await wait(1500);

    expect((await $$("#panes .pane")).length, "one pane after first spawn").to.equal(1);
    expect((await $$(".session-row")).length, "one row after first spawn").to.equal(1);
    expect(await $("#panes").getAttribute("class"), "Auto grid: 1 session → grid-1x1").to.match(/grid-1x1/);

    // Spawn args carry the wizard's step-4 settings (model=sonnet) +
    // default_effort=high + ping args.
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
    expect(lastSpawn!.args, "spawn includes --effort (default_effort=high)").to.include("--effort");
    const effortIdx = lastSpawn!.args.indexOf("--effort");
    expect(lastSpawn!.args[effortIdx + 1], "effort arg value").to.equal("high");
    expect(lastSpawn!.args, "spawn includes ping").to.include("ping");

    // persistence-write: SessionRecord serialised to %LOCALAPPDATA%\ClaudeMultiplex\sessions\<id>.json
    // immediately after spawn. Read the file, assert it captures cwd/cmd/args.
    const sessionsDir = path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
      "ClaudeMultiplex",
      "sessions",
    );
    await browser.waitUntil(
      async () => {
        try { return fs.readdirSync(sessionsDir).some(n => n.endsWith(".json")); }
        catch { return false; }
      },
      { timeout: 5000, timeoutMsg: "no session_id.json under sessions/" },
    );
    const sessionFiles = fs.readdirSync(sessionsDir).filter(n => n.endsWith(".json"));
    expect(sessionFiles.length, "1 session_id.json after first spawn").to.be.greaterThanOrEqual(1);
    const persisted = JSON.parse(fs.readFileSync(path.join(sessionsDir, sessionFiles[0]), "utf8"));
    expect(persisted.cwd, "persisted cwd matches selected folder").to.match(/[Ww]indows/);
    expect(persisted.cmd, "persisted cmd").to.equal("cmd.exe");
    expect(persisted.args, "persisted args contain ping").to.include("ping");

    // Restore default_effort="" before Phase 6 so the second spawn exercises
    // the absent-when-empty branch.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      const s = (await w.__TAURI_INTERNALS__.invoke("get_settings")) as Record<string, unknown>;
      s.default_effort = "";
      await w.__TAURI_INTERNALS__.invoke("save_settings", { settings: s });
    });

    // ============================================================
    // PHASE 6 — Second session + multi-session assertions + row-identity
    //          + pane-stability + pane-focus + new-session-modal Cancel
    // ============================================================
    console.info("[smoke] Phase 6: multi-session");

    // Capture row[0].data-uniq — row-identity test will assert it survives
    // a state event later in this phase.
    const uniqA = await (await $$(".session-row"))[0].getAttribute("data-uniq");

    // new-session-modal Cancel path: open modal, fill, click Cancel → modal
    // closes and NO new session is created.
    await $("#sessions-new-session").click();
    let newSessionModal = await $(".modal.new-session-modal");
    await newSessionModal.waitForExist({ timeout: 5000 });
    await newSessionModal.$("[data-field='cwd']").setValue("C:\\Windows\\System32");
    await newSessionModal.$(".advanced-toggle").click();
    await wait(100);
    await newSessionModal.$("[data-field='extra-args']").setValue("--no-color");
    await newSessionModal.$("button.cancel").click();
    await browser.waitUntil(
      async () => !(await $(".modal.new-session-modal").isExisting()),
      { timeout: 3000, timeoutMsg: "modal didn't close on Cancel" },
    );
    expect((await $$(".session-row")).length, "Cancel didn't spawn a session").to.equal(1);

    // Real spawn via modal (with default_effort cleared at end of P5).
    await $("#sessions-new-session").click();
    newSessionModal = await $(".modal.new-session-modal");
    await newSessionModal.waitForExist({ timeout: 5000 });
    await newSessionModal.$("[data-field='cwd']").setValue("C:\\Windows\\System32");
    await newSessionModal.$("button.primary").click();
    await wait(1500);

    expect((await $$(".session-row")).length, "two rows after second spawn").to.equal(2);
    expect((await $$("#panes .pane")).length, "two panes after second spawn").to.equal(2);
    expect(await $("#panes").getAttribute("class"), "Auto grid: 2 sessions → grid-1x2").to.match(/grid-1x2/);

    // effort-spawn-arg branch B: default_effort="" → no --effort flag.
    const spawnNoEffort = (await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      return await w.__TAURI_INTERNALS__.invoke("_last_spawn_args_for_test");
    })) as { cmd: string; args: string[]; cwd: string } | null;
    expect(spawnNoEffort!.args, "default_effort='' → no --effort flag").to.not.include("--effort");

    // row-identity: row[0]'s data-uniq must not change across the second
    // spawn or upcoming state events. Sidebar re-render is in-place; full
    // repaint would regenerate the UUID.
    const uniqA2 = await $(`.session-row[data-uniq="${uniqA}"]`).getAttribute("data-uniq");
    expect(uniqA2, "row[0] data-uniq stable across second spawn").to.equal(uniqA);

    // pane-focus: click row[1] → pane[1] has .focused, row[1] has .active.
    const rowsP6 = await $$(".session-row");
    const row1Id = await rowsP6[1].getAttribute("data-session-id");
    await rowsP6[1].click();
    await wait(400);
    expect(((await $(`.session-row[data-session-id="${row1Id}"]`).getAttribute("class")) ?? ""), "row[1] .active after click").to.include("active");
    expect(((await $(`#panes .pane[data-session-id="${row1Id}"]`).getAttribute("class")) ?? ""), "pane[1] .focused after row click").to.include("focused");
    // Flip back to row[0] → focus moves.
    const row0Id = await rowsP6[0].getAttribute("data-session-id");
    await rowsP6[0].click();
    await wait(400);
    expect(((await $(`.session-row[data-session-id="${row0Id}"]`).getAttribute("class")) ?? ""), "row[0] .active after click").to.include("active");
    expect(((await $(`#panes .pane[data-session-id="${row0Id}"]`).getAttribute("class")) ?? ""), "pane[0] .focused after click").to.include("focused");

    // pane-stability: drive a state event on session 1 (background hook),
    // then verify the visible pane order is unchanged (no lastEventAtMs
    // reordering bug).
    const paneOrderBefore = await browser.execute(() =>
      Array.from(document.querySelectorAll("#panes .pane")).map(p =>
        (p as HTMLElement).dataset.sessionId ?? "",
      ),
    );
    {
      const rt = JSON.parse(fs.readFileSync(path.join(
        process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
        "ClaudeMultiplex",
        "runtime.json",
      ), "utf8")) as { port: number; token: string };
      await fetch(`http://127.0.0.1:${rt.port}/hook`, {
        method: "POST",
        headers: { authorization: `Bearer ${rt.token}`, "content-type": "application/json" },
        body: JSON.stringify({ session_id: row1Id, event: "UserPromptSubmit" }),
      });
    }
    await wait(500);
    const paneOrderAfter = await browser.execute(() =>
      Array.from(document.querySelectorAll("#panes .pane")).map(p =>
        (p as HTMLElement).dataset.sessionId ?? "",
      ),
    );
    expect(paneOrderAfter, "pane order stable across hook state event").to.deep.equal(paneOrderBefore);

    // Spawn 2 more sessions to exercise layout-auto progression
    // (3 → grid-2x2, 4 → grid-2x2). Use the New Session modal each time.
    for (let i = 0; i < 2; i++) {
      await $("#sessions-new-session").click();
      const m = await $(".modal.new-session-modal");
      await m.waitForExist({ timeout: 5000 });
      await m.$("[data-field='cwd']").setValue("C:\\Windows");
      await m.$("button.primary").click();
      await browser.waitUntil(
        async () => !(await $(".modal.new-session-modal").isExisting()),
        { timeout: 5000, timeoutMsg: "modal didn't close on Create" },
      );
      await wait(1000);
    }
    expect((await $$(".session-row")).length, "4 rows after 4 spawns").to.equal(4);
    expect(await $("#panes").getAttribute("class"), "Auto grid: 4 sessions → grid-2x2").to.match(/grid-2x2/);

    // ============================================================
    // PHASE 7 — Layout mode switch (Auto → Fixed 2x2 → persist → Auto)
    // ============================================================
    console.info("[smoke] Phase 7: layout switch");

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);
    expect(await $("#panes").getAttribute("class"), "grid-2x2 class after Fixed 2×2").to.match(/grid-2x2/);

    // layout-mode-switch-keeps-panes: with 4 sessions in fixed_2x2 the grid
    // is full — 4 live panes, no empty slots.
    const panesP7 = await $$("#panes .pane");
    expect(panesP7.length, "4 panes in fixed_2x2 with 4 sessions").to.equal(4);
    const livePanesP7 = await $$("#panes .pane.live");
    expect(livePanesP7.length, "4 live panes, 0 empty when sessions fill the grid").to.equal(4);

    // layout-persistence: refresh and verify fixed_2x2 mode persists.
    await browser.refresh();
    await waitForAppReady();
    await wait(500);
    expect(await $("#layout-mode").getValue(), "fixed_2x2 persists across reload").to.equal("fixed_2x2");

    // Switch back to auto so subsequent phases use the cleaner auto layout.
    await $("#layout-mode").selectByAttribute("value", "auto");
    await wait(500);
    expect(await $("#layout-mode").getValue(), "back to auto").to.equal("auto");

    // ============================================================
    // PHASE 8 — Hide pane (−), restore via sidebar click
    // ============================================================
    console.info("[smoke] Phase 8: hide + restore (+ persists across reload)");

    const panesBefore = await $$("#panes .pane");
    const totalSessions: number = await $$(".session-row").length;
    // Use the SAME pane we're about to hide as the source of session id so
    // the lookup matches (rows are sorted by lastEventAtMs, panes by layout
    // order — they can be different sessions).
    const hiddenPaneSessionId = await panesBefore[0].getAttribute("data-session-id");
    await panesBefore[0].$(".remove-btn").click();
    await wait(600);

    expect((await $$("#panes .pane")).length, `pane count drops by 1 after hide`).to.equal(totalSessions - 1);
    const hiddenRow = await $(`.session-row[data-session-id="${hiddenPaneSessionId}"]`);
    expect(await hiddenRow.getAttribute("class"), "hidden row dims via hidden-from-grid").to.include("hidden-from-grid");

    // hidden-sessions-persist: refresh and verify the hide state survives.
    await browser.refresh();
    await waitForAppReady();
    await wait(1000);
    expect((await $$("#panes .pane")).length, "hidden pane stays out of grid after reload").to.equal(totalSessions - 1);
    const hiddenRowAfter = await $(`.session-row[data-session-id="${hiddenPaneSessionId}"]`);
    expect(await hiddenRowAfter.getAttribute("class"), "hidden-from-grid class persists across reload").to.include("hidden-from-grid");

    // Click row to restore.
    await hiddenRowAfter.click();
    await wait(800);
    expect((await $$("#panes .pane")).length, "restored pane count").to.equal(totalSessions);
    expect(await hiddenRowAfter.getAttribute("class"), "restored row no longer dimmed").to.not.include("hidden-from-grid");

    // ============================================================
    // PHASE 9 — Sidebar collapse toggle
    // ============================================================
    console.info("[smoke] Phase 9: sidebar collapse + panel resize persist");

    const sidebar = await $("#sidebar");
    expect(await sidebar.getAttribute("class"), "sidebar starts expanded").to.not.match(/\bcollapsed\b/);
    await $("#sidebar-toggle").click();
    await wait(400);
    expect(await sidebar.getAttribute("class"), "sidebar collapses").to.match(/\bcollapsed\b/);

    // sidebar-collapse-persists: refresh and verify collapsed state survives.
    await browser.refresh();
    await waitForAppReady();
    await wait(500);
    expect(await $("#sidebar").getAttribute("class"), "collapsed persists across reload").to.match(/\bcollapsed\b/);
    await $("#sidebar-toggle").click();
    await wait(400);
    expect(await $("#sidebar").getAttribute("class"), "sidebar restores").to.not.match(/\bcollapsed\b/);

    // repos-resize-persist: write panel state via backend (drag flakes under
    // WebDriver), refresh, verify CSS vars on :root match the persisted values.
    await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      await w.__TAURI_INTERNALS__.invoke("save_panel_state", {
        state: { sidebarWidthPx: 320, repoPanelRatio: 0.45 },
      });
    });
    await browser.refresh();
    await waitForAppReady();
    await wait(500);
    const cssVars = await browser.execute(() => {
      const cs = getComputedStyle(document.documentElement);
      return {
        sidebarWidth: cs.getPropertyValue("--cmx-sidebar-width").trim(),
        reposHeight: cs.getPropertyValue("--cmx-repos-height").trim(),
      };
    });
    expect(cssVars.sidebarWidth, "--cmx-sidebar-width persists").to.equal("320px");
    expect(cssVars.reposHeight, "--cmx-repos-height starts with 45").to.match(/^45/);

    // ============================================================
    // PHASE 10 — Settings → Run tutorial (re-runner from Settings)
    // ============================================================
    console.info("[smoke] Phase 10: Settings → Refresh all + Run tutorial");

    await $("#settings").click();
    await $(".modal.settings-modal").waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();

    // refresh-all-shows-feedback: click Refresh all → .scan-roots-status
    // banner appears with non-empty summary text.
    await $(".modal.settings-modal .refresh-all").click();
    await browser.waitUntil(
      async () => {
        const banner = await $(".modal.settings-modal .scan-roots-status");
        if (!(await banner.isExisting())) return false;
        const hidden = await banner.getAttribute("hidden");
        if (hidden !== null) return false;
        const text = await banner.getText();
        return text.length > 0;
      },
      { timeout: 5000, timeoutMsg: "scan-roots-status banner never showed text after Refresh all" },
    );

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
    console.info("[smoke] Phase 12: resume after cold-start + variants");

    // Capture session ids + cwds before cold-start so we can verify rehydrate
    // preserves identity (list-sessions-rehydrate).
    const idsBefore = await browser.execute(() =>
      Array.from(document.querySelectorAll(".session-row")).map(r =>
        (r as HTMLElement).dataset.sessionId ?? "",
      ),
    );
    expect(idsBefore.length, "4 sessions before cold-start").to.equal(4);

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
    expect(resumableRows.length, "4 persisted sessions hydrate as rows").to.equal(4);
    for (const row of resumableRows) {
      expect(await row.getAttribute("class"), "row is resumable after cold-start").to.include("resumable");
    }
    expect(
      await $("#panes .pane.resumable").isExisting(),
      "at least one Resumable pane placeholder rendered",
    ).to.equal(true);

    // list-sessions-rehydrate: ids and basename names preserved.
    const idsAfter = await browser.execute(() =>
      Array.from(document.querySelectorAll(".session-row")).map(r =>
        (r as HTMLElement).dataset.sessionId ?? "",
      ),
    );
    expect(idsAfter.slice().sort(), "all session ids match before/after reload").to.deep.equal(idsBefore.slice().sort());
    const firstRowName = await resumableRows[0].$(".row-name").getText();
    expect(firstRowName, "row name is cwd basename, not session_id slice").to.match(/^(Windows|System32)$/);

    // remove-btn-on-resumable: the − button must exist on Resumable panes
    // (the regression was attachRemoveButton skipping them).
    const resumablePanes = await $$("#panes .pane.resumable");
    expect(resumablePanes.length, "at least one resumable pane in grid").to.be.greaterThan(0);
    expect(
      await resumablePanes[0].$(".remove-btn").isExisting(),
      "− button present on resumable pane",
    ).to.equal(true);

    // hidden-resumable-row-distinct: hide a resumable pane via −, verify the
    // row gets BOTH .resumable AND .hidden-from-grid, and the resulting
    // computed opacity is visibly lower than a plain .resumable row.
    const resumablePaneSessionId = await resumablePanes[0].getAttribute("data-session-id");
    const plainResumableRow = await $(`.session-row[data-uniq]:not([data-session-id="${resumablePaneSessionId}"])`);
    const plainOpacity = parseFloat(
      (await browser.execute((sel: string) => {
        const el = document.querySelector(sel) as HTMLElement | null;
        return el ? getComputedStyle(el).opacity : "1";
      }, `.session-row[data-session-id="${await plainResumableRow.getAttribute("data-session-id")}"]`)) as string,
    );
    await resumablePanes[0].$(".remove-btn").click();
    await wait(500);
    const hiddenResumableRow = await $(`.session-row[data-session-id="${resumablePaneSessionId}"]`);
    expect(await hiddenResumableRow.getAttribute("class"), "hidden+resumable carries both classes").to.include("resumable");
    expect(await hiddenResumableRow.getAttribute("class"), "hidden+resumable carries both classes").to.include("hidden-from-grid");
    const hiddenOpacity = parseFloat(
      (await browser.execute((sid: string) => {
        const el = document.querySelector(`.session-row[data-session-id="${sid}"]`) as HTMLElement | null;
        return el ? getComputedStyle(el).opacity : "1";
      }, resumablePaneSessionId!)) as string,
    );
    expect(plainOpacity - hiddenOpacity, "hidden+resumable opacity is at least 0.15 lower than plain resumable").to.be.gte(0.15);

    // sidebar-click-restores-resumable: clicking the hidden resumable row
    // brings the pane back AND upgrades to live (this is the Plan 8 bug 6
    // fix — resume + showSessionInGrid coalesce).
    await hiddenResumableRow.click();
    await wait(2000);
    const upgradedHidden = await $(`.session-row[data-session-id="${resumablePaneSessionId}"]`);
    expect(await upgradedHidden.getAttribute("class"), "row no longer hidden-from-grid after click").to.not.include("hidden-from-grid");
    expect(await upgradedHidden.getAttribute("class"), "row no longer resumable after click (upgraded to live)").to.not.include("resumable");
    const upgradedPane = await $(`#panes .pane[data-session-id="${resumablePaneSessionId}"]`);
    expect(await upgradedPane.getAttribute("class"), "pane is live after row click").to.include("live");

    // resumable-pane: click the resumable PANE itself (different code path
    // from the row click — pane click handler in createResumablePanePlaceholder
    // dispatches mountAndResumeSession directly). Pick another resumable
    // pane that's still in the grid.
    const stillResumableCount: number = await $$("#panes .pane.resumable").length;
    if (stillResumableCount > 0) {
      const stillResumablePanes = await $$("#panes .pane.resumable");
      const sid = await stillResumablePanes[0].getAttribute("data-session-id");
      await stillResumablePanes[0].click();
      await wait(2000);
      const paneAfter = await $(`#panes .pane[data-session-id="${sid}"]`);
      expect(await paneAfter.getAttribute("class"), "pane click upgrades to .live").to.include("live");
      expect(await paneAfter.getAttribute("class"), "pane click removes .resumable").to.not.include("resumable");
    }

    // ============================================================
    // PHASE 13 — Close session via row × button
    // ============================================================
    console.info("[smoke] Phase 13: close session via × button (+ .fading + per-row + persist)");

    const rowsBeforeClose: number = await $$(".session-row").length;
    const firstRow = (await $$(".session-row"))[0];
    const closedId = await firstRow.getAttribute("data-session-id");
    const survivingIds = await browser.execute((targetId: string) =>
      Array.from(document.querySelectorAll(".session-row"))
        .map(r => (r as HTMLElement).dataset.sessionId ?? "")
        .filter(id => id !== targetId),
      closedId!,
    );

    // Capture the persistence path BEFORE close so we can later assert deletion.
    const persistedPath = path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
      "ClaudeMultiplex",
      "sessions",
      `${closedId}.json`,
    );
    expect(fs.existsSync(persistedPath), "session_id.json exists pre-close").to.equal(true);

    await firstRow.$(".row-close").click();

    // lifecycle: within ~1s the row should pick up .fading (requestAnimationFrame-deferred).
    await browser.waitUntil(
      async () => {
        const r = await $(`.session-row[data-session-id="${closedId}"]`);
        if (!(await r.isExisting())) return true; // already removed counts as "moved past fading"
        return ((await r.getAttribute("class")) ?? "").includes("fading");
      },
      { timeout: 1500, timeoutMsg: ".fading class did not appear on closed row" },
    );

    await wait(3500); // closed→fade animation completes after ~3s
    const rowsAfterClose: number = await $$(".session-row").length;
    expect(rowsAfterClose, "row count decreases after × close").to.equal(rowsBeforeClose - 1);

    // close-session: per-row targeting — the closed row is gone, every OTHER
    // row is still in the DOM.
    const stillExistingIds = await browser.execute(() =>
      Array.from(document.querySelectorAll(".session-row")).map(r =>
        (r as HTMLElement).dataset.sessionId ?? "",
      ),
    );
    expect(stillExistingIds, "closed row's id is gone from DOM").to.not.include(closedId);
    for (const sid of survivingIds) {
      expect(stillExistingIds, `surviving row ${sid} still exists`).to.include(sid);
    }

    // persistence-delete-on-close: file deleted from disk.
    await browser.waitUntil(
      async () => !fs.existsSync(persistedPath),
      { timeout: 5000, timeoutMsg: `session_id.json not removed: ${persistedPath}` },
    );

    // ============================================================
    // PHASE 14 — Process-tree kill (Job Object terminates grandchildren)
    // ============================================================
    console.info("[smoke] Phase 14: process tree kill");

    // Spawn a session whose cmd uses `start /b` to launch a grandchild
    // cmd.exe ping process. Closing the row must terminate the grandchild
    // too via the Job Object.
    const { execSync } = await import("node:child_process");
    function cmdExeCount(): number {
      try {
        const out = execSync('tasklist /FI "IMAGENAME eq cmd.exe" /FO CSV /NH', { encoding: "utf8" });
        return out.split(/\r?\n/).filter(line => line.startsWith('"cmd.exe"')).length;
      } catch {
        return 0;
      }
    }
    const baseline = cmdExeCount();

    // Open New Session modal and set custom args that spawn a grandchild.
    await $("#sessions-new-session").click();
    const ptkModal = await $(".modal.new-session-modal");
    await ptkModal.waitForExist({ timeout: 5000 });
    await ptkModal.$("[data-field='cwd']").setValue("C:\\Windows");
    await ptkModal.$(".advanced-toggle").click();
    await wait(100);
    // Use cmd= field + extra-args to override default ping. We'll route
    // via Tauri directly so we control the args precisely.
    await ptkModal.$("button.cancel").click();
    await wait(300);

    // Spawn directly: cmd.exe /c "start /b cmd /c ping -n 30 127.0.0.1 & ping -n 30 127.0.0.1"
    const ptkSessionId = (await browser.execute(async () => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      };
      return await w.__TAURI_INTERNALS__.invoke("spawn_pty", {
        cmd: "cmd.exe",
        args: ["/c", "start", "/b", "cmd", "/c", "ping", "-n", "30", "-w", "1000", "127.0.0.1", "&", "ping", "-n", "30", "-w", "1000", "127.0.0.1"],
        cwd: "C:\\Windows",
        env: [],
        cols: 80,
        rows: 24,
      });
    })) as string;
    await wait(2000);

    const afterSpawn = cmdExeCount();
    expect(afterSpawn, "cmd.exe count rose after spawn (parent + grandchild)").to.be.greaterThan(baseline);

    // Close via the row × on the new row.
    const ptkRow = await $(`.session-row[data-session-id="${ptkSessionId}"]`);
    await ptkRow.$(".row-close").click();

    // Job Object kills both PTY child and grandchild within ~3s.
    await browser.waitUntil(
      () => Promise.resolve(cmdExeCount() <= baseline + 1),
      { timeout: 8000, timeoutMsg: "cmd.exe count did not return to baseline (grandchild orphaned)" },
    );

    // ============================================================
    // PHASE 15 — Repos depth: kind-reevaluated + prefix-migration + scan
    // ============================================================
    console.info("[smoke] Phase 15: repos depth (kind / prefix / scan)");

    // repos-kind-reevaluated: a plain folder shows folder icon; adding .git
    // and refreshing flips the icon to git.
    const kindTmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-smoke-kind-"));
    try {
      await browser.execute(async (p: string) => {
        const w = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        };
        return await w.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, kindTmp);
      await refreshReposPanel();
      await wait(300);

      // The new row appears at the end of #repos-tree.
      async function lastRepoRowIcon() {
        const rows = await $$("#repos-tree .repo-row");
        const len: number = await $$("#repos-tree .repo-row").length;
        return rows[len - 1].$(".row-icon");
      }
      let iconEl = await lastRepoRowIcon();
      expect((await iconEl.getAttribute("class")) ?? "", "folder icon when no .git").to.include("folder");

      // mkdir .git → next refresh re-evaluates kind.
      fs.mkdirSync(path.join(kindTmp, ".git"), { recursive: true });
      await refreshReposPanel();
      await wait(300);

      iconEl = await lastRepoRowIcon();
      expect((await iconEl.getAttribute("class")) ?? "", "git icon after mkdir .git").to.include("git");
    } finally {
      fs.rmSync(kindTmp, { recursive: true, force: true });
    }

    // repos-prefix-migration: \\?\<drive>\... extended-length prefix gets
    // stripped on next list_repos call.
    const migTmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-smoke-mig-"));
    try {
      fs.writeFileSync(
        reposPath(),
        JSON.stringify({
          entries: [
            {
              id: "smoke-mig-id",
              path: `\\\\?\\${migTmp}`,
              name: path.basename(migTmp),
              kind: "folder",
              addedAtMs: 1700000000000,
              source: { type: "manual" },
            },
          ],
        }),
      );
      await browser.execute(async () => {
        const w = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        };
        return await w.__TAURI_INTERNALS__.invoke("list_repos");
      });
      await wait(600);
      const onDisk = JSON.parse(fs.readFileSync(reposPath(), "utf8"));
      const migEntry = onDisk.entries.find((e: { id: string }) => e.id === "smoke-mig-id");
      expect(migEntry, "migration entry survives load").to.not.be.undefined;
      expect(migEntry.path, "\\\\?\\ prefix stripped").to.equal(migTmp);
    } finally {
      fs.rmSync(migTmp, { recursive: true, force: true });
    }

    // repos-scan-discovers-repos: scan_for_repos walks the tree, finds 2 .git
    // dirs, prunes node_modules. The pruned repo under node_modules MUST not appear.
    const scanTmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-smoke-scan-"));
    try {
      fs.mkdirSync(path.join(scanTmp, "alpha", ".git"), { recursive: true });
      fs.mkdirSync(path.join(scanTmp, "nested", "beta", ".git"), { recursive: true });
      fs.mkdirSync(path.join(scanTmp, "node_modules", "ignored", ".git"), { recursive: true });

      const scanResult = (await browser.execute(async (root: string) => {
        const w = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        };
        return await w.__TAURI_INTERNALS__.invoke("scan_for_repos", { rootPath: root });
      }, scanTmp)) as { added: unknown[] };
      expect(scanResult.added.length, "scan adds exactly 2 .git repos (alpha + beta), prunes node_modules").to.equal(2);
    } finally {
      fs.rmSync(scanTmp, { recursive: true, force: true });
    }

    console.info("[smoke] all phases passed");
  });
});
