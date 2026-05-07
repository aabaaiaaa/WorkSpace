import { browser, $ } from "@wdio/globals";
import { resetTestState, waitForAppReady } from "../helpers/spawn";

describe("New Session modal", () => {
  it("opens, fills fields, cancels cleanly", async () => {
    resetTestState();
    await waitForAppReady();

    // Click + New Session.
    await $("#sessions-new-session").click();
    const modal = await $(".modal.new-session-modal");
    await modal.waitForExist({ timeout: 5000 });

    // Fill cwd.
    const cwdInput = await modal.$("[data-field='cwd']");
    await cwdInput.setValue("C:\\Windows");

    // Open Advanced and add an arg.
    const advanced = await modal.$(".advanced-toggle");
    await advanced.click();
    const extraArgs = await modal.$("[data-field='extra-args']");
    await extraArgs.setValue("/c ping -n 60 -w 1000 127.0.0.1");

    // Press Cancel to verify close mechanic.
    await modal.$("button.cancel").click();
    await browser.waitUntil(
      async () => !(await $(".modal.new-session-modal").isExisting()),
      { timeout: 3000, timeoutMsg: "modal should close on Cancel" },
    );
  });
});
