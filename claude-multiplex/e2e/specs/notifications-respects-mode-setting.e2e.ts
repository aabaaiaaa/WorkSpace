import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, settingsPath, spawnSession } from "../helpers/spawn";

void browser;

interface RuntimeJson { port: number; token: string; }
function readRuntimeJson(): RuntimeJson {
  const p = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "runtime.json",
  );
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

describe("Plan 10 — notifications respect notify_mode", () => {
  it("notify_mode=always fires notification regardless of focus", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });
    // Override notify_mode in the seeded settings.
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.notify_mode = "always";
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForAppReady();
    await wait(500);

    // Reset the recorder.
    await browser.execute(() => {
      // @ts-expect-error
      window.__cmxTest?.resetNotifications();
    });

    await spawnSession("C:\\Windows");
    await wait(800);

    const sessionId = await browser.execute(() => {
      const row = document.querySelector(".session-row");
      return row?.getAttribute("data-session-id") ?? "";
    });
    expect(sessionId).to.match(/[0-9a-f-]{36}/i);

    const rt = readRuntimeJson();
    const hookHeaders = { authorization: `Bearer ${rt.token}`, "content-type": "application/json" };
    // Drive the state machine: Spawning → Idle → Processing → Attention.
    for (const event of ["SessionStart", "UserPromptSubmit", "Notification"]) {
      await fetch(`http://127.0.0.1:${rt.port}/hook`, {
        method: "POST",
        headers: hookHeaders,
        body: JSON.stringify({ session_id: sessionId, event }),
      });
      await wait(200);
    }
    await wait(800);

    const log = await browser.execute(() => {
      // @ts-expect-error
      return window.__cmxTest?.notificationsLog ?? [];
    });
    expect(log.length).to.be.greaterThan(0);
    expect(log[0].title).to.equal("Claude needs your input");
  });
});
