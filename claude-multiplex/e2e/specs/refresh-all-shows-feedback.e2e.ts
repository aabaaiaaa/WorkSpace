import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, expandSettingsAdvanced } from "../helpers/spawn";

void browser;

// Plan 9 smoke bug 3: Settings → Refresh all gave no visible feedback. Now
// it must show a status banner inside the section (added/skipped/missing
// counts) for at least 2 seconds.
describe("Plan 9 — Settings 'Refresh all' shows visible feedback", () => {
  it("clicking Refresh all populates a status element with the summary", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    // Seed a scan root so Refresh all has something to act on.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-refresh-"));
    fs.mkdirSync(path.join(tmp, "alpha", ".git"), { recursive: true });
    await browser.execute(async (root: string) => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("scan_for_repos", { rootPath: root });
    }, tmp);
    await wait(300);

    try {
      // Open Settings.
      await $("#settings").click();
      const modal = await $(".modal.settings-modal");
      await modal.waitForExist({ timeout: 5000 });

      // Plan 11 T29 moved Scan roots + Refresh all into Advanced.
      await expandSettingsAdvanced();

      // Click Refresh all.
      await modal.$(".refresh-all").click();
      await wait(300);

      // A status banner should appear with the summary text.
      const status = await modal.$(".scan-roots-status");
      expect(await status.isExisting()).to.equal(true, "expected .scan-roots-status element after Refresh all");
      const text = await status.getText();
      // Expected to mention at least the number of roots refreshed.
      expect(text.length).to.be.greaterThan(0, "expected non-empty status text");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
