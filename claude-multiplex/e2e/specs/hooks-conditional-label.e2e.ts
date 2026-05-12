import { $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, waitForAppReady, expandSettingsAdvanced } from "../helpers/spawn";

describe("Hooks label visibility", () => {
  it("hidden when healthy; shown after Uninstall; hidden after Install", async () => {
    resetTestState();
    await waitForAppReady();

    // Open Settings + Install (ensure healthy starting state)
    await $("#settings").click();
    let modal = await $(".modal.settings-modal");
    await modal.waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await modal.$("[data-action='install-hooks']").click();
    await wait(500);
    await modal.$("button.cancel").click();
    await wait(500);

    let label = await $("#hooks-label");
    let cls = (await label.getAttribute("class")) ?? "";
    expect(cls).to.include("hidden");

    // Uninstall via Settings
    await $("#settings").click();
    modal = await $(".modal.settings-modal");
    await modal.waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await modal.$("[data-action='uninstall-hooks']").click();
    await wait(500);
    await modal.$("button.cancel").click();
    await wait(500);

    label = await $("#hooks-label");
    cls = (await label.getAttribute("class")) ?? "";
    expect(cls).to.not.include("hidden");

    // Re-install to clean up
    await $("#settings").click();
    modal = await $(".modal.settings-modal");
    await modal.waitForExist({ timeout: 5000 });
    await expandSettingsAdvanced();
    await modal.$("[data-action='install-hooks']").click();
    await wait(500);
    await modal.$("button.cancel").click();
  });
});
