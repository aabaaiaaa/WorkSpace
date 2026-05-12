import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForWizardOpen, expandSettingsAdvanced } from "../helpers/spawn";

void browser;

describe("Plan 11 — Settings → Run setup wizard reopens after completion", () => {
  it("from completed state, clicking Run setup wizard from Settings shows the modal", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [], suppressWizardAndTutorial: false });

    // The wizard always auto-opens on first launch.
    await waitForWizardOpen();

    // Force-found so step 2 doesn't block.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: true });
    });

    // Walk all 6 steps to completion — this sets wizard_completed=true and closes the modal.
    for (let i = 0; i < 6; i++) {
      await browser.waitUntil(
        async () => !((await $(".wizard-next").getAttribute("disabled"))),
        { timeout: 5000 },
      );
      await $(".wizard-next").click();
      await wait(300);
    }

    await wait(400);
    // Modal is gone after Finish.
    expect(await $(".wizard-modal").isExisting()).to.equal(false);

    // Cleanup the detection override.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: null });
    });

    // Now open Settings via the gear button and reopen the wizard.
    // T29 moved the "Run setup wizard…" button inside the Advanced details.
    await $("#settings").click();
    await wait(400);
    await expandSettingsAdvanced();
    await $("#run-wizard-btn").click();
    await wait(600);

    expect(await $(".wizard-modal").isExisting()).to.equal(true);

    // Dismiss the wizard modal (click backdrop / cancel) to leave clean state.
    // Override window.confirm so cancel doesn't prompt.
    await browser.execute(() => {
      window.confirm = () => true;
    });
    await $(".wizard-cancel").click();
    await wait(300);
  });
});
