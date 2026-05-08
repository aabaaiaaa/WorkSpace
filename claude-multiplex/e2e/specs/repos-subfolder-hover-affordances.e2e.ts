import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — sub-folder rows expose ↗ and ⌨ buttons (no − button)", () => {
  it("dir-row has open-explorer-btn and open-terminal-btn but not remove-btn", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-subhov-"));
    fs.mkdirSync(path.join(tmp, "child-a"));
    fs.mkdirSync(path.join(tmp, "child-b"));
    try {
      await waitForAppReady();

      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await browser.execute(() => {
        // @ts-expect-error
        return window.__cmxTest?.refreshRepos();
      });
      await wait(300);

      // Expand the parent.
      const chevron = await $("#repos-tree .repo-row .row-chevron");
      await chevron.click();
      await wait(300);

      const dirRows = await $$("#repos-tree .dir-row");
      expect(dirRows.length).to.equal(2);

      const firstDirRow = dirRows[0];
      expect(await firstDirRow.$(".open-explorer-btn").isExisting()).to.equal(true);
      expect(await firstDirRow.$(".open-terminal-btn").isExisting()).to.equal(true);
      expect(await firstDirRow.$(".remove-btn").isExisting()).to.equal(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
