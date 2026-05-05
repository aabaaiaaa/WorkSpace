import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

// Read the visible xterm screen by walking the .xterm-rows DOM. xterm renders
// the live screen as <div> rows underneath the WebGL canvas — they stay in the
// DOM even with the WebGL renderer enabled, which lets us assert content
// without exposing the Terminal instance globally.
async function readActivePaneText(): Promise<string> {
  return browser.execute(() => {
    const pane = document.querySelector(".pane[style*='display: block']") as HTMLElement | null;
    if (!pane) return "";
    // sessions.ts attaches the xterm Terminal to the pane element as
    // __cmxTerm so we can inspect rendered text under the WebGL renderer
    // (which paints to a canvas and leaves .xterm-rows empty).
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
  it("xterm content survives Ctrl+R reload via get_scrollback", async () => {
    // Give WebView2 a brief moment before polling getUrl — without this, on
    // some runs the WebView gets stuck reporting about:blank for the entire
    // wait window even though the app is navigating in the background.
    await wait(1500);
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 30000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    // Spawn a session that emits a known marker then sleeps. Use ping (not
    // timeout.exe) since timeout fails on non-console stdin under the test
    // harness — same workaround Plan 4 uses elsewhere.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c echo HYDRATE_MARKER & ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    // Wait for the marker to land in the xterm.
    await browser.waitUntil(
      async () => {
        const text = await readActivePaneText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER in xterm pre-reload" },
    );

    // Reload the WebView. The Rust backend stays alive — scrollback is in-memory there.
    await browser.refresh();
    await wait(2000);

    // After reload, the active pane's xterm should be re-populated from get_scrollback.
    await browser.waitUntil(
      async () => {
        const text = await readActivePaneText();
        return text.includes("HYDRATE_MARKER");
      },
      { timeout: 10000, timeoutMsg: "expected HYDRATE_MARKER restored after reload" },
    );
  });
});
