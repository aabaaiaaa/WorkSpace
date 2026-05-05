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

describe("Settings modal", () => {
  it("opens, saves changes, persists to disk", async () => {
    try { fs.unlinkSync(settingsPath()); } catch { /* ignore */ }

    await wait(1500);
    await $("#settings").waitForExist({ timeout: 30000 });

    await $("#settings").click();
    const modal = await $(".modal.settings-modal");
    await modal.waitForExist({ timeout: 5000 });

    const modelInput = await modal.$("[data-field='model']");
    await modelInput.setValue("opus");

    const argsInput = await modal.$("[data-field='args']");
    await argsInput.setValue("--no-color");

    await modal.$("button.primary").click();
    await browser.waitUntil(
      async () => !(await $(".modal.settings-modal").isExisting()),
      { timeout: 3000, timeoutMsg: "modal should close on Save" },
    );

    await wait(500);
    const json = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    expect(json.default_model).to.equal("opus");
    expect(json.default_args).to.deep.equal(["--no-color"]);
  });
});
