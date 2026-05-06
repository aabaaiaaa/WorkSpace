import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

// Plan 8 smoke bug 3: page-indicator flash never appeared because rerender
// wiped #panes.innerHTML before the CSS animation could play. Fix attaches
// the indicator to #panes-wrap (parent) so it survives rerender.
describe("Plan 8 — page-indicator survives rerender on chevron click", () => {
  it("indicator element is a child of #panes-wrap after clicking prev chevron", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    // Spawn 10 sessions in Auto (cap 9 → 2 pages, currently on page 2).
    for (let i = 0; i < 10; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    const prev = await $("#panes-wrap .page-chevron.prev");
    await prev.click();

    const ind = await $("#panes-wrap > .page-indicator");
    expect(await ind.isExisting()).to.equal(true, "page-indicator should be a child of #panes-wrap");
  });
});
