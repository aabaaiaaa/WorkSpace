import { browser, $ } from "@wdio/globals";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

// Read the visible xterm screen by walking the live pane's __cmxTerm buffer.
// xterm renders to a WebGL canvas (.xterm-rows is empty), so we read the
// buffer directly via the handle that sessions.ts attaches to the pane element.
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

describe("scrollback rehydrate after WebView reload", () => {
  it("xterm content survives Ctrl+R reload via get_scrollback (after click-to-resume)", async () => {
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
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER in xterm pre-reload" },
    );

    // Reload the WebView. The Rust backend stays alive — scrollback is in-memory there.
    await browser.refresh();
    await wait(2000);
    await waitForAppReady();

    // Plan 6: after reload, the session appears as a Resumable placeholder.
    // Click it to trigger mountAndResumeSession which calls get_scrollback.
    const resumablePane = await $("#panes .pane.resumable");
    await resumablePane.waitForExist({ timeout: 10000 });
    await resumablePane.click();

    // After click, the pane upgrades to .live and re-populates from get_scrollback.
    await browser.waitUntil(
      async () => {
        const text = await readLivePaneText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER restored after reload + click-to-resume" },
    );
  });
});
