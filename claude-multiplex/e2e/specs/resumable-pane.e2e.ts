import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Resumable pane on hydrate", () => {
  it("pane appears as .resumable, then .live after click", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(1000);

    await browser.refresh();
    await waitForAppReady();

    let pane = await $("#panes .pane");
    await pane.waitForExist({ timeout: 5000 });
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
