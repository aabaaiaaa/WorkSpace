import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import {
  addSession,
  removeSession,
  hydrateFromBackend,
  mountAndResumeSession,
  setActiveSession,
  type SessionAddedPayload,
} from "./sessions";
import { hydrateSidebar, tickTimes } from "./sidebar";
import { openNewSessionModal } from "./modals/new_session";
import { openSettingsModal } from "./modals/settings";
import * as layout from "./layout";
import type { LayoutMode } from "./layout";
import { isSidebarCollapsed, setSidebarCollapsed } from "./layout";
import * as reposPanel from "./panels/repos";
import { hydrateResizeHandles } from "./panels/resize_handles";

let unlistenAdded: UnlistenFn | null = null;
let unlistenRemoved: UnlistenFn | null = null;

async function refreshHooksHealth(): Promise<void> {
  const label = document.getElementById("hooks-label");
  if (!label) return;
  try {
    const result: string = await invoke("hooks_health");
    if (result === "healthy") {
      label.classList.add("hidden");
      label.textContent = "";
      delete label.dataset.status;
    } else {
      label.classList.remove("hidden");
      label.textContent = `[hooks: ${result}]`;
      label.dataset.status = result;
    }
  } catch {
    const labelEl = label as HTMLElement;
    labelEl.classList.remove("hidden");
    labelEl.textContent = `[hooks: ?]`;
    labelEl.dataset.status = "missing";
  }
}

window.addEventListener("DOMContentLoaded", async () => {
  const panes = document.getElementById("panes");
  if (!panes) throw new Error("missing #panes");

  refreshHooksHealth();

  // Click hooks label or window-focus → re-check.
  const hooksLabel = document.getElementById("hooks-label");
  if (hooksLabel) {
    hooksLabel.title = "Click to re-check";
    hooksLabel.addEventListener("click", () => {
      refreshHooksHealth();
    });
  }
  window.addEventListener("focus", () => {
    refreshHooksHealth();
  });
  // Settings modal fires this when install/uninstall happens.
  window.addEventListener("cmx:hooks-status-changed", () => {
    refreshHooksHealth();
  });

  // Global session:added / session:removed listeners.
  unlistenAdded = await listen<SessionAddedPayload>("session:added", e => {
    addSession(e.payload);
  });

  unlistenRemoved = await listen<{ session_id: string }>("session:removed", e => {
    removeSession(e.payload.session_id);
  });

  // Plan 11 (T15 + T26): open wizard on first launch, then tutorial when not yet completed.
  try {
    let settings = await invoke<{ wizard_completed?: boolean; tutorial_completed?: boolean }>("get_settings");
    if (!settings.wizard_completed) {
      const { openWizardModal } = await import("./modals/wizard");
      await openWizardModal("first-launch");
      // Re-fetch — wizard may have flipped wizard_completed=true.
      settings = await invoke<{ wizard_completed?: boolean; tutorial_completed?: boolean }>("get_settings");
    }
    if (!settings.tutorial_completed) {
      const { openTutorial } = await import("./modals/tutorial");
      await openTutorial("first-launch");
    }
  } catch (e) {
    console.warn("first-launch flow failed:", e);
  }

  // Hydrate from backend (after WebView reloads, the Rust process still has the
  // Store; rebuild SessionEntry + xterm for each).
  await hydrateFromBackend();
  hydrateSidebar();

  // Plan 9: hydrate repos panel.
  const reposTree = document.getElementById("repos-tree");
  if (reposTree) await reposPanel.hydrateReposPanel(reposTree);

  const reposScanBtn = document.getElementById("repos-scan") as HTMLButtonElement | null;
  const reposAddBtn = document.getElementById("repos-add") as HTMLButtonElement | null;
  const reposNewBtn = document.getElementById("repos-new-session") as HTMLButtonElement | null;
  if (reposScanBtn && reposAddBtn && reposNewBtn) {
    reposPanel.wirePanelButtons(
      { scanBtn: reposScanBtn, addBtn: reposAddBtn, newSessionBtn: reposNewBtn },
      async cwd => {
        try {
          let settings: { default_args?: string[]; default_model?: string; default_effort?: string };
          try {
            settings = await invoke<{ default_args: string[]; default_model: string; default_effort: string }>("get_settings");
          } catch {
            settings = { default_args: [], default_model: "", default_effort: "" };
          }
          const args: string[] = [];
          if (settings.default_model) args.push("--model", settings.default_model);
          if (settings.default_effort) args.push("--effort", settings.default_effort);
          if (settings.default_args) args.push(...settings.default_args);
          await invoke<string>("spawn_pty", {
            cmd: "",
            args,
            cwd,
            env: [],
            cols: 80,
            rows: 24,
          });
        } catch (e) {
          console.warn("spawn_pty failed:", e);
          reposPanel.showToast(`Spawn failed: ${e}`, 5000, "error");
        }
      },
    );
  }

  await hydrateResizeHandles();

  // Plan 6: hydrate layout state and reconcile panes.
  await layout.hydrateLayoutState(panes);

  // Plan 11: collapsible sidebar — apply persisted state immediately after hydrate.
  const sidebarEl = document.getElementById("sidebar")!;
  const toggleBtn = document.getElementById("sidebar-toggle") as HTMLButtonElement;

  function applyCollapsed(collapsed: boolean) {
    sidebarEl.classList.toggle("collapsed", collapsed);
    toggleBtn.textContent = collapsed ? "▶" : "◀";
    toggleBtn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
  }
  applyCollapsed(isSidebarCollapsed());

  toggleBtn.addEventListener("click", () => {
    const next = !sidebarEl.classList.contains("collapsed");
    applyCollapsed(next);
    setSidebarCollapsed(next);
    // After CSS reflow, dispatch a resize so xterm FitAddon recalculates
    // each pane's cols/rows for the new panes-wrap width.
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
  });

  // Plan 10: install the test API BEFORE notifications so notifications.ts
  // can record into the (test-only) log. Production builds tree-shake this away.
  if ((import.meta as { env?: { VITE_CMX_TEST_API?: string } }).env?.VITE_CMX_TEST_API === "1") {
    const { installTestApi } = await import("./test_api");
    await installTestApi();
  }

  // Plan 10: notifications + tray badge.
  const { hydrateNotifications } = await import("./notifications");
  await hydrateNotifications();

  // Resumable rows dispatch this event when body-clicked. mountAndResumeSession
  // creates the xterm/pane/listeners and invokes the backend resume_session.
  window.addEventListener("cmx:resume-row-clicked", (e: Event) => {
    const detail = (e as CustomEvent<{ sessionId: string }>).detail;
    mountAndResumeSession(detail.sessionId).catch(err =>
      console.warn("mountAndResumeSession failed:", err)
    );
  });

  // After hydrate, no row is auto-active (Plan 5 spec — user must explicitly
  // click a Resumable row to mount + resume). Layout module's focus model
  // takes over from here.
  setActiveSession(null);

  // Top-bar wiring.
  const sessionsNewBtn = document.getElementById("sessions-new-session") as HTMLButtonElement;
  sessionsNewBtn.addEventListener("click", () => {
    openNewSessionModal().catch(e => console.warn("openNewSessionModal failed:", e));
  });

  const settingsBtn = document.getElementById("settings") as HTMLButtonElement;
  settingsBtn.addEventListener("click", () => {
    openSettingsModal().catch(e => console.warn("openSettingsModal failed:", e));
  });

  const layoutSelect = document.getElementById("layout-mode") as HTMLSelectElement;
  // Sync the dropdown to the current layout state (set by hydrate).
  layoutSelect.value = layout.currentMode();
  layoutSelect.addEventListener("change", () => {
    layout.setLayoutMode(layoutSelect.value as LayoutMode);
  });

  // Per-session keystroke routing: listen on every visible terminal's onData.
  // Since we mount a separate xterm per session, the per-session onData is set
  // up inside sessions.ts when each xterm is created. The clipboard handlers
  // (Ctrl+V / Ctrl+C) live on each xterm's attachCustomKeyEventHandler — also
  // set up in sessions.ts. (See sessions.ts addSession; this is wired during
  // mountTerminal.)
  // Esc on Processing or Attention dispatches mark_interrupt for the active
  // session — also handled inside sessions.ts.

  // Re-render sidebar every 10s so "12s ago" labels stay current.
  setInterval(tickTimes, 10_000);

  // Tear down listeners on unload (defensive — Tauri WebView reload normally
  // discards the JS context anyway).
  window.addEventListener("beforeunload", () => {
    if (unlistenAdded) unlistenAdded();
    if (unlistenRemoved) unlistenRemoved();
  });

  // Plan 12: signal e2e specs that all click handlers are wired. waitForAppReady
  // checks for this marker rather than just static DOM, since static buttons
  // are present immediately but their listeners attach only at the end of this
  // function (after all async hydration).
  document.body.dataset.cmxReady = "1";
});
