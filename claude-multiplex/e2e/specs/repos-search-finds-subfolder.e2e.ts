import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — search matches sub-folder names; auto-expands matched parent", () => {
  it("typing a sub-folder name auto-expands the parent repo", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-search-sub-"));
    try {
      fs.mkdirSync(path.join(tmp, "uniqsub"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "other"), { recursive: true });

      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await refreshReposPanel();
      await wait(400);

      // Sanity: tree starts collapsed (no .dir-row children).
      const collapsedRows = await $$("#repos-tree .repo-row .dir-row");
      expect(collapsedRows.length).to.equal(0);

      // Set the filter via JS so the input event fires once with the final value
      // (avoids per-character intermediate-state races with the auto-expand logic).
      await browser.execute(() => {
        const el = document.getElementById("repos-search") as HTMLInputElement;
        el.value = "uniqsub";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await wait(800);

      const dirRows = await $$("#repos-tree .repo-row .dir-row");
      expect(dirRows.length).to.be.greaterThan(0);
      const matchedNames: string[] = [];
      for (const r of dirRows) {
        const t = await r.$(".row-name").getText();
        matchedNames.push(t);
      }
      expect(matchedNames).to.include("uniqsub");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
