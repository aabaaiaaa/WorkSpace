import { $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Pane focus", () => {
  it("clicking sidebar row focuses the corresponding pane and marks the row active", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Users");
    await wait(500);

    const rows = await $$(".session-row");
    const idA = (await rows[0].getAttribute("data-session-id")) ?? "";
    const idB = (await rows[1].getAttribute("data-session-id")) ?? "";

    await rows[0].click();
    await wait(300);
    let paneA = await $(`.pane[data-session-id="${idA}"]`);
    let paneB = await $(`.pane[data-session-id="${idB}"]`);
    expect((await paneA.getAttribute("class")) ?? "").to.include("focused");
    expect((await paneB.getAttribute("class")) ?? "").to.not.include("focused");
    // Plan 6 (C1 fix): sidebar .active should follow .focused
    let rowA = await $(`.session-row[data-session-id="${idA}"]`);
    expect((await rowA.getAttribute("class")) ?? "").to.include("active");

    await rows[1].click();
    await wait(300);
    paneA = await $(`.pane[data-session-id="${idA}"]`);
    paneB = await $(`.pane[data-session-id="${idB}"]`);
    expect((await paneA.getAttribute("class")) ?? "").to.not.include("focused");
    expect((await paneB.getAttribute("class")) ?? "").to.include("focused");
    rowA = await $(`.session-row[data-session-id="${idA}"]`);
    let rowB = await $(`.session-row[data-session-id="${idB}"]`);
    expect((await rowA.getAttribute("class")) ?? "").to.not.include("active");
    expect((await rowB.getAttribute("class")) ?? "").to.include("active");
  });
});
