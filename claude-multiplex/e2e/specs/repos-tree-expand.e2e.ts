import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — tree expansion shows sub-folders and they are selectable", () => {
  it("clicking the chevron lists sub-dirs; clicking a sub-dir selects it", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-tree-"));
    try {
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "README.md"), "x");

      await browser.execute(async (folder: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      await browser.refresh();
      await waitForAppReady();
      await wait(500);

      // Expand the row.
      const chevron = await $("#repos-tree .repo-row .row-chevron");
      await chevron.click();
      await wait(400);

      const dirRows = await $$("#repos-tree .repo-row .dir-row");
      expect(dirRows.length).to.equal(2, "expected 2 sub-dirs (src, tests; README ignored)");

      // Click a sub-dir body → selected class applied.
      const firstDirHeader = await dirRows[0].$(".dir-row-header");
      await firstDirHeader.click();
      await wait(200);
      const cls = (await dirRows[0].getAttribute("class")) ?? "";
      expect(cls).to.include("selected");

      // Repos `+ New Session` button should now be enabled.
      const btn = await $("#repos-new-session");
      expect(await btn.isEnabled()).to.equal(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
