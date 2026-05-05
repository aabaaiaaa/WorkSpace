import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

function settingsPath(): string {
  return path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "settings.json",
  );
}

describe("Fixed layout auto-fills empty slots", () => {
  it("Fixed 2x2: spawn 4 → all slots filled; spawn 5th → not visible", async () => {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({ default_cmd: "cmd.exe", default_args: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"] }),
    );

    await wait(1500);
    await $("#new-session").waitForExist({ timeout: 30000 });

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);

    async function spawnOne() {
      await $("#new-session").click();
      const modal = await $(".modal.new-session-modal");
      await modal.waitForExist({ timeout: 5000 });
      await modal.$("[data-field='cwd']").setValue("C:\\Windows");
      await modal.$("button.primary").click();
      await browser.waitUntil(
        async () => !(await $(".modal.new-session-modal").isExisting()),
        { timeout: 5000 },
      );
      await wait(500);
    }

    for (let i = 0; i < 4; i++) await spawnOne();

    let panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4);
    const paneClasses: (string | null)[] = [];
    for (const p of panes) {
      paneClasses.push(await p.getAttribute("class"));
    }
    const emptyCount = paneClasses.filter(c => (c ?? "").includes("empty")).length;
    expect(emptyCount).to.equal(0);

    await spawnOne();
    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4);
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(5);
  });
});
