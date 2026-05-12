import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, settingsPath, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

/**
 * Write a complete settings.json for the spawn-error-toast test.
 * Includes wizard_completed + tutorial_completed so the wizard/tutorial
 * gating in main.ts is bypassed before the frontend reads settings on startup.
 */
function writeSpawnErrorTestSettings(): void {
  const settings = {
    default_cmd: "this-binary-does-not-exist-cmx.exe",
    default_model: "",
    default_effort: "",
    default_args: [],
    default_cwd: null,
    default_auto_grid: "3x3",
    notify_mode: "unfocused",
    terminal_cmd: "cmd.exe",
    terminal_args: [],
    wizard_completed: true,
    tutorial_completed: true,
  };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings));
}

/**
 * Wait for the repos panel __cmxTest API to be installed, which only happens
 * after the wizard/tutorial flow completes and main.ts finishes hydration.
 * Dismisses wizard/tutorial modals if they appear despite the flags.
 */
async function waitForTestApiReady(timeoutMs = 90000): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        // If wizard/tutorial is blocking, dismiss it so main.ts can continue.
        const wizardOpen = await browser.execute(() => !!document.querySelector(".wizard-modal"));
        if (wizardOpen) {
          const wizardCancel = await $(".wizard-modal .wizard-cancel");
          if (await wizardCancel.isExisting()) {
            await browser.execute(async () => {
              try {
                const w = window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } };
                const cur = (await w.__TAURI_INTERNALS__.invoke("get_settings")) as Record<string, unknown>;
                cur.wizard_completed = true;
                cur.tutorial_completed = true;
                await w.__TAURI_INTERNALS__.invoke("save_settings", { settings: cur });
              } catch { /* ignore */ }
            });
            await wizardCancel.click();
          }
        }
        const tutorialOpen = await browser.execute(() => !!document.querySelector(".tutorial-backdrop"));
        if (tutorialOpen) {
          const tutorialSkip = await $(".tutorial-backdrop .tutorial-skip");
          if (await tutorialSkip.isExisting()) await tutorialSkip.click();
        }
        return await browser.execute(() => {
          // @ts-expect-error
          return typeof window.__cmxTest?.refreshRepos === "function";
        });
      } catch {
        return false;
      }
    },
    { timeout: timeoutMs, timeoutMsg: "__cmxTest.refreshRepos never became available", interval: 500 },
  );
}

async function triggerSpawnFromRepoPanel(repoPath: string): Promise<void> {
  await browser.execute(async (p: string) => {
    // @ts-expect-error
    await window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
  }, repoPath);
  await refreshReposPanel();
  await wait(300);

  const repoRowHeader = await $("#repos-tree .repo-row .repo-row-header");
  await repoRowHeader.waitForExist({ timeout: 10000 });
  await repoRowHeader.click();
  await wait(100);

  await $("#repos-new-session").click();
  await wait(1500);
}

describe("Plan 12 — spawn-error toast appears when default_cmd is not found", () => {
  it("clicking + New Session with a bogus default_cmd shows a red toast", async () => {
    resetTestState();
    writeSpawnErrorTestSettings();

    await waitForAppReady();
    await waitForTestApiReady();
    await wait(300);

    await triggerSpawnFromRepoPanel("C:\\Windows");

    const toast = await $(".repos-toast.toast-error");
    expect(await toast.isExisting(), "expected .repos-toast.toast-error to be present after spawn failure").to.equal(true);
    const txt = await toast.getText();
    expect(txt, `unexpected toast text: ${txt}`).to.match(/Spawn failed/i);
  });
});
