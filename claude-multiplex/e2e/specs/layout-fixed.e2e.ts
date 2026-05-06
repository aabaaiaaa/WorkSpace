import { $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Fixed layout auto-fills empty slots", () => {
  it("Fixed 2x2: spawn 4 → all slots filled; spawn 5th → not visible", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);

    for (let i = 0; i < 4; i++) {
      await spawnSession("C:\\Windows");
      await wait(500);
    }

    let panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4);
    const paneClasses: (string | null)[] = [];
    for (const p of panes) {
      paneClasses.push(await p.getAttribute("class"));
    }
    const emptyCount = paneClasses.filter(c => (c ?? "").includes("empty")).length;
    expect(emptyCount).to.equal(0);

    // 5th spawn: now lands on page 2 (Plan 8 pagination). Auto-jump puts us there.
    // Sidebar has 5 rows; current #panes shows 1 live + 3 empty (Fixed 2x2 = 4 slots/page).
    await spawnSession("C:\\Windows");
    await wait(500);
    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4);
    let liveCount = 0;
    for (const p of panes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty")) liveCount += 1;
    }
    expect(liveCount).to.equal(1);  // page 2 has just the 5th session
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(5);
  });
});
