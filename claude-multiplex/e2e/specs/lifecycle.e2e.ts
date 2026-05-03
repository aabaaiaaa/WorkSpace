import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("session lifecycle (fade + remove)", () => {
  it("kill button transitions row to closed and removes it after 3s", async () => {
    // tauri-driver sometimes opens the WebView on about:blank before the app
    // navigates to tauri.localhost/. Wait for the real page to be loaded first.
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 15000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    // Wait for the UI to finish initialising before interacting with form fields.
    await $("#spawn").waitForExist({ timeout: 10000 });

    // Spawn one session with a fast-exit child so the test isn't slow.
    // We use cmd /c "echo hi & timeout 60" so it stays alive for the test
    // duration but exits cleanly when killed.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    // Wait for the row to appear.
    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");
    expect(sessionId).to.be.a("string");

    // Click Kill.
    await $("#kill").click();

    // Within ~1s, the row should have the `fading` class (state=closed).
    await browser.waitUntil(
      async () => {
        const r = await $(`.session-row[data-session-id="${sessionId}"]`);
        if (!(await r.isExisting())) return false;
        const cls = (await r.getAttribute("class")) ?? "";
        return cls.includes("fading");
      },
      { timeout: 3000, timeoutMsg: "row should fade within 3s" },
    );

    // After ~3s more, the row should be gone from the DOM.
    await browser.waitUntil(
      async () => {
        const r = await $(`.session-row[data-session-id="${sessionId}"]`);
        return !(await r.isExisting());
      },
      { timeout: 5000, timeoutMsg: "row should be removed within 5s of fade start" },
    );

    // Plan 4: also verify Job Object killed the entire tree — no orphan cmd.exe
    // matching the spawn pattern started earlier.
    const { execSync } = await import("node:child_process");
    const out = execSync('tasklist /v /fo csv /fi "imagename eq cmd.exe"', { encoding: "utf8" });
    const orphans = out
      .split(/\r?\n/)
      .filter(line => line.includes("ping") && line.includes("60"));
    expect(orphans.length, `unexpected orphan cmd.exe processes: ${orphans}`).to.equal(0);
  });
});
