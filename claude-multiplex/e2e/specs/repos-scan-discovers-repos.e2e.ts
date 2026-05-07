import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — scan_for_repos discovers git repos and skips pruned dirs", () => {
  it("scanning a tree adds two git repos and ignores node_modules contents", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-scan-"));
    try {
      fs.mkdirSync(path.join(tmp, "alpha", ".git"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "nested", "beta", ".git"), { recursive: true });
      // Pruned: a repo under node_modules should be ignored.
      fs.mkdirSync(path.join(tmp, "node_modules", "ignored", ".git"), { recursive: true });

      const result = await browser.execute(async (root: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("scan_for_repos", { rootPath: root });
      }, tmp);

      // The result is a ScanResult — added length 2.
      const added = (result as { added: unknown[] }).added.length;
      expect(added).to.equal(2);

      // Refresh so hydrateReposPanel re-reads list_repos.
      await browser.refresh();
      await waitForAppReady();
      await wait(500);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
