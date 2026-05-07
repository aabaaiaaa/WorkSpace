import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 11 — open_terminal spawns the configured terminal at the row's path", () => {
  it("clicking ⌨ on a repo row records the right spawn args", async () => {
    resetTestState();
    writeTestSettings({ cmd: "claude", defaultArgs: [] });

    const tmpRaw = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-term-"));
    // Normalize to the canonical long-form path so the comparison survives
    // Windows 8.3 short-name vs long-name discrepancies (os.tmpdir() may
    // return JEASTA~1 while Rust's std::fs::canonicalize returns jeastaugh).
    const tmp = fs.realpathSync.native(tmpRaw);
    try {
      await waitForAppReady();

      // Add the folder via the backend so it appears in the panel.
      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await browser.execute(() => {
        // @ts-expect-error
        return window.__cmxTest?.refreshRepos();
      });
      await wait(300);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1);

      const termBtn = await rows[0].$(".open-terminal-btn");
      await termBtn.click();
      await wait(200);

      const last = await browser.execute(async () => {
        // @ts-expect-error
        return await window.__TAURI_INTERNALS__.invoke("_last_terminal_spawn_for_test");
      }) as { cmd: string; args: string[]; cwd: string } | null;

      expect(last).to.not.be.null;
      expect(last!.cmd).to.equal("cmd.exe");
      expect(last!.args).to.deep.equal([]);
      expect(last!.cwd).to.equal(tmp);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
