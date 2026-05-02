import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("session lifecycle (fade + remove)", () => {
  it("kill button transitions row to closed and removes it after 3s", async () => {
    // Spawn one session with a fast-exit child so the test isn't slow.
    // We use cmd /c "echo hi & timeout 60" so it stays alive for the test
    // duration but exits cleanly when killed.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c timeout 60");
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
  });
});
