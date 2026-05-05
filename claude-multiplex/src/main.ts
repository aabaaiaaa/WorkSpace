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

// Devtools helpers exposed on window so users can install/uninstall hooks and
// see the [hooks: ...] label update immediately.
(window as unknown as Record<string, unknown>).refreshHooksHealth = refreshHooksHealth;
(window as unknown as Record<string, unknown>).installHooks = async () => {
  await invoke("install_hooks");
  await refreshHooksHealth();
};
(window as unknown as Record<string, unknown>).uninstallHooks = async () => {
  await invoke("uninstall_hooks");
  await refreshHooksHealth();
};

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
    addSession(e.payload, panes);
  });

  unlistenRemoved = await listen<{ session_id: string }>("session:removed", e => {
    removeSession(e.payload.session_id);
  });

  // Hydrate from backend (after WebView reloads, the Rust process still has the
  // Store; rebuild SessionEntry + xterm for each).
  await hydrateFromBackend(panes);
  hydrateSidebar();

  // Plan 6: hydrate layout state and reconcile panes.
  await layout.hydrateLayoutState(panes);

  // Resumable rows dispatch this event when body-clicked. mountAndResumeSession
  // creates the xterm/pane/listeners and invokes the backend resume_session.
  window.addEventListener("cmx:resume-row-clicked", (e: Event) => {
    const detail = (e as CustomEvent<{ sessionId: string }>).detail;
    mountAndResumeSession(detail.sessionId, panes).catch(err =>
      console.warn("mountAndResumeSession failed:", err)
    );
  });

  // After hydrate, no row is auto-active (Plan 5 spec — user must explicitly
  // click a Resumable row to mount + resume). Layout module's focus model
  // takes over from here.
  setActiveSession(null);

  // Top-bar wiring.
  const newSessionBtn = document.getElementById("new-session") as HTMLButtonElement;
  newSessionBtn.addEventListener("click", () => {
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
});
