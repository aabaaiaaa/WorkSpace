import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import {
  addSession,
  removeSession,
  setOnChange,
  getActiveSessionId,
  hydrateFromBackend,
  type SessionAddedPayload,
} from "./sessions";
import { renderSidebar } from "./sidebar";

let unlistenAdded: UnlistenFn | null = null;
let unlistenRemoved: UnlistenFn | null = null;

async function refreshHooksHealth(): Promise<void> {
  const label = document.getElementById("hooks-label");
  if (!label) return;
  try {
    const result: string = await invoke("hooks_health");
    label.textContent = `[hooks: ${result}]`;
  } catch {
    label.textContent = `[hooks: ?]`;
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

  // sessions.ts is the source of truth; sidebar.ts repaints whenever it changes.
  setOnChange(() => renderSidebar());

  refreshHooksHealth();

  // Click hooks label or window-focus → re-check.
  const hooksLabel = document.getElementById("hooks-label");
  if (hooksLabel) {
    hooksLabel.title = "Click to re-check";
    hooksLabel.addEventListener("click", () => { refreshHooksHealth(); });
  }
  window.addEventListener("focus", () => { refreshHooksHealth(); });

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

  // Bar event handlers.
  const cmdInput = document.getElementById("cmd") as HTMLInputElement;
  const argsInput = document.getElementById("args") as HTMLInputElement;
  const cwdInput = document.getElementById("cwd") as HTMLInputElement;
  const spawnBtn = document.getElementById("spawn") as HTMLButtonElement;
  const killBtn = document.getElementById("kill") as HTMLButtonElement;

  spawnBtn.addEventListener("click", async () => {
    const cmd = cmdInput.value.trim();
    if (!cmd) return;
    const args = argsInput.value.trim().length
      ? argsInput.value.trim().split(/\s+/)
      : [];
    const cwd = cwdInput.value.trim();
    const env: [string, string][] = [];
    try {
      // spawn_pty's session:added emit triggers the rest of the flow
      // (addSession → mount xterm → setActiveSession). We don't need to await
      // anything here besides the invoke.
      await invoke<string>("spawn_pty", { cmd, args, cwd, env, cols: 80, rows: 24 });
    } catch (e) {
      console.warn("spawn_pty failed:", e);
    }
  });

  killBtn.addEventListener("click", async () => {
    const active = getActiveSessionId();
    if (!active) return;
    try {
      await invoke("pty_kill", { sessionId: active });
    } catch (e) {
      console.warn("pty_kill failed:", e);
    }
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
  setInterval(renderSidebar, 10_000);

  // Tear down listeners on unload (defensive — Tauri WebView reload normally
  // discards the JS context anyway).
  window.addEventListener("beforeunload", () => {
    if (unlistenAdded) unlistenAdded();
    if (unlistenRemoved) unlistenRemoved();
  });
});
