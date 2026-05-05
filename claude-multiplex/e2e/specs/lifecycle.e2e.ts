import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession, closeActiveSessionRow } from "../helpers/spawn";

describe("session lifecycle (fade + remove)", () => {
  it("row close ✕ transitions row to closed and removes it after 3s", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Spawn one session.
    await spawnSession("C:\\Windows");

    // Wait for the row to appear.
    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");
    expect(sessionId).to.be.a("string");

    // Click the per-row × close button (Plan 6 replacement for the old #kill button).
    await closeActiveSessionRow();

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
