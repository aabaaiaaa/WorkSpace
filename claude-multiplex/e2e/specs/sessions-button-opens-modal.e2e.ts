import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — Sessions panel + New Session opens the existing modal", () => {
  it("clicking the sessions panel button opens the New Session modal", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const sessionsBtn = await $("#sessions-new-session");
    expect(await sessionsBtn.isEnabled()).to.equal(true);
    await sessionsBtn.click();
    await wait(300);

    const modal = await $(".modal.new-session-modal");
    expect(await modal.isExisting()).to.equal(true);
  });
});
