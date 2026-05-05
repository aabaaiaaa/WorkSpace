import { browser, $ } from "@wdio/globals";
import * as fs from "node:fs";
import * as path from "node:path";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession, persistenceDir } from "../helpers/spawn";

describe("persistence — delete file when session closes", () => {
  it("removes session_id.json after ✕ button click on a live row", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");
    const filePath = path.join(persistenceDir(), `${sessionId}.json`);

    // File exists.
    await browser.waitUntil(() => Promise.resolve(fs.existsSync(filePath)), {
      timeout: 5000,
      timeoutMsg: `expected ${filePath} to exist before close`,
    });

    // Click the row's ✕ button.
    const closeBtn = await row.$(".row-close");
    await closeBtn.click();

    // File is gone within ~5s (dispatch_event delete + 3s removal timer).
    await browser.waitUntil(() => Promise.resolve(!fs.existsSync(filePath)), {
      timeout: 8000,
      timeoutMsg: `expected ${filePath} to be deleted after close`,
    });
  });
});
