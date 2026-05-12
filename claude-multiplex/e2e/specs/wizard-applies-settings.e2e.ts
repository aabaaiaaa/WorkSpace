import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForWizardOpen } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 4 commits dropdown changes to settings.json", () => {
  it("changing notify mode at step 4 persists to backend", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [], suppressWizardAndTutorial: false });

    await waitForWizardOpen();

    // Force-found so step 2 doesn't block.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: true });
    });

    // Step 1 → 2.
    await $(".wizard-next").click();
    await wait(300);
    // Step 2: wait for detection to resolve.
    await browser.waitUntil(
      async () => !((await $(".wizard-next").getAttribute("disabled"))),
      { timeout: 5000 },
    );
    await $(".wizard-next").click();
    await wait(300);
    // Step 3 → 4.
    await $(".wizard-next").click();
    await wait(400);

    const notifySel = await $(".wizard-notify-mode");
    await notifySel.selectByAttribute("value", "always");
    await wait(400);

    const settings = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("get_settings");
    }) as { notify_mode: string };
    expect(settings.notify_mode).to.equal("always");

    // Cleanup the override.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: null });
    });
  });
});
