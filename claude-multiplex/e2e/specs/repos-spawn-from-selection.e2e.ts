import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 9 — Repos panel + New Session spawns with selected cwd", () => {
  it("selecting a folder + clicking the panel button creates a session in that cwd", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-spawn-"));
    try {
      await browser.execute(async (folder: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      await refreshReposPanel();
      await wait(200);

      // Click the row body (not the chevron) to select.
      const rowHeader = await $("#repos-tree .repo-row .repo-row-header");
      await rowHeader.click();
      await wait(200);

      const btn = await $("#repos-new-session");
      expect(await btn.isEnabled()).to.equal(true);
      await btn.click();
      await wait(800);

      const panes = await $$("#panes .pane");
      expect(panes.length).to.equal(1, "expected one pane after spawn");
      const rows = await $$(".session-row");
      expect(rows.length).to.equal(1);
    } finally {
      // Best-effort: the spawned cmd.exe ping holds the tmp dir as cwd, so
      // EBUSY on rmdir is expected. The beforeSession hook will kill the app
      // before the next spec and the OS will reap the tmpdir eventually.
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
});
