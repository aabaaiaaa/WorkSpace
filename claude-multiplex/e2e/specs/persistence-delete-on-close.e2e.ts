import { browser, $ } from "@wdio/globals";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

function persistenceDir(): string {
  return path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "sessions",
  );
}

describe("persistence — delete file when session closes", () => {
  it("removes session_id.json after ✕ button click on a live row", async () => {
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 15000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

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
