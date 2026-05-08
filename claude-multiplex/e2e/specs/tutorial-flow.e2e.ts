import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, settingsPath } from "../helpers/spawn";

void browser;

describe("Plan 11 — post-wizard tutorial overlay", () => {
  it("shows after wizard, walks 5 steps, and persists tutorial_completed=true", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    // Pre-flag wizard_completed so the wizard doesn't auto-open and only the
    // tutorial does.
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.wizard_completed = true;
    seeded.tutorial_completed = false;
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForAppReady();
    await wait(800);

    expect(await $(".tutorial-tooltip").isExisting()).to.equal(true);

    // Walk all 5 steps via Next.
    for (let i = 0; i < 5; i++) {
      await $(".tutorial-next").click();
      await wait(300);
    }

    expect(await $(".tutorial-tooltip").isExisting()).to.equal(false);

    const settings = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("get_settings");
    }) as { tutorial_completed: boolean };
    expect(settings.tutorial_completed).to.equal(true);
  });
});
