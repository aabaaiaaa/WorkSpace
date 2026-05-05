import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("close_session — per-row ✕ closes only the targeted session", () => {
  it("clicking ✕ on row A removes A from the sidebar; B stays", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Spawn two sessions in different cwds.
    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2);
    const idA = (await rows[0].getAttribute("data-session-id")) ?? "";
    const idB = (await rows[1].getAttribute("data-session-id")) ?? "";

    // Click A's ✕.
    const closeA = await rows[0].$(".row-close");
    await closeA.click();

    // Row A removed within ~5s; B remains.
    await browser.waitUntil(
      async () => {
        const a = await $(`.session-row[data-session-id="${idA}"]`);
        return !(await a.isExisting());
      },
      { timeout: 8000, timeoutMsg: "expected row A to be removed" },
    );
    const b = await $(`.session-row[data-session-id="${idB}"]`);
    expect(await b.isExisting()).to.equal(true, "expected row B to still exist");
  });
});
