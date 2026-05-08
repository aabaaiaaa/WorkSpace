import { browser, $, $$ } from "@wdio/globals";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

function localAppDataDir(): string {
  return process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
}

export function settingsPath(): string {
  return path.join(localAppDataDir(), "ClaudeMultiplex", "settings.json");
}

export function layoutPath(): string {
  return path.join(localAppDataDir(), "ClaudeMultiplex", "layout.json");
}

export function persistenceDir(): string {
  return path.join(localAppDataDir(), "ClaudeMultiplex", "sessions");
}

export function reposPath(): string {
  return path.join(localAppDataDir(), "ClaudeMultiplex", "repos.json");
}

export function scanRootsPath(): string {
  return path.join(localAppDataDir(), "ClaudeMultiplex", "scan_roots.json");
}

export function panelStatePath(): string {
  return path.join(localAppDataDir(), "ClaudeMultiplex", "panel_state.json");
}

/**
 * Write settings.json with default_cmd + default_args. The backend's
 * spawn_pty resolves an empty cmd from settings.default_cmd, and the New
 * Session modal sends cmd: "". So setting these here is how Plan 6 e2e
 * tests substitute cmd.exe (or any test command) without a real claude binary.
 *
 * Call this BEFORE waitForAppReady() so the app loads with these settings.
 */
export function writeTestSettings(opts: {
  cmd: string;
  defaultArgs?: string[];
  defaultCwd?: string | null;
}): void {
  const settings = {
    default_cmd: opts.cmd,
    default_model: "",
    default_args: opts.defaultArgs ?? [],
    default_cwd: opts.defaultCwd ?? null,
    // Plan 11: pin terminal_cmd / terminal_args so the auto-detect default
    // (wt.exe → pwsh.exe → cmd.exe) doesn't make assertion behaviour
    // host-dependent.
    terminal_cmd: "cmd.exe",
    terminal_args: [],
  };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings));
}

/**
 * Wait for the WebView2 to navigate away from about:blank and for the
 * sessions-panel `+ New Session` button to be in the DOM (Plan 9 relocated
 * the button from the top bar). This is the canonical "app is up" signal.
 *
 * Default timeout is 90s — WebView2 cold-start in tauri-driver is highly
 * variable; on a busy machine subsequent specs can take well over 60s
 * for the very first navigation.
 */
export async function waitForAppReady(timeoutMs = 90000): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      } catch {
        return false;
      }
    },
    { timeout: timeoutMs, timeoutMsg: "expected page to navigate away from about:blank", interval: 250 },
  );
  await $("#sessions-new-session").waitForExist({ timeout: timeoutMs });
}

/**
 * Open the New Session modal, fill cwd (and optional extra args), click Create,
 * wait for the modal to close. Assumes settings.json is already written with
 * default_cmd (e.g. cmd.exe) so spawn_pty resolves correctly.
 *
 * @param cwd      Working directory to launch the session in.
 * @param extraArgs Whitespace-separated args for the modal's Advanced section.
 *                  These are appended AFTER settings.default_args by the modal.
 *                  Most tests should keep their args in default_args (writeTestSettings)
 *                  and leave this empty; only use it when tests need per-spawn variation.
 */
export async function spawnSession(cwd: string, extraArgs?: string): Promise<void> {
  await $("#sessions-new-session").click();
  const modal = await $(".modal.new-session-modal");
  await modal.waitForExist({ timeout: 10000 });

  await modal.$("[data-field='cwd']").setValue(cwd);

  if (extraArgs && extraArgs.length > 0) {
    await modal.$(".advanced-toggle").click();
    await modal.$("[data-field='extra-args']").setValue(extraArgs);
  }

  await modal.$("button.primary").click();
  await browser.waitUntil(
    async () => !(await $(".modal.new-session-modal").isExisting()),
    { timeout: 10000, timeoutMsg: "expected New Session modal to close after Create" },
  );
}

/**
 * Click the per-row × close button on the active session row (Plan 6
 * replacement for the old top-bar Kill button).
 */
export async function closeActiveSessionRow(): Promise<void> {
  const closeBtn = await $(".session-row.active .row-close");
  await closeBtn.waitForExist({ timeout: 5000 });
  await closeBtn.click();
}

/**
 * Click the × close button on the Nth session row (0-indexed by DOM order).
 */
export async function closeSessionRowAt(idx: number): Promise<void> {
  const rows = await $$(".session-row");
  const row = rows[idx];
  if (!row) throw new Error(`no session row at index ${idx}`);
  const closeBtn = await row.$(".row-close");
  await closeBtn.click();
}

/**
 * Remove settings.json + layout.json + all per-session files. Call from a
 * spec's `before` block to start with clean state.
 */
export function resetTestState(): void {
  try { fs.unlinkSync(settingsPath()); } catch { /* ignore */ }
  try { fs.unlinkSync(layoutPath()); } catch { /* ignore */ }
  try { fs.unlinkSync(reposPath()); } catch { /* ignore */ }
  try { fs.unlinkSync(scanRootsPath()); } catch { /* ignore */ }
  try { fs.unlinkSync(panelStatePath()); } catch { /* ignore */ }
  try {
    const dir = persistenceDir();
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith(".json")) {
          try { fs.unlinkSync(path.join(dir, name)); } catch { /* ignore */ }
        }
      }
    }
  } catch { /* ignore */ }
}

/**
 * Wait for the app to be ready AND the wizard modal to be open.
 * Used by wizard e2e specs where the wizard blocks hydration (and thus
 * #sessions-new-session never appears until the wizard is dismissed).
 */
export async function waitForWizardOpen(timeoutMs = 90000): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      } catch {
        return false;
      }
    },
    { timeout: timeoutMs, timeoutMsg: "expected page to navigate away from about:blank", interval: 250 },
  );
  await $(".wizard-modal").waitForExist({ timeout: timeoutMs });
}

/**
 * Plan 10: trigger the repos panel to re-read list_repos from the backend
 * without a full WebView refresh (which exercises the about:blank cold-start
 * code path and frequently flakes). Requires the Plan 10 __cmxTest namespace.
 */
export async function refreshReposPanel(): Promise<void> {
  await browser.execute(async () => {
    // @ts-expect-error — __cmxTest is set up by test_api.ts in test builds
    if (window.__cmxTest) await window.__cmxTest.refreshRepos();
  });
}
