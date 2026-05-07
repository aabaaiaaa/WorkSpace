import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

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

describe("Plan 10 — tray badge updates as sessions enter attention", () => {
  it("two sessions in attention → set_attention_count called with 2", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    await spawnSession("C:\\Windows");
    await wait(400);
    await spawnSession("C:\\Windows\\System32");
    await wait(400);

    const sessionIds = await browser.execute(() => {
      return Array.from(document.querySelectorAll(".session-row")).map(r =>
        (r as HTMLElement).dataset.sessionId ?? "",
      );
    });

    const rt = readRuntimeJson();
    const hookHeaders = { authorization: `Bearer ${rt.token}`, "content-type": "application/json" };
    for (const id of sessionIds) {
      for (const event of ["SessionStart", "UserPromptSubmit", "Notification"]) {
        await fetch(`http://127.0.0.1:${rt.port}/hook`, {
          method: "POST",
          headers: hookHeaders,
          body: JSON.stringify({ session_id: id, event }),
        });
        await wait(150);
      }
    }
    await wait(800);

    const last = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_last_attention_count_for_test");
    });
    expect(last).to.equal(2);
  });
});
