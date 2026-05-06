import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

// Plan 8 smoke bug 6: clicking a hidden resumable sidebar row didn't bring
// back the pane. mountAndResumeSession upgraded the detached paneEl in place
// but never re-attached it to the grid. Sidebar click for a resumable row
// must now also call layout.showSessionInGrid so the pane returns to the grid.
describe("Plan 8 — sidebar click restores a hidden resumable session to the grid", () => {
  it("after − removes a resumable pane, clicking the sidebar row brings it back as live", async () => {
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

    const pane = await $("#panes .pane.resumable");
    await pane.waitForExist({ timeout: 10000 });
    const sessionId = (await pane.getAttribute("data-session-id")) ?? "";
    expect(sessionId).to.match(/[0-9a-f-]{36}/i);

    // Hide it via −.
    await pane.moveTo();
    await (await pane.$(".remove-btn")).click();
    await wait(500);

    // Sanity: pane is gone, sidebar row is dimmed.
    expect(await $("#panes .pane").isExisting()).to.equal(false);
    const row = await $(`.session-row[data-session-id="${sessionId}"]`);
    expect((await row.getAttribute("class")) ?? "").to.include("hidden-from-grid");

    // Click the dimmed row → pane returns and upgrades to live.
    await row.click();
    await wait(1500);

    const restored = await $(`#panes .pane[data-session-id="${sessionId}"]`);
    await restored.waitForExist({ timeout: 10000 });
    const cls = (await restored.getAttribute("class")) ?? "";
    expect(cls).to.include("live", `expected restored pane to be .live, got class="${cls}"`);
    expect(cls).to.not.include("resumable");

    // And the sidebar row is no longer dimmed.
    const rowAfter = await $(`.session-row[data-session-id="${sessionId}"]`);
    expect((await rowAfter.getAttribute("class")) ?? "").to.not.include("hidden-from-grid");
  });
});
