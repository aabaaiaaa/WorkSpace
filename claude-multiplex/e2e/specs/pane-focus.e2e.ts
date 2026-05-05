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

describe("Pane focus", () => {
  it("clicking sidebar row focuses the corresponding pane", async () => {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({ default_cmd: "cmd.exe", default_args: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"] }),
    );

    await wait(1500);
    await $("#new-session").waitForExist({ timeout: 30000 });

    for (let i = 0; i < 2; i++) {
      await $("#new-session").click();
      const modal = await $(".modal.new-session-modal");
      await modal.waitForExist({ timeout: 5000 });
      await modal.$("[data-field='cwd']").setValue(i === 0 ? "C:\\Windows" : "C:\\Users");
      await modal.$("button.primary").click();
      await browser.waitUntil(
        async () => !(await $(".modal.new-session-modal").isExisting()),
        { timeout: 5000 },
      );
      await wait(500);
    }

    const rows = await $$(".session-row");
    const idA = (await rows[0].getAttribute("data-session-id")) ?? "";
    const idB = (await rows[1].getAttribute("data-session-id")) ?? "";

    await rows[0].click();
    await wait(300);
    let paneA = await $(`.pane[data-session-id="${idA}"]`);
    let paneB = await $(`.pane[data-session-id="${idB}"]`);
    expect((await paneA.getAttribute("class")) ?? "").to.include("focused");
    expect((await paneB.getAttribute("class")) ?? "").to.not.include("focused");

    await rows[1].click();
    await wait(300);
    paneA = await $(`.pane[data-session-id="${idA}"]`);
    paneB = await $(`.pane[data-session-id="${idB}"]`);
    expect((await paneA.getAttribute("class")) ?? "").to.not.include("focused");
    expect((await paneB.getAttribute("class")) ?? "").to.include("focused");
  });
});
