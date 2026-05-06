import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

describe("Auto-mode pagination (default 3x3 cap)", () => {
  it("spawning 10 sessions creates a 2nd page; chevrons appear; nav works", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Spawn 10 sessions in Auto mode (default cap 3x3 = 9/page).
    for (let i = 0; i < 10; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    // After spawn 10, current page should be page 2 (1-indexed) — auto-jump.
    // Page 2 has 1 session; #panes class is grid-1x1 (last page scaling).
    const panes = await $("#panes");
    let cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-1x1");

    // 1 pane visible on the current page.
    let visible = await $$("#panes .pane");
    expect(visible.length).to.equal(1);

    // Sidebar has 10 rows.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(10);

    // Chevrons should be visible (pages > 1).
    const prev = await $("#panes-wrap .page-chevron.prev");
    const next = await $("#panes-wrap .page-chevron.next");
    expect((await prev.getAttribute("class")) ?? "").to.not.include("hidden");
    expect((await next.getAttribute("class")) ?? "").to.not.include("hidden");
    // Right chevron (next) should be disabled at last page.
    expect((await next.getAttribute("class")) ?? "").to.include("disabled");

    // Click prev → go back to page 1.
    await prev.click();
    await wait(400);

    // Page 1 has 9 sessions → grid-3x3.
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-3x3");
    visible = await $$("#panes .pane");
    expect(visible.length).to.equal(9);

    // Now prev should be disabled (page 0).
    expect((await prev.getAttribute("class")) ?? "").to.include("disabled");
  });
});
