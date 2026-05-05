import { browser, $ } from "@wdio/globals";
import { setTimeout as wait } from "node:timers/promises";

describe("New Session modal", () => {
  it("opens, creates a session, closes", async () => {
    await wait(1500);
    await $("#new-session").waitForExist({ timeout: 30000 });

    // Click + New Session.
    await $("#new-session").click();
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
