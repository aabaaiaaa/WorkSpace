import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

// Plan 8 smoke bug 1: panes for persisted sessions did not render after a
// WebView reload — the user only saw them once a *new* session was spawned.
// Root cause: hydrateLayoutState's `state = loaded` clobbered the assignments
// built by hydrateFromBackend's onSessionAdded calls.
describe("Plan 8 — hydrateLayoutState renders panes for persisted sessions", () => {
  it("renders 2 panes after WebView reload of 2 spawned sessions", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    // Refresh the WebView. Rust backend keeps the sessions alive; JS resets.
    await browser.refresh();
    await waitForAppReady();
    await wait(2500);

    const panes = await $$("#panes .pane");
    expect(panes.length).to.equal(2, "expected 2 panes for persisted sessions after reload");
  });
});
