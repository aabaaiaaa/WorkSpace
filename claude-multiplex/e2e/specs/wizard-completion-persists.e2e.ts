import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, waitForWizardOpen } from "../helpers/spawn";

void browser;

describe("Plan 11 — completing the wizard prevents reopen on next launch", () => {
  it("clicking through to Finish flags wizard_completed and survives reload", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [], suppressWizardAndTutorial: false });

    await waitForWizardOpen();

    // Force-found so step 2 doesn't block on detection.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: true });
    });

    // Walk through steps 1 → 6 (6 Next clicks: Welcome, Detect, Folders, Defaults, Persistence, Finish).
    for (let i = 0; i < 6; i++) {
      await browser.waitUntil(
        async () => !((await $(".wizard-next").getAttribute("disabled"))),
        { timeout: 5000 },
      );
      await $(".wizard-next").click();
      await wait(300);
    }

    // Wizard closes after Finish.
    await wait(400);
    expect(await $(".wizard-modal").isExisting()).to.equal(false);

    // Confirm wizard_completed is true.
    const settings = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("get_settings");
    }) as { wizard_completed: boolean };
    expect(settings.wizard_completed).to.equal(true);

    // Reload and confirm wizard does NOT reopen.
    await browser.refresh();
    await waitForAppReady();
    await wait(800);
    expect(await $(".wizard-modal").isExisting()).to.equal(false);

    // Cleanup the override.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: null });
    });
  });
});
