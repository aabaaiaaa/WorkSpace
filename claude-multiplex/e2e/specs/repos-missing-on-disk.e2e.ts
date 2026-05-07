import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — entries whose path no longer exists are flagged missing", () => {
  it("after deleting the folder and reloading, the row gets the .missing class", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-missing-"));
    await browser.execute(async (folder: string) => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
    }, tmp);
    await wait(400);

    // Delete the folder, then refresh the WebView.
    fs.rmSync(tmp, { recursive: true, force: true });
    await browser.refresh();
    await waitForAppReady();
    await wait(800);

    const row = await $("#repos-tree .repo-row");
    const cls = (await row.getAttribute("class")) ?? "";
    expect(cls).to.include("missing");
  });
});
