import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

describe("Fixed-mode pagination (2x2 = 4/page)", () => {
  it("6 sessions across 2 pages; removing only session on page 2 collapses to 1 page", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Switch to Fixed 2x2 first.
    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(300);

    // Spawn 6 sessions; 4 land on page 1, then auto-jump to page 2 with sessions 5+6.
    for (let i = 0; i < 6; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    // We're now on page 2 (per auto-jump). Page 2 has 2 sessions; pane count = 4
    // (Fixed mode always shows slotsPerPage panes; the remaining 2 are .pane.empty).
    const allPanes = await $$("#panes .pane");
    expect(allPanes.length).to.equal(4);
    let livePanes = 0;
    for (const p of allPanes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty")) livePanes += 1;
    }
    expect(livePanes).to.equal(2);

    // Sidebar has 6 rows.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(6);

    // Remove both live panes on page 2 via the hover − button.
    for (let i = 0; i < 2; i++) {
      const livePane = await $("#panes .pane:not(.empty)");
      // moveTo to trigger hover so the remove-btn becomes interactable.
      await livePane.moveTo();
      const btn = await livePane.$(".remove-btn");
      await btn.click();
      await wait(300);
    }

    // After removing both, page 2 was fully empty → collapse → currentPage clamps to 1.
    // We should now be back on page 1 with 4 live panes.
    const afterPanes = await $$("#panes .pane");
    expect(afterPanes.length).to.equal(4);
    let liveAfter = 0;
    for (const p of afterPanes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty")) liveAfter += 1;
    }
    expect(liveAfter).to.equal(4);

    // Chevrons should now be hidden (only 1 page).
    const prev = await $("#panes-wrap .page-chevron.prev");
    expect((await prev.getAttribute("class")) ?? "").to.include("hidden");
  });
});
