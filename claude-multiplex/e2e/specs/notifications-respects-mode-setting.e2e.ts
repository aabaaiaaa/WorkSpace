import { browser, $ } from "@wdio/globals";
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
    // Override notify_mode + suppress wizard/tutorial in the seeded settings,
    // otherwise the wizard backdrop intercepts `+ New Session` clicks.
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.notify_mode = "always";
    seeded.wizard_completed = true;
    seeded.tutorial_completed = true;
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

    // Plan 11 T36 + T41: the in-app toast fallback fires alongside the OS
    // notification so users see the message even when Windows drops the toast.
    const toast = await $(".repos-toast");
    expect(await toast.isExisting(), "expected in-app .repos-toast to appear alongside OS notification").to.equal(true);
    const toastText = await toast.getText();
    expect(toastText, `unexpected toast text: ${toastText}`).to.match(/Claude needs your input/);
    // Info toasts must NOT carry .toast-error (that's reserved for spawn-failed
    // / missing-path errors).
    const cls = await toast.getAttribute("class");
    expect(cls, `info toast should not have .toast-error class; got: ${cls}`).to.not.match(/toast-error/);
  });
});
