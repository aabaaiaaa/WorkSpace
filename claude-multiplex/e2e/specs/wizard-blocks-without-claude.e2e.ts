import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForWizardOpen } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 2 blocks Next when claude CLI not detected", () => {
  after(async () => {
    // Clear the detection override so it doesn't leak into subsequent specs.
    try {
      await browser.execute(() => {
        // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
        return window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: null });
      });
    } catch { /* ignore — app may already be torn down */ }
  });

  it("Next is disabled when claude is missing; Re-check button shown", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [], suppressWizardAndTutorial: false });

    await waitForWizardOpen();
    await wait(500);

    // Force detection to return not-found via the in-process Tauri command.
    await browser.execute(() => {
      // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
      return window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: false });
    });

    const next = await $(".wizard-next");
    await next.click();
    await wait(300);

    const status = await $(".wizard-detect-status");
    await browser.waitUntil(
      async () => (await status.getText()).includes("❌"),
      { timeout: 5000 },
    );

    expect(await next.getAttribute("disabled")).to.not.be.null;
    expect(await $(".wizard-recheck").isDisplayed()).to.equal(true);
  });
});
