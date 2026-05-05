import { browser, $ } from "@wdio/globals";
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

describe("Auto layout grows with session count", () => {
  it("1 → grid-1x1, 2 → grid-1x2, 3 → grid-2x2, 4 → grid-2x2", async () => {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({ default_cmd: "cmd.exe", default_args: ["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"] }),
    );

    await wait(1500);
    await $("#new-session").waitForExist({ timeout: 30000 });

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

    const panes = await $("#panes");

    await spawnOne();
    let cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-1x1");

    await spawnOne();
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-1x2");

    await spawnOne();
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-2x2");

    await spawnOne();
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-2x2");
  });
});
