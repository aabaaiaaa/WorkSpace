import { browser, $, $$ } from "@wdio/globals";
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

describe("Pane positions stable on activity", () => {
  it("hook event on session B does not reorder panes (positions stay locked to spawn order)", async () => {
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

    // Capture pane order BEFORE driving an event.
    const panesBefore = await $$("#panes .pane");
    const idABefore = (await panesBefore[0].getAttribute("data-session-id")) ?? "";
    const idBBefore = (await panesBefore[1].getAttribute("data-session-id")) ?? "";

    // Fire a hook event on session B (UserPromptSubmit) — moves its lastEventAtMs.
    const rt = readRuntimeJson();
    const url = `http://127.0.0.1:${rt.port}/hook`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rt.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ session_id: idBBefore, event: "UserPromptSubmit" }),
    });
    expect(res.status).to.equal(200);
    await wait(500);

    // Pane order should be UNCHANGED (positions stable on activity).
    const panesAfter = await $$("#panes .pane");
    const idAAfter = (await panesAfter[0].getAttribute("data-session-id")) ?? "";
    const idBAfter = (await panesAfter[1].getAttribute("data-session-id")) ?? "";
    expect(idAAfter).to.equal(idABefore);
    expect(idBAfter).to.equal(idBBefore);
  });
});
