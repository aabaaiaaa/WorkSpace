import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — Open in File Explorer button", () => {
  it("missing path → toast + refresh; existing path → button visible (no actual Explorer in CI)", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-explorer-"));

    await browser.execute(async (p: string) => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
    }, tmp);
    await refreshReposPanel();
    await wait(300);

    const row = await $("#repos-tree .repo-row");
    await row.moveTo();
    const openBtn = await row.$(".open-explorer-btn");
    expect(await openBtn.isExisting()).to.equal(true);

    // Delete the folder, click the button → toast appears + row updates to .missing.
    fs.rmSync(tmp, { recursive: true, force: true });
    await openBtn.click();
    await wait(800);

    const toast = await $("#panes-wrap .repos-toast");
    expect(await toast.isExisting()).to.equal(true, "expected missing-path toast");

    const updatedRow = await $("#repos-tree .repo-row");
    const cls = (await updatedRow.getAttribute("class")) ?? "";
    expect(cls).to.include("missing");
  });
});
