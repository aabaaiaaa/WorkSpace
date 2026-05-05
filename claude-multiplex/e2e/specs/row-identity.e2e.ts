import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("sidebar row identity preserved across state changes", () => {
  it("row's data-uniq is unchanged after state change on a different row", async () => {
    // Give WebView2 a brief moment before polling — without this, on some
    // runs the WebView reports about:blank for the entire wait window even
    // though the app is navigating in the background.
    await wait(2000);
    // Wait for the actual UI rather than getUrl(); getUrl() can return a
    // stale cached value during early WebView2 init.
    await $("#spawn").waitForExist({ timeout: 30000 });

    // Spawn two sessions. Use ping (not timeout) for non-console stdin.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();
    await wait(500);

    await $("#cwd").setValue("C:\\Windows\\System32");
    await $("#spawn").click();
    await wait(500);

    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2);

    const idA = (await rows[0].getAttribute("data-session-id")) ?? "";
    const idB = (await rows[1].getAttribute("data-session-id")) ?? "";
    const uniqB = await rows[1].getAttribute("data-uniq");
    expect(uniqB).to.be.a("string").and.match(/[0-9a-f-]{36}/i);

    // Trigger a state change on session A by clicking it (active-highlight swap).
    await rows[0].click();
    await wait(500);

    // Session B's row should still be present with the same data-uniq —
    // proving in-place update rather than full repaint.
    const rowsAfter = await $$(".session-row");
    expect(rowsAfter.length).to.equal(2);

    const refreshedB = await $(`.session-row[data-session-id="${idB}"]`);
    const uniqB2 = await refreshedB.getAttribute("data-uniq");
    expect(uniqB2).to.equal(uniqB, "row B's data-uniq should be unchanged after click on row A");
  });
});
