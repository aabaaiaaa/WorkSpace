import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

// Plan 9 smoke bug 2: spawning into a missing-on-disk folder fails badly
// (cmd.exe falls back to %SystemRoot%). The panel's `+ New Session` button
// should be disabled for any row whose `exists` is false.
describe("Plan 9 — panel + New Session is disabled when selection points to a missing path", () => {
  it("selecting a .missing repo row keeps the button disabled", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-missing-btn-"));
    await browser.execute(async (folder: string) => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
    }, tmp);

    // Delete the folder and reload so the row hydrates with exists=false.
    fs.rmSync(tmp, { recursive: true, force: true });
    await browser.refresh();
    await waitForAppReady();
    await wait(500);

    // Sanity: the row is marked missing.
    const row = await $("#repos-tree .repo-row");
    const cls = (await row.getAttribute("class")) ?? "";
    expect(cls).to.include("missing");

    // Click the row body to select.
    const header = await row.$(".repo-row-header");
    await header.click();
    await wait(200);

    // Button must remain disabled.
    const btn = await $("#repos-new-session");
    expect(await btn.isEnabled()).to.equal(false, "expected button disabled for missing row");
  });
});
