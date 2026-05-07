import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — sidebar width + repo-panel ratio persist across reload", () => {
  it("save_panel_state -> refresh -> values applied", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    await browser.execute(async () => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("save_panel_state", {
        state: { sidebarWidthPx: 320, repoPanelRatio: 0.45 },
      });
    });
    await wait(300);

    await browser.refresh();
    await waitForAppReady();
    await wait(800);

    const widthPx = await browser.execute(() => {
      return getComputedStyle(document.documentElement).getPropertyValue("--cmx-sidebar-width").trim();
    });
    expect(widthPx).to.equal("320px");

    const ratio = await browser.execute(() => {
      return getComputedStyle(document.documentElement).getPropertyValue("--cmx-repos-height").trim();
    });
    expect(ratio).to.match(/^45/, `expected ~45%, got: ${ratio}`);
  });
});
