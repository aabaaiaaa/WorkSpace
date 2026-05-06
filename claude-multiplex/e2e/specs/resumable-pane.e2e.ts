import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Resumable pane on cold-start (via reset_session_state_for_test)", () => {
  it("session shown as .resumable after backend state reset; click upgrades to .live", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(1000);

    // Trigger the test-only Tauri command to wipe in-memory state. Disk JSON
    // files survive, so the next refresh sees them and renders Resumable.
    await browser.execute(() => {
      // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
      return window.__TAURI_INTERNALS__.invoke("reset_session_state_for_test");
    });
    await wait(500);

    // Refresh the WebView. Now hydrateFromBackend reads from disk, treats the
    // session as Resumable since the in-memory state is gone.
    await browser.refresh();
    await waitForAppReady();

    let pane = await $("#panes .pane");
    await pane.waitForExist({ timeout: 10000 });
    let cls = (await pane.getAttribute("class")) ?? "";
    expect(cls).to.include("resumable");

    await pane.click();
    await browser.waitUntil(
      async () => {
        const p = await $("#panes .pane");
        const c = (await p.getAttribute("class")) ?? "";
        return c.includes("live") && !c.includes("resumable");
      },
      { timeout: 10000, timeoutMsg: "pane should upgrade to .live after click" },
    );
  });
});
