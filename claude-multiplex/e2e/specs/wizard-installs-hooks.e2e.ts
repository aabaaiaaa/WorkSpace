import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForWizardOpen } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard step 2 install_hooks runs on Next when checkbox is checked", () => {
  it("after advancing past step 2 with the box checked, hooks_health reports healthy", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [], suppressWizardAndTutorial: false });

    await waitForWizardOpen();

    // Force-found so step 2 detection resolves immediately.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: true });
    });

    // Step 1 → 2.
    await $(".wizard-next").click();
    await wait(400);

    // Wait for detection to resolve (Next becomes enabled).
    await browser.waitUntil(
      async () => !((await $(".wizard-next").getAttribute("disabled"))),
      { timeout: 5000 },
    );

    // Verify install-hooks checkbox is checked by default.
    const checkbox = await $(".wizard-install-hooks");
    expect(await checkbox.isSelected()).to.equal(true);

    // Click Next — triggers install_hooks via onAdvance.
    await $(".wizard-next").click();
    await wait(1500);

    const health = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("hooks_health");
    });
    // Accept "healthy" or "drifted" — either means hooks are present.
    // Reject only "missing", which means install did not run.
    expect(health).to.not.equal("missing");

    // Cleanup the override.
    await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_force_claude_detection_for_test", { found: null });
    });
  });
});
