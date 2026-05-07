import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

describe("Plan 10 — hidden sessions stay hidden across app reload", () => {
  it("hide via −, refresh, sidebar dimmed + no pane in grid", async () => {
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

    const firstPane = panes[0];
    const sessionId = (await firstPane.getAttribute("data-session-id")) ?? "";
    await firstPane.moveTo();
    const removeBtn = await firstPane.$(".remove-btn");
    await removeBtn.click();
    await wait(400);

    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(1);

    await browser.refresh();
    await waitForAppReady();
    await wait(800);

    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(1, "expected hidden session to stay out of grid after reload");

    const dimmedRow = await $(`.session-row[data-session-id="${sessionId}"]`);
    const cls = (await dimmedRow.getAttribute("class")) ?? "";
    expect(cls).to.include("hidden-from-grid");
  });
});
