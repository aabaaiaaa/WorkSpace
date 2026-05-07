import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — repos panel search/filter", () => {
  it("typing in the search box filters visible rows; clearing restores", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-alpha-"));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-beta-"));
    try {
      for (const folder of [tmpA, tmpB]) {
        await browser.execute(async (p: string) => {
          // @ts-expect-error
          return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
        }, folder);
      }
      await refreshReposPanel();
      await wait(300);

      let rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(2);

      const searchInput = await $("#repos-search");
      await searchInput.setValue("alpha");
      await wait(200);
      rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1);
      const name = await rows[0].$(".row-name").getText();
      expect(name).to.match(/alpha/);

      // setValue("") doesn't fire `input` reliably; clear via JS instead.
      await browser.execute(() => {
        const el = document.getElementById("repos-search") as HTMLInputElement;
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await wait(200);
      rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(2);
    } finally {
      fs.rmSync(tmpA, { recursive: true, force: true });
      fs.rmSync(tmpB, { recursive: true, force: true });
    }
  });
});
