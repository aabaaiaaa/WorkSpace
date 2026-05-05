import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

function layoutPath(): string {
  return path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "layout.json",
  );
}

describe("Layout state persists across reload", () => {
  it("setting Layout 2×2 + reload preserves the mode", async () => {
    try { fs.unlinkSync(layoutPath()); } catch { /* ignore */ }

    await wait(1500);
    await $("#layout-mode").waitForExist({ timeout: 30000 });

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);

    const json = JSON.parse(fs.readFileSync(layoutPath(), "utf8"));
    expect(json.mode).to.equal("fixed_2x2");

    await browser.refresh();
    await wait(2000);

    await $("#layout-mode").waitForExist({ timeout: 15000 });
    const value = await $("#layout-mode").getValue();
    expect(value).to.equal("fixed_2x2");
  });
});
