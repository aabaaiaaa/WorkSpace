import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — sub-folder click-time exists validation", () => {
  it("deleting an expanded sub-folder externally blocks spawn + shows toast", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-sub-validate-"));
    try {
      const subDir = path.join(tmp, "removeMe");
      fs.mkdirSync(subDir, { recursive: true });

      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await refreshReposPanel();
      await wait(300);

      // Expand the row.
      const chevron = await $("#repos-tree .repo-row .row-chevron");
      await chevron.click();
      await wait(400);

      const dirRows = await $$("#repos-tree .repo-row .dir-row");
      expect(dirRows.length).to.be.greaterThan(0);
      const dirHeader = await dirRows[0].$(".dir-row-header");
      await dirHeader.click();
      await wait(200);

      // Delete the sub-folder externally.
      fs.rmSync(subDir, { recursive: true, force: true });

      const btn = await $("#repos-new-session");
      expect(await btn.isEnabled()).to.equal(true);
      await btn.click();
      await wait(800);

      const toast = await $("#panes-wrap .repos-toast");
      expect(await toast.isExisting()).to.equal(true, "expected missing-path toast");

      const panes = await $$("#panes .pane");
      expect(panes.length).to.equal(0, "expected no spawn for missing sub-folder");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
