import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

interface RuntimeJson { port: number; token: string; }

function readRuntimeJson(): RuntimeJson {
  const candidates = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "ClaudeMultiplex", "runtime.json"),
    path.join(os.homedir(), "AppData", "Local", "ClaudeMultiplex", "runtime.json"),
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const txt = fs.readFileSync(p, "utf8");
      return JSON.parse(txt);
    }
  }
  throw new Error(`runtime.json not found in: ${candidates.join(", ")}`);
}

function logFileExists(): boolean {
  const dir = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "ClaudeMultiplex", "logs")
    : path.join(os.homedir(), "AppData", "Local", "ClaudeMultiplex", "logs");
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir).some(f => f.startsWith("claude-multiplex.log"));
}

describe("hook drives state machine over the wire", () => {
  it("Notification hook flips sidebar dot to state-attention", async () => {
    // Give WebView2 a brief moment before polling — without this, on some
    // runs the WebView reports about:blank for the entire wait window even
    // though the app is navigating in the background.
    await wait(2000);
    await $("#spawn").waitForExist({ timeout: 30000 });

    // Spawn a session.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue("/c ping -n 120 -w 1000 127.0.0.1");
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    const row = await $(".session-row");
    await row.waitForExist({ timeout: 10000 });
    const sessionId = await row.getAttribute("data-session-id");

    // Drive Idle → Processing first (Notification only fires from Processing).
    const rt = readRuntimeJson();
    const url = `http://127.0.0.1:${rt.port}/hook`;
    const baseHeaders = {
      authorization: `Bearer ${rt.token}`,
      "content-type": "application/json",
    };

    let res = await fetch(url, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ session_id: sessionId, event: "SessionStart" }),
    });
    expect(res.status).to.equal(200);
    res = await fetch(url, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ session_id: sessionId, event: "UserPromptSubmit" }),
    });
    expect(res.status).to.equal(200);
    res = await fetch(url, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ session_id: sessionId, event: "Notification" }),
    });
    expect(res.status).to.equal(200);

    // Sidebar dot should transition to state-attention.
    await browser.waitUntil(
      async () => {
        const dot = await $(`.session-row[data-session-id="${sessionId}"] .row-dot`);
        if (!(await dot.isExisting())) return false;
        const cls = (await dot.getAttribute("class")) ?? "";
        return cls.includes("state-attention");
      },
      { timeout: 5000, timeoutMsg: "expected dot to transition to state-attention" },
    );

    // And tracing produced a log file.
    expect(logFileExists()).to.equal(true, "expected tracing log file under %LOCALAPPDATA%\\ClaudeMultiplex\\logs");
  });
});
