import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForTutorialOpen, settingsPath } from "../helpers/spawn";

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

    await waitForTutorialOpen();
    expect(await $(".tutorial-tooltip").isExisting()).to.equal(true);

    // Walk all 5 steps via Next, asserting tooltip stays within viewport
    // at every step (T26 + T41 follow-up: right-edge auto-flip).
    for (let step = 1; step <= 5; step++) {
      const tooltip = await $(".tutorial-tooltip");
      await tooltip.waitForExist({ timeout: 3000 });
      const rect = (await browser.execute(() => {
        const el = document.querySelector(".tutorial-tooltip") as HTMLElement | null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          vw: window.innerWidth,
          vh: window.innerHeight,
        };
      })) as {
        left: number;
        top: number;
        right: number;
        bottom: number;
        vw: number;
        vh: number;
      } | null;
      expect(rect, `step ${step}: tooltip not in DOM`).to.not.be.null;
      expect(rect!.left, `step ${step}: tooltip left=${rect!.left} off-screen`).to.be.gte(0);
      expect(rect!.top, `step ${step}: tooltip top=${rect!.top} off-screen`).to.be.gte(0);
      expect(rect!.right, `step ${step}: tooltip right=${rect!.right} > vw=${rect!.vw}`).to.be.lte(rect!.vw);
      expect(rect!.bottom, `step ${step}: tooltip bottom=${rect!.bottom} > vh=${rect!.vh}`).to.be.lte(rect!.vh);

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
