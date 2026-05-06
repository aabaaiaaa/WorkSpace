import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

describe("Remove from grid via hover − button", () => {
  it("removes pane, dims sidebar row, sidebar click brings it back", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    let panes = await $$("#panes .pane");
    expect(panes.length).to.equal(2);

    // Remove the first pane via its hover − button.
    const firstPane = panes[0];
    const sessionId = (await firstPane.getAttribute("data-session-id")) ?? "";
    expect(sessionId).to.match(/[0-9a-f-]{36}/i);

    await firstPane.moveTo();
    const removeBtn = await firstPane.$(".remove-btn");
    await removeBtn.click();
    await wait(400);

    // 1 pane left in the grid.
    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(1);

    // Sidebar still has 2 rows; the removed one is dimmed.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2);
    const removedRow = await $(`.session-row[data-session-id="${sessionId}"]`);
    const removedCls = (await removedRow.getAttribute("class")) ?? "";
    expect(removedCls).to.include("hidden-from-grid");

    // Click the dimmed row → session re-enters grid.
    await removedRow.click();
    await wait(400);

    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(2);
    const restoredRow = await $(`.session-row[data-session-id="${sessionId}"]`);
    const restoredCls = (await restoredRow.getAttribute("class")) ?? "";
    expect(restoredCls).to.not.include("hidden-from-grid");
  });
});
