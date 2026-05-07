import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — to_view re-evaluates kind on every list_repos", () => {
  it("git init after add_folder flips icon from folder to git on next refresh", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-kind-"));
    try {
      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await refreshReposPanel();
      await wait(300);

      let icon = await $("#repos-tree .repo-row .row-icon");
      expect((await icon.getAttribute("class")) ?? "").to.include("folder");

      // Out-of-band: create .git directory.
      fs.mkdirSync(path.join(tmp, ".git"), { recursive: true });

      await refreshReposPanel();
      await wait(300);
      icon = await $("#repos-tree .repo-row .row-icon");
      expect((await icon.getAttribute("class")) ?? "").to.include("git");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
