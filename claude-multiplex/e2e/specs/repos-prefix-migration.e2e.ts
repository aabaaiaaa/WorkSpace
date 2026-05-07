import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, reposPath } from "../helpers/spawn";

void browser;

describe("Plan 10 — \\\\?\\ prefix migration on load", () => {
  it("a repos.json with extended-length paths is rewritten clean on app load", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-mig-"));
    const dirty = {
      entries: [
        {
          id: "test-id",
          path: `\\\\?\\${tmp}`,
          name: path.basename(tmp),
          kind: "folder",
          addedAtMs: 1700000000000,
          source: { type: "manual" },
        },
      ],
    };
    fs.mkdirSync(path.dirname(reposPath()), { recursive: true });
    fs.writeFileSync(reposPath(), JSON.stringify(dirty));

    try {
      await waitForAppReady();
      // Trigger a list_repos so the repos_state::load runs and migration writes back.
      await browser.execute(async () => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("list_repos");
      });
      await wait(800);

      const onDisk = JSON.parse(fs.readFileSync(reposPath(), "utf8"));
      expect(onDisk.entries[0].path).to.not.include(`\\\\?\\`);
      expect(onDisk.entries[0].path).to.equal(tmp);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
