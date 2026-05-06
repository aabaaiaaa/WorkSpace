import { browser, $ } from "@wdio/globals";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

// Read xterm buffer text via the __cmxTerm handle attached by sessions.ts.
async function readLivePaneText(): Promise<string> {
  return browser.execute(() => {
    const pane = document.querySelector("#panes .pane.live") as HTMLElement | null;
    if (!pane) return "";
    const term = (pane as unknown as { __cmxTerm?: { buffer: { active: { length: number; getLine(i: number): { translateToString(): string } | undefined } } } }).__cmxTerm;
    if (!term) return "";
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString());
    }
    return lines.join("\n");
  });
}

describe("scrollback rehydrate after backend state reset", () => {
  it("xterm content survives via get_scrollback after click-to-resume", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "echo", "HYDRATE_MARKER", "&", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");

    // Wait for the marker to land in the live xterm.
    await browser.waitUntil(
      async () => {
        const text = await readLivePaneText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER pre-reset" },
    );

    // Wipe in-memory state via the test-only Tauri command. PTY is killed but
    // its scrollback was already pumped into state_store, AND the PTY is no
    // longer alive to write more — so when the user clicks-to-resume after
    // refresh, the new live pane should hydrate the historical scrollback.
    await browser.execute(() => {
      // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
      return window.__TAURI_INTERNALS__.invoke("reset_session_state_for_test");
    });
    await wait(500);

    await browser.refresh();
    await waitForAppReady();

    // Pane should be Resumable. Click to upgrade.
    const resumablePane = await $("#panes .pane.resumable");
    await resumablePane.waitForExist({ timeout: 10000 });
    await resumablePane.click();

    // After upgrade, the live pane's xterm should contain the marker (rehydrated
    // via get_scrollback).
    await browser.waitUntil(
      async () => {
        const text = await readLivePaneText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER post-resume" },
    );
  });
});
