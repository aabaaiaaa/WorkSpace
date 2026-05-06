import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

describe("Plan 8 — bugs found during manual smoke", () => {
  beforeEach(() => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });
  });

  // Issue 1: panes for persisted sessions did not render until a new spawn.
  it("renders panes for persisted sessions after WebView reload", async () => {
    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    // Refresh the WebView. Rust backend keeps the sessions; JS context resets.
    await browser.refresh();
    await waitForAppReady();
    await wait(800);

    const panes = await $$("#panes .pane");
    expect(panes.length).to.equal(2, "expected 2 panes for persisted sessions after reload");
  });

  // Issue 2: `−` button was missing on resumable panes — by design but wrong.
  it("attaches the − remove-from-grid button on resumable panes", async () => {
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
    await wait(800);

    const pane = await $("#panes .pane.resumable");
    await pane.waitForExist({ timeout: 10000 });
    const removeBtn = await pane.$(".remove-btn");
    expect(await removeBtn.isExisting()).to.equal(true, "expected − button on resumable pane");
  });

  // Issue 3: page-indicator flash never appeared because rerender wiped #panes.
  // After the fix it should attach to #panes-wrap and survive rerender.
  it("attaches the .page-indicator to #panes-wrap on chevron click", async () => {
    await waitForAppReady();
    // Spawn 10 sessions in Auto mode (cap 9 → 2 pages, currently on page 2).
    for (let i = 0; i < 10; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    const prev = await $("#panes-wrap .page-chevron.prev");
    await prev.click();

    // Indicator must be a child of #panes-wrap (not #panes, which gets wiped).
    const ind = await $("#panes-wrap > .page-indicator");
    expect(await ind.isExisting()).to.equal(true, "page-indicator should be in #panes-wrap");
  });

  // Issue 4: Auto → Fixed switch showed empty panes.
  it("keeps existing live panes visible after Auto → Fixed 2x2 switch", async () => {
    await waitForAppReady();
    for (let i = 0; i < 3; i++) {
      await spawnSession("C:\\Windows");
      await wait(400);
    }

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);

    const panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4, "Fixed 2x2 should always render 4 slots");
    let live = 0;
    for (const p of panes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty") && !cls.includes("resumable")) live += 1;
    }
    expect(live).to.equal(3, "expected 3 live panes after Auto → Fixed 2x2 switch");
  });
});
