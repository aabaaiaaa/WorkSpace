import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Auto grid cap setting", () => {
  it("changing default_auto_grid to 2x2 causes 6 sessions to span 2 pages", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Open Settings, change Default Auto grid to 2x2, save.
    await $("#settings").click();
    const modal = await $(".modal.settings-modal");
    await modal.waitForExist({ timeout: 5000 });
    await modal.$("[data-field='auto-grid']").selectByAttribute("value", "2x2");
    await modal.$("button.primary").click();
    await browser.waitUntil(
      async () => !(await $(".modal.settings-modal").isExisting()),
      { timeout: 3000, timeoutMsg: "modal should close on Save" },
    );
    await wait(400);

    // Spawn 6 sessions in Auto mode.
    for (let i = 0; i < 6; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    // With cap 2x2 (4/page), 6 sessions = page 1 (4) + page 2 (2). Auto-jump put us on page 2.
    const panesContainer = await $("#panes");
    const cls = (await panesContainer.getAttribute("class")) ?? "";
    // Page 2 has 2 sessions → grid-1x2 (last page scaling under cap 2x2).
    expect(cls).to.include("grid-1x2");

    const visible = await $$("#panes .pane");
    expect(visible.length).to.equal(2);

    // Chevrons visible (pages > 1).
    const prev = await $("#panes-wrap .page-chevron.prev");
    expect((await prev.getAttribute("class")) ?? "").to.not.include("hidden");

    // Sidebar has all 6 sessions.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(6);
  });
});
