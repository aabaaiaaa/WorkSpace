import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — Repos panel + New Session is disabled until a folder is selected", () => {
  it("button is disabled at boot, enabled after selection, disabled again after remove", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const btn = await $("#repos-new-session");
    expect(await btn.isEnabled()).to.equal(false, "expected disabled on empty panel");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-disabled-"));
    try {
      await browser.execute(async (folder: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      await browser.refresh();
      await waitForAppReady();
      await wait(500);

      // Still disabled until the user actually selects.
      const btn2 = await $("#repos-new-session");
      expect(await btn2.isEnabled()).to.equal(false, "expected disabled before selection");

      const header = await $("#repos-tree .repo-row .repo-row-header");
      await header.click();
      await wait(200);
      expect(await btn2.isEnabled()).to.equal(true, "expected enabled after selection");

      // Hover the row, click − to remove. Selection should clear; button disabled again.
      const row = await $("#repos-tree .repo-row");
      await row.moveTo();
      const removeBtn = await row.$(".remove-btn");
      await removeBtn.click();
      await wait(400);

      const btn3 = await $("#repos-new-session");
      expect(await btn3.isEnabled()).to.equal(false, "expected disabled after remove");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
