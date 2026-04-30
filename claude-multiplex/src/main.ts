import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { mountTerminal, TerminalHandle } from "./terminal";
import { tryHandleImagePaste } from "./paste";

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
let termHandle: TerminalHandle | null = null;

async function spawnSession(args: SpawnArgs): Promise<void> {
  if (sessionId) {
    await killSession();
  }
  sessionId = await invoke<string>("spawn_pty", args as unknown as Record<string, unknown>);

  unlistenData = await listen<number[]>(`pty:data:${sessionId}`, e => {
    if (!termHandle) return;
    termHandle.term.write(new Uint8Array(e.payload));
  });

  unlistenExit = await listen(`pty:exit:${sessionId}`, () => {
    if (termHandle) {
      termHandle.term.writeln("\r\n[process exited]");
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
  if (unlistenData) { unlistenData(); unlistenData = null; }
  if (unlistenExit) { unlistenExit(); unlistenExit = null; }
  sessionId = null;
}

function getCols(): number { return termHandle?.term.cols ?? 80; }
function getRows(): number { return termHandle?.term.rows ?? 24; }

window.addEventListener("DOMContentLoaded", () => {
  const termContainer = document.getElementById("term");
  if (!termContainer) throw new Error("missing #term");
  termHandle = mountTerminal(termContainer);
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
    const env: [string, string][] = [
      ["CLAUDE_MULTIPLEX_SESSION_ID", "spike-session"],
    ];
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

  // Image paste: intercept on the term container (where xterm receives focus events).
  termContainer.addEventListener("paste", async (ev) => {
    if (!sessionId) return;
    const result = await tryHandleImagePaste(ev as ClipboardEvent, sessionId);
    if (!result) return; // not an image; let xterm handle text paste normally
    ev.preventDefault();
    // Inject @<path> + space into the PTY as if the user had typed it.
    const text = `@${result.path} `;
    const bytes = Array.from(new TextEncoder().encode(text));
    try {
      await invoke("pty_write", { sessionId, data: bytes });
      termHandle!.term.writeln(`\r\n[paste: ${result.filename} attached as @<path>]`);
    } catch (e) {
      console.warn("paste injection failed:", e);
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
