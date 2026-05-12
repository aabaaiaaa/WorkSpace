import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForWizardOpen } from "../helpers/spawn";

void browser;

describe("Plan 11 — wizard auto-opens on first launch", () => {
  it("fresh state with wizard_completed=false shows the wizard modal", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [], suppressWizardAndTutorial: false });

    // waitForWizardOpen waits for the page to load and the wizard to appear.
    // (wizard blocks the sessions panel, so waitForAppReady would time-out.)
    await waitForWizardOpen();
    await wait(800);

    const wizard = await $(".wizard-modal");
    expect(await wizard.isExisting()).to.equal(true);
  });
});
