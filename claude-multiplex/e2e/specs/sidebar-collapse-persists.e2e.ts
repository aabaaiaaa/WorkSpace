import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — sidebar collapse state persists across reload", () => {
  it("collapsing then refreshing keeps the sidebar collapsed", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    await waitForAppReady();
    await wait(400);

    const sidebar = await $("#sidebar");
    expect(await sidebar.getAttribute("class")).to.not.match(/collapsed/);

    await $("#sidebar-toggle").click();
    await wait(400); // debounce window for the layout-state write

    expect(await sidebar.getAttribute("class")).to.match(/collapsed/);

    await browser.refresh();
    await waitForAppReady();
    await wait(400);

    const sidebar2 = await $("#sidebar");
    expect(await sidebar2.getAttribute("class")).to.match(/collapsed/);
  });
});
