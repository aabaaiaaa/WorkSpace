import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, settingsPath, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

interface LastSpawn { cmd: string; args: string[]; cwd: string; }

/**
 * Write a complete settings.json for effort-spawn-arg tests. Unlike
 * writeTestSettings(), this always includes wizard_completed + tutorial_completed
 * so the wizard/tutorial gating in main.ts is bypassed before the frontend
 * reads settings on startup.
 */
function writeEffortTestSettings(defaultEffort: string): void {
  const settings = {
    default_cmd: "cmd.exe",
    default_model: "",
    default_effort: defaultEffort,
    default_args: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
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

async function spawnFromRepoPanel(tmp: string): Promise<void> {
  await browser.execute(async (p: string) => {
    // @ts-expect-error
    await window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
  }, tmp);
  await refreshReposPanel();
  await wait(300);

  const repoRowHeader = await $("#repos-tree .repo-row .repo-row-header");
  await repoRowHeader.waitForExist({ timeout: 10000 });
  await repoRowHeader.click();
  await wait(200);

  const newSessionBtn = await $("#repos-new-session");
  await newSessionBtn.waitForEnabled({ timeout: 5000 });
  await newSessionBtn.click();
  await wait(600);
}

async function getLastSpawn(): Promise<LastSpawn | null> {
  return (await browser.execute(async () => {
    // @ts-expect-error
    return await window.__TAURI_INTERNALS__.invoke("_last_spawn_args_for_test");
  })) as LastSpawn | null;
}

const TMP_REPO = "C:\\Windows";

describe("Plan 12 — default_effort propagates to spawn args", () => {
  it("default_effort='high' results in --effort high in the spawn args", async () => {
    resetTestState();
    writeEffortTestSettings("high");

    await waitForAppReady();
    await waitForTestApiReady();
    await wait(300);

    await spawnFromRepoPanel(TMP_REPO);

    const last = await getLastSpawn();
    expect(last, "_last_spawn_args_for_test returned null").to.not.be.null;
    expect(last!.args, `expected --effort in args, got ${JSON.stringify(last!.args)}`).to.include("--effort");
    const i = last!.args.indexOf("--effort");
    expect(last!.args[i + 1]).to.equal("high");
  });

  it("empty default_effort produces no --effort arg", async () => {
    resetTestState();
    writeEffortTestSettings("");

    await waitForAppReady();
    await waitForTestApiReady();
    await wait(300);

    await spawnFromRepoPanel(TMP_REPO);

    const last = await getLastSpawn();
    expect(last, "_last_spawn_args_for_test returned null").to.not.be.null;
    expect(last!.args, `unexpected --effort in args: ${JSON.stringify(last!.args)}`).to.not.include("--effort");
  });
});
