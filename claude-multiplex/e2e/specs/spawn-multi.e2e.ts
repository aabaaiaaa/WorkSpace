import { $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("multi-session spawn", () => {
  it("spawns two sessions and renders a row per session + grid-1x2 panes", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2, `expected 2 rows, got ${rows.length}`);

    // Plan 6 Auto mode: 2 sessions → grid-1x2 with both panes visible.
    const panesContainer = await $("#panes");
    const cls = (await panesContainer.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-1x2");

    const panes = await $$("#panes .pane");
    expect(panes.length).to.equal(2, `expected 2 panes in #panes, got ${panes.length}`);
  });

  it("clicking an inactive row focuses the corresponding pane and marks the row active", async () => {
    const rows = await $$(".session-row");
    expect(rows.length).to.be.greaterThan(1);

    let inactiveRow = null;
    for (const row of rows) {
      const cls = (await row.getAttribute("class")) ?? "";
      if (!cls.includes("active")) {
        inactiveRow = row;
        break;
      }
    }
    expect(inactiveRow, "should find at least one inactive row").to.not.be.null;
    if (!inactiveRow) return;

    const sessionId = await inactiveRow.getAttribute("data-session-id");
    await inactiveRow.click();
    await wait(300);

    // Plan 6 (C1 fix): clicking a row sets .active on the row AND .focused on the pane.
    const activeRow = await $(`.session-row[data-session-id="${sessionId}"].active`);
    await activeRow.waitForExist({ timeout: 3000 });

    const correspondingPane = await $(`.pane[data-session-id="${sessionId}"]`);
    const paneCls = (await correspondingPane.getAttribute("class")) ?? "";
    expect(paneCls).to.include("focused");
  });
});
