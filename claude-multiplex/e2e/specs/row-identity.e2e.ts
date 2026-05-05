import { $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("sidebar row identity preserved across state changes", () => {
  it("row's data-uniq is unchanged after state change on a different row", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Spawn two sessions.
    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2);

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
