import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

// Plan 8 smoke bug 5: a resumable session removed from the grid was visually
// indistinguishable from a regular resumable row (resumable=0.65 vs
// hidden-from-grid=0.5 → only 0.15 opacity diff). The hidden-from-grid state
// must be clearly visible, including for resumable rows.
describe("Plan 8 — hidden-from-grid is visually distinct on resumable rows", () => {
  it("dimmed resumable row has noticeably lower opacity than the live resumable visual", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(800);

    // Wipe in-memory state so the next reload renders the session as resumable.
    await browser.execute(() => {
      // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
      return window.__TAURI_INTERNALS__.invoke("reset_session_state_for_test");
    });
    await wait(400);
    await browser.refresh();
    await waitForAppReady();
    await wait(1500);

    const row = await $(".session-row.resumable");
    await row.waitForExist({ timeout: 10000 });
    const opacityResumable = parseFloat((await row.getCSSProperty("opacity")).value as string);

    // Click − on the pane to hide it from grid.
    const pane = await $("#panes .pane.resumable");
    await pane.moveTo();
    const removeBtn = await pane.$(".remove-btn");
    await removeBtn.click();
    await wait(500);

    const opacityHidden = parseFloat((await row.getCSSProperty("opacity")).value as string);

    // Hidden-from-grid must be noticeably more dim than the regular resumable
    // visual — at least a 0.2 opacity drop so it reads as a different state.
    expect(opacityHidden).to.be.lessThan(opacityResumable - 0.2,
      `expected hidden opacity (${opacityHidden}) to be at least 0.2 lower than resumable opacity (${opacityResumable})`);
  });
});
