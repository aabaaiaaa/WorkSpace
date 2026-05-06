import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

// Plan 8 smoke bug 4: switching layout mode (Auto → Fixed) showed an empty
// grid. setLayoutMode truncated assignments to one page's worth and didn't
// clamp currentPage. Fix preserves assignments + pads to a page boundary.
describe("Plan 8 — layout mode switch keeps existing panes visible", () => {
  it("Auto with 3 sessions → Fixed 2x2: 3 live panes + 1 empty slot", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    for (let i = 0; i < 3; i++) {
      await spawnSession("C:\\Windows");
      await wait(400);
    }

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);

    const panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4, "Fixed 2x2 should always render 4 slots");
    let live = 0;
    for (const p of panes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty") && !cls.includes("resumable")) live += 1;
    }
    expect(live).to.equal(3, "expected 3 live panes after Auto → Fixed 2x2 switch");
  });
});
