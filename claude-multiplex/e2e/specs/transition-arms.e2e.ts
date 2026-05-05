import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

interface RuntimeJson { port: number; token: string; }

function readRuntimeJson(): RuntimeJson {
  const p = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "runtime.json",
  );
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

describe("state-machine transition arms (Plan 5 fixes)", () => {
  it("(Waiting, Notification) -> Attention", async () => {
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 15000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 120 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");

    const rt = readRuntimeJson();
    const url = `http://127.0.0.1:${rt.port}/hook`;
    const headers = {
      authorization: `Bearer ${rt.token}`,
      "content-type": "application/json",
    };

    // Drive Spawning → Idle → Processing → Waiting.
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) {
      const r = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ session_id: sessionId, event }),
      });
      expect(r.status).to.equal(200);
    }

    // Now Waiting. Fire Notification — should transition to Attention.
    const r = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ session_id: sessionId, event: "Notification" }),
    });
    expect(r.status).to.equal(200);

    await browser.waitUntil(
      async () => {
        const dot = await $(`.session-row[data-session-id="${sessionId}"] .row-dot`);
        const cls = (await dot.getAttribute("class")) ?? "";
        return cls.includes("state-attention");
      },
      { timeout: 5000, timeoutMsg: "expected dot to transition to state-attention" },
    );
  });
});
