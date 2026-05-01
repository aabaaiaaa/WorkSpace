import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { mountTerminal, TerminalHandle } from "./terminal";

interface SpawnArgs {
  cmd: string;
  args: string[];
  cwd: string;
  env: [string, string][];
  cols: number;
  rows: number;
}

let sessionId: string | null = null;
let unlistenData: UnlistenFn | null = null;
let unlistenExit: UnlistenFn | null = null;
let unlistenState: UnlistenFn | null = null;
let termHandle: TerminalHandle | null = null;
let lastState: string = "spawning";

const STATE_CLASSES = [
  "status-spawning", "status-idle", "status-processing",
  "status-waiting", "status-attention", "status-closed", "status-error",
];

function applyState(state: string, claudeSessionId: string | null) {
  const dot = document.getElementById("status-dot")!;
  STATE_CLASSES.forEach(c => dot.classList.remove(c));
  dot.classList.add(`status-${state}`);
  const titles: Record<string, string> = {
    spawning: "Starting…", idle: "Idle", processing: "Processing",
    waiting: "Waiting for prompt", attention: "Needs input",
    closed: "Closed", error: "Exited with error",
  };
  const base = titles[state] ?? state;
  dot.title = claudeSessionId ? `${base} · ${claudeSessionId}` : base;
}

async function refreshHooksHealth() {
  const label = document.getElementById("hooks-label")!;
  try {
    const result: string = await invoke("hooks_health");
    label.textContent = `[hooks: ${result}]`;
  } catch {
    label.textContent = `[hooks: ?]`;
  }
}

async function spawnSession(args: SpawnArgs): Promise<void> {
  if (sessionId) {
    await killSession();
    termHandle?.term.write("\r\n"); // blank-line separator before respawn output
  }
  // Detach stale state listener from the previous session (if any). We keep it
  // alive across killSession so it can receive the SessionEnd event; now we're
  // about to start fresh.
  if (unlistenState) { unlistenState(); unlistenState = null; }

  termHandle?.term.options && (termHandle.term.options.cursorBlink = true);
  termHandle?.term.write('\x1b[?25h'); // DECTCEM show cursor
  // No manual applyState — the dot is a pure projection of the state_store.
  // It will update when SessionStart fires (or stay at the previous session's
  // closed/error state during the brief window before).
  sessionId = await invoke<string>("spawn_pty", args as unknown as Record<string, unknown>);

  unlistenData = await listen<number[]>(`pty:data:${sessionId}`, e => {
    if (!termHandle) return;
    termHandle.term.write(new Uint8Array(e.payload));
  });

  unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${sessionId}`,
    e => {
      console.log("[session:state]", e.payload);
      lastState = e.payload.state;
      applyState(e.payload.state, e.payload.claude_session_id);
    }
  );

  unlistenExit = await listen(`pty:exit:${sessionId}`, () => {
    if (termHandle) {
      termHandle.term.writeln("\r\n[process exited]");
      termHandle.term.options.cursorBlink = false;
      termHandle.term.write('\x1b[?25l'); // DECTCEM hide cursor
    }
    sessionId = null;
  });
}

async function killSession(): Promise<void> {
  if (!sessionId) return;
  try {
    await invoke("pty_kill", { sessionId });
  } catch (e) {
    console.warn("kill failed (process may have already exited):", e);
  }
  // pty_kill itself dispatches SessionEnd through the state machine and emits
  // the resulting state change. We detach unlistenData/unlistenExit here, but
  // keep unlistenState alive so the SessionEnd → Closed event still updates the
  // dot. unlistenState is detached at the start of the next spawnSession.
  if (unlistenData) { unlistenData(); unlistenData = null; }
  if (unlistenExit) { unlistenExit(); unlistenExit = null; }
  sessionId = null;
}

function getCols(): number { return termHandle?.term.cols ?? 80; }
function getRows(): number { return termHandle?.term.rows ?? 24; }

// Devtools helpers exposed on window so users can install/uninstall hooks and
// see the [hooks: ...] label update immediately without a page reload.
(window as unknown as Record<string, unknown>).refreshHooksHealth = refreshHooksHealth;
(window as unknown as Record<string, unknown>).installHooks = async () => {
  await invoke("install_hooks");
  await refreshHooksHealth();
};
(window as unknown as Record<string, unknown>).uninstallHooks = async () => {
  await invoke("uninstall_hooks");
  await refreshHooksHealth();
};

window.addEventListener("DOMContentLoaded", () => {
  const termContainer = document.getElementById("term");
  if (!termContainer) throw new Error("missing #term");
  termHandle = mountTerminal(termContainer);
  // The dot's initial visual is set by the HTML's `class="status-dot status-spawning"`.
  // From here on, only state_store events drive the color.
  refreshHooksHealth();

  // Click the hooks label to re-check status (useful after manual settings.json edits).
  const hooksLabel = document.getElementById("hooks-label");
  if (hooksLabel) {
    hooksLabel.style.cursor = "pointer";
    hooksLabel.title = "Click to re-check";
    hooksLabel.addEventListener("click", () => { refreshHooksHealth(); });
  }

  // Re-check hooks when the window regains focus (e.g., user ran install_hooks
  // in another tool, edited settings.json by hand, or used the raw invoke
  // instead of installHooks() which auto-refreshes).
  window.addEventListener("focus", () => { refreshHooksHealth(); });

  // Ctrl+V / Ctrl+C interception: xterm consumes these keydown events in
  // WebView2 before the browser paste/copy events fire, so we must handle
  // them here and route through the Tauri clipboard plugin.
  termHandle.term.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    if (event.type !== "keydown") return true;

    // Esc on Processing or Attention: claude won't fire a Stop hook in either
    // case (Processing → tool interrupted, awaiting direction; Attention → user
    // dismissed a permission prompt without letting claude acknowledge).
    // Dispatch UserInterrupt through the state machine so the dot stays a pure
    // projection of state.
    if (event.key === "Escape" && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      console.log("[esc] sessionId=", sessionId, "lastState=", lastState);
      if (sessionId && (lastState === "processing" || lastState === "attention")) {
        console.log("[esc] dispatching mark_interrupt");
        invoke("mark_interrupt", { sessionId })
          .then(() => console.log("[esc] mark_interrupt ok"))
          .catch(e => console.warn("[esc] mark_interrupt failed:", e));
      } else {
        console.log("[esc] not dispatching (state not processing/attention)");
      }
      return true; // let xterm forward Esc to the PTY as normal
    }

    if (!event.ctrlKey || event.shiftKey || event.altKey) return true;

    if (event.key === "v" || event.key === "V") {
      // Paste: read clipboard text and write to PTY.
      (async () => {
        try {
          const text = await readText();
          if (text && sessionId) {
            const bytes = Array.from(new TextEncoder().encode(text));
            await invoke("pty_write", { sessionId, data: bytes });
          }
        } catch (e) {
          console.warn("clipboard paste failed:", e);
        }
      })();
      return false; // suppress xterm default
    }

    if (event.key === "c" || event.key === "C") {
      const term = termHandle!.term;
      if (term.hasSelection()) {
        // Copy selection to clipboard.
        (async () => {
          try {
            await writeText(term.getSelection());
            term.clearSelection();
          } catch (e) {
            console.warn("clipboard copy failed:", e);
          }
        })();
        return false; // suppress xterm default (which would send SIGINT)
      }
      return true; // no selection → let xterm send \x03 / SIGINT
    }

    return true;
  });

  termHandle.term.writeln("Claude Multiplex spike");
  termHandle.term.writeln('Use the bar above to spawn a command. Try "claude" with a working directory.');

  const cmdInput = document.getElementById("cmd") as HTMLInputElement;
  const argsInput = document.getElementById("args") as HTMLInputElement;
  const cwdInput = document.getElementById("cwd") as HTMLInputElement;
  const spawnBtn = document.getElementById("spawn") as HTMLButtonElement;
  const killBtn = document.getElementById("kill") as HTMLButtonElement;

  spawnBtn.addEventListener("click", async () => {
    const cmd = cmdInput.value.trim();
    if (!cmd) return;
    const argList = argsInput.value.trim().length
      ? argsInput.value.trim().split(/\s+/)
      : [];
    const cwd = cwdInput.value.trim();
    const env: [string, string][] = [];
    try {
      await spawnSession({
        cmd,
        args: argList,
        cwd,
        env,
        cols: getCols(),
        rows: getRows(),
      });
      termHandle!.term.focus();
    } catch (e) {
      termHandle!.term.writeln(`\r\n[spawn failed: ${e}]`);
    }
  });

  killBtn.addEventListener("click", async () => {
    await killSession();
    termHandle!.term.writeln("\r\n[killed]");
  });

  termHandle.term.onData(async data => {
    if (!sessionId) return;
    const bytes = Array.from(new TextEncoder().encode(data));
    try {
      await invoke("pty_write", { sessionId, data: bytes });
    } catch (e) {
      console.warn("pty_write failed:", e);
    }
  });

  window.addEventListener("resize", async () => {
    if (!sessionId) return;
    try {
      await invoke("pty_resize", { sessionId, cols: getCols(), rows: getRows() });
    } catch (e) {
      console.warn("pty_resize failed:", e);
    }
  });
});
