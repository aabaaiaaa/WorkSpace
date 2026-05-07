import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — __cmxTest.refreshRepos refreshes the panel without a full reload", () => {
  it("calling refreshRepos after add_folder shows the new row without browser.refresh", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const installed = await browser.execute(() => {
      // @ts-expect-error
      return typeof window.__cmxTest?.refreshRepos === "function";
    });
    expect(installed).to.equal(true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-test-api-"));
    try {
      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);

      await refreshReposPanel();
      await wait(200);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
