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
  /** Override wizard/tutorial suppression. Wizard specs set both to false. Defaults to true. */
  suppressWizardAndTutorial?: boolean;
}): void {
  const suppress = opts.suppressWizardAndTutorial !== false;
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
    // Plan 12: suppress the first-launch wizard + post-wizard tutorial by
    // default. Their modal backdrops intercept every click and break
    // every pre-Plan-11 spec. Wizard specs pass suppressWizardAndTutorial:
    // false to opt in the wizard, but tutorial_completed STAYS true so the
    // post-wizard tutorial doesn't open after wizard finish + reload — only
    // tutorial-flow.e2e.ts explicitly patches tutorial_completed: false.
    wizard_completed: suppress,
    tutorial_completed: true,
  };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings));
}

/**
 * URL the Tauri 2 production build serves the frontend from on Windows.
 * Custom protocol bridges to the compiled-in `frontendDist`.
 */
const TAURI_APP_URL = "http://tauri.localhost/";

/**
 * If the page is still on about:blank (no real DOM, navigation never landed),
 * try to force-load the Tauri app URL. Returns true if it had to recover.
 *
 * The about:blank hang is a WebView2 + tauri-driver cold-start race —
 * occasionally the driver hands us back a session before the initial
 * navigation completes, and WebView2 then never finishes it on its own.
 * Forcing `browser.url(TAURI_APP_URL)` wakes it up immediately.
 */
async function tryRecoverFromAboutBlank(): Promise<boolean> {
  const stuck = await browser.execute(
    () =>
      document.location.href === "about:blank" ||
      document.querySelectorAll("body > *").length === 0,
  );
  if (!stuck) return false;
  try {
    await browser.url(TAURI_APP_URL);
  } catch {
    // Some WebView2 versions reject browser.url() while stuck; fall through.
  }
  return true;
}

/**
 * Wait for the WebView2 app to be ready: the sessions-panel `+ New Session`
 * button must exist in the DOM. This is the canonical "app is up" signal.
 *
 * Try fast (5s) first; if it fails and the page is stuck on about:blank,
 * force-navigate to the Tauri app URL and resume polling.
 *
 * NOTE: We don't gate on browser.getUrl() because WebView2 + tauri-driver
 * always returns "about:blank" for tauri:// custom-protocol pages regardless
 * of actual navigation state (webdriverio 9.x + WebView2 147+ combination).
 * The BiDi DOM query works correctly even when the URL getter is stuck.
 */
export async function waitForAppReady(timeoutMs = 90000): Promise<void> {
  const start = Date.now();
  // Wait for the cmx-ready marker that main.ts sets after wiring all click
  // handlers. Static buttons like `#sessions-new-session` exist in the DOM
  // immediately but their listeners attach only at the end of main.ts's
  // async hydration. waitForExist on the marker is the canonical "ready" signal.
  // 30s fast path covers healthy WebView2 cold-starts.
  async function waitForReadyMarker(t: number): Promise<void> {
    await browser.waitUntil(
      async () =>
        browser.execute(() => document.body.dataset.cmxReady === "1") as Promise<boolean>,
      { timeout: t, timeoutMsg: "cmx-ready marker did not appear" },
    );
  }
  try {
    await waitForReadyMarker(30000);
  } catch {
    // Fast path missed; recover if truly stuck on about:blank.
    await tryRecoverFromAboutBlank();
    const remaining = Math.max(15000, timeoutMs - (Date.now() - start));
    await waitForReadyMarker(remaining);
  }

  // Plan 12: `#sessions-new-session` is a static button in index.html so its
  // existence does NOT mean main.ts finished hydration — the wizard / tutorial
  // overlay may still be intercepting clicks. If `writeTestSettings` ran in
  // suppress mode (default) but main.ts already read pre-write settings on a
  // race, dismiss any stray overlay programmatically by force-setting both
  // flags + asking the wizard module to close.
  await browser.execute(async () => {
    const w = window as unknown as {
      __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
    };
    const tauri = w.__TAURI_INTERNALS__;
    if (!tauri) return;
    const wizardModal = document.querySelector(".wizard-modal");
    const tutorialOverlay = document.querySelector(".tutorial-backdrop, .tutorial-tooltip");
    if (!wizardModal && !tutorialOverlay) return;
    try {
      const s = (await tauri.invoke("get_settings")) as Record<string, unknown>;
      s.wizard_completed = true;
      s.tutorial_completed = true;
      await tauri.invoke("save_settings", { settings: s });
    } catch {
      /* ignore */
    }
    // Close DOM overlays so subsequent clicks aren't intercepted.
    (wizardModal?.closest(".modal-backdrop") ?? wizardModal)?.remove();
    document.querySelectorAll(".tutorial-backdrop, .tutorial-tooltip").forEach(n => n.remove());
  });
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
 *
 * Plan 12: writes a minimal settings.json with `wizard_completed: true`
 * and `tutorial_completed: true` so specs that don't call
 * `writeTestSettings` themselves still get a wizard-free baseline (the
 * Plan 11 first-launch wizard otherwise auto-opens and intercepts
 * every click). Specs that need different settings call
 * `writeTestSettings(...)` immediately after which overwrites this seed.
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
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(
    settingsPath(),
    JSON.stringify({
      default_cmd: "claude",
      default_model: "",
      default_args: [],
      default_cwd: null,
      terminal_cmd: "cmd.exe",
      terminal_args: [],
      wizard_completed: true,
      tutorial_completed: true,
    }),
  );
}

/**
 * Wait for the app to be ready AND the wizard modal to be open.
 * Used by wizard e2e specs where the wizard blocks hydration (and thus
 * #sessions-new-session never appears until the wizard is dismissed).
 *
 * NOTE: Removed getUrl() check — see waitForAppReady() for explanation.
 */
export async function waitForWizardOpen(timeoutMs = 90000): Promise<void> {
  const start = Date.now();
  try {
    await $(".wizard-modal").waitForExist({ timeout: 30000 });
    return;
  } catch {
    // Fast path missed; recover if truly stuck on about:blank.
  }
  await tryRecoverFromAboutBlank();
  const remaining = Math.max(15000, timeoutMs - (Date.now() - start));
  await $(".wizard-modal").waitForExist({ timeout: remaining });
}

/**
 * Tutorial-spec equivalent of waitForWizardOpen. Bypasses the cmx-ready marker
 * because main.ts is awaiting the tutorial close — the marker only fires after.
 */
export async function waitForTutorialOpen(timeoutMs = 90000): Promise<void> {
  const start = Date.now();
  try {
    await $(".tutorial-tooltip").waitForExist({ timeout: 30000 });
    return;
  } catch {
    // Fall through to recovery + extended wait.
  }
  await tryRecoverFromAboutBlank();
  const remaining = Math.max(15000, timeoutMs - (Date.now() - start));
  await $(".tutorial-tooltip").waitForExist({ timeout: remaining });
}

/**
 * Plan 12: open the Settings → Advanced `<details>` section so specs can
 * interact with fields and buttons inside it (default cmd, default args,
 * hooks install/uninstall, Scan roots Refresh all, etc.). Plan 11 T29
 * moved those controls behind the collapsible Advanced section, so any
 * spec that touches them needs to expand it first.
 */
export async function expandSettingsAdvanced(): Promise<void> {
  await browser.execute(() => {
    const det = document.querySelector(".modal.settings-modal .advanced") as HTMLDetailsElement | null;
    if (det && !det.open) det.open = true;
  });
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
