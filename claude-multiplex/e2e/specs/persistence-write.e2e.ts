import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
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

describe("persistence — write JSON file on spawn", () => {
  it("creates a session_id.json file with the expected fields", async () => {
    await wait(1500);
    await $("#spawn").waitForExist({ timeout: 30000 });

    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 60 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");
    expect(sessionId).to.be.a("string");

    // Wait for the file to land on disk.
    const filePath = path.join(persistenceDir(), `${sessionId}.json`);
    await browser.waitUntil(() => Promise.resolve(fs.existsSync(filePath)), {
      timeout: 5000,
      timeoutMsg: `expected ${filePath} to exist`,
    });

    const json = JSON.parse(fs.readFileSync(filePath, "utf8"));
    expect(json.session_id).to.equal(sessionId);
    expect(json.cwd).to.equal("C:\\Windows");
    expect(json.cmd).to.equal("cmd.exe");
    expect(json.args).to.deep.equal(["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"]);
  });
});
