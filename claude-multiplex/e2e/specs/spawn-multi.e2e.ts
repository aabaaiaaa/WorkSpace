import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";

describe("multi-session spawn", () => {
  it("spawns two sessions and renders a row per session", async () => {
    await $("#spawn").waitForExist({ timeout: 10000 });

    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();
    await wait(500);

    await $("#cwd").setValue("C:\\Windows\\System32");
    await $("#spawn").click();
    await wait(500);

    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2, `expected 2 rows, got ${rows.length}`);

    const panes = await $$(".pane");
    let visibleCount = 0;
    for (const pane of panes) {
      const display = await pane.getCSSProperty("display");
      if (display.value !== "none") visibleCount += 1;
    }
    expect(visibleCount).to.equal(1, `expected 1 visible pane, got ${visibleCount}`);
  });

  it("clicking an inactive row swaps the visible pane", async () => {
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

    const activeRow = await $(`.session-row[data-session-id="${sessionId}"].active`);
    await activeRow.waitForExist({ timeout: 3000 });

    const correspondingPane = await $(`.pane[data-session-id="${sessionId}"]`);
    const display = await correspondingPane.getCSSProperty("display");
    expect(display.value).to.not.equal("none");
  });
});
