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

describe("Resumable pane on hydrate", () => {
  it("pane appears as .resumable + .live after click", async () => {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({ default_cmd: "cmd.exe", default_args: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"] }),
    );

    await wait(1500);
    await $("#new-session").waitForExist({ timeout: 30000 });

    await $("#new-session").click();
    const modal = await $(".modal.new-session-modal");
    await modal.waitForExist({ timeout: 5000 });
    await modal.$("[data-field='cwd']").setValue("C:\\Windows");
    await modal.$("button.primary").click();
    await browser.waitUntil(
      async () => !(await $(".modal.new-session-modal").isExisting()),
      { timeout: 5000 },
    );
    await wait(1000);

    await browser.refresh();
    await wait(2000);
    await $("#new-session").waitForExist({ timeout: 15000 });

    let pane = await $("#panes .pane");
    await pane.waitForExist({ timeout: 5000 });
    let cls = (await pane.getAttribute("class")) ?? "";
    expect(cls).to.include("resumable");

    await pane.click();
    await browser.waitUntil(
      async () => {
        const p = await $("#panes .pane");
        const c = (await p.getAttribute("class")) ?? "";
        return c.includes("live") && !c.includes("resumable");
      },
      { timeout: 8000, timeoutMsg: "pane should upgrade to .live after click" },
    );
  });
});
