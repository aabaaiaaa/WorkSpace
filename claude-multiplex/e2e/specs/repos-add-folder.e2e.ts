import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — add_folder backend command populates the panel", () => {
  it("invoking add_folder via the Tauri bridge renders a row", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "echo", "hi"],
    });

    await waitForAppReady();

    // Use a temp folder we can guarantee exists for this run.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-repos-"));
    try {
      await browser.execute(async (folder: string) => {
        // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      // The panel doesn't auto-refresh on backend state changes; refresh the
      // WebView so hydrateReposPanel re-reads the entries from list_repos.
      await browser.refresh();
      await waitForAppReady();
      await wait(500);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1, "expected 1 repo row after add_folder");
      const name = await rows[0].$(".row-name").getText();
      expect(name).to.equal(path.basename(tmp));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
