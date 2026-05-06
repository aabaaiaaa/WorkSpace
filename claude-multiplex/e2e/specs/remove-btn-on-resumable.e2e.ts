import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

// Plan 8 smoke bug 2: the hover − affordance was not attached on resumable
// panes (attachRemoveButton skipped them). Users had to resume just to hide.
describe("Plan 8 — − remove-from-grid button is attached on resumable panes", () => {
  it("resumable pane (post in-memory wipe + reload) has a .remove-btn", async () => {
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

    const pane = await $("#panes .pane.resumable");
    await pane.waitForExist({ timeout: 10000 });
    const removeBtn = await pane.$(".remove-btn");
    expect(await removeBtn.isExisting()).to.equal(true, "expected .remove-btn on resumable pane");
  });
});
