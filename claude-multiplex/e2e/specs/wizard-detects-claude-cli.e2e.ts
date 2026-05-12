import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForWizardOpen } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 2 detects claude CLI when present", () => {
  it("detection result drives the Next button and status text", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [], suppressWizardAndTutorial: false });

    await waitForWizardOpen();
    await wait(500);

    // The wizard auto-opens when wizard_completed is false.
    // Step 1 is welcome; click Next to advance to step 2.
    const next = await $(".wizard-next");
    await next.click();
    await wait(300);

    const status = await $(".wizard-detect-status");
    await status.waitForExist({ timeout: 5000 });
    await browser.waitUntil(
      async () => {
        const t = await status.getText();
        return t.includes("✅") || t.includes("❌");
      },
      { timeout: 5000 },
    );

    const found = (await status.getText()).includes("✅");
    const nextDisabled = await next.getAttribute("disabled");
    if (found) {
      expect(nextDisabled).to.be.null;
    } else {
      expect(nextDisabled).to.not.be.null;
    }
  });
});
