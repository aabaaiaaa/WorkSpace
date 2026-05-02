import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { mountTerminal, TerminalHandle } from "./terminal";

export interface SessionAddedPayload {
  session_id: string;
  name: string;
  state: string;
  claude_session_id: string | null;
  last_event_at_ms: number;
}

export interface SessionEntry {
  sessionId: string;
  name: string;
  paneEl: HTMLDivElement;
  termHandle: TerminalHandle;
  lastState: string;
  claudeSessionId: string | null;
  addedAtMs: number;
  lastEventAtMs: number;
  unlistens: {
    data: UnlistenFn;
    exit: UnlistenFn;
    state: UnlistenFn;
  };
}

const sessions = new Map<string, SessionEntry>();
let activeSessionId: string | null = null;

// Callback invoked whenever the session list, an entry's state, or active
// session changes. main.ts wires this to sidebar.renderSidebar() so the sidebar
// stays in sync with sessions.ts as the source of truth.
let onChange: () => void = () => {};
export function setOnChange(cb: () => void) { onChange = cb; }

export function getAllSessions(): SessionEntry[] {
  return [...sessions.values()].sort((a, b) => b.lastEventAtMs - a.lastEventAtMs);
}

export function findSession(sessionId: string): SessionEntry | undefined {
  return sessions.get(sessionId);
}

export function getActiveSessionId(): string | null {
  return activeSessionId;
}

export async function addSession(
  payload: SessionAddedPayload,
  panesContainer: HTMLElement,
): Promise<void> {
  if (sessions.has(payload.session_id)) {
    // Already added (defensive against duplicate session:added events). No-op.
    return;
  }

  // Mount a fresh xterm into a hidden pane div.
  const paneEl = document.createElement("div");
  paneEl.className = "pane";
  paneEl.dataset.sessionId = payload.session_id;
  paneEl.style.display = "none";
  panesContainer.appendChild(paneEl);

  const termHandle = mountTerminal(paneEl);

  // Subscribe per-session listeners.
  const unlistenData = await listen<number[]>(
    `pty:data:${payload.session_id}`,
    e => {
      termHandle.term.write(new Uint8Array(e.payload));
    },
  );

  const unlistenExit = await listen(`pty:exit:${payload.session_id}`, () => {
    termHandle.term.writeln("\r\n[process exited]");
    termHandle.term.options.cursorBlink = false;
    termHandle.term.write("\x1b[?25l");
  });

  const unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${payload.session_id}`,
    e => {
      console.log("[session:state]", payload.session_id, e.payload);
      const entry = sessions.get(payload.session_id);
      if (!entry) return;
      entry.lastState = e.payload.state;
      entry.claudeSessionId = e.payload.claude_session_id;
      entry.lastEventAtMs = Date.now();
      onChange();
    },
  );

  const entry: SessionEntry = {
    sessionId: payload.session_id,
    name: payload.name,
    paneEl,
    termHandle,
    lastState: payload.state,
    claudeSessionId: payload.claude_session_id,
    addedAtMs: Date.now(),
    lastEventAtMs: payload.last_event_at_ms,
    unlistens: { data: unlistenData, exit: unlistenExit, state: unlistenState },
  };
  sessions.set(payload.session_id, entry);

  setActiveSession(payload.session_id);
  onChange();
}

export function setActiveSession(sessionId: string | null): void {
  // Hide previous active pane.
  if (activeSessionId) {
    const prev = sessions.get(activeSessionId);
    if (prev) prev.paneEl.style.display = "none";
  }

  // Show new active pane.
  activeSessionId = sessionId;
  if (sessionId) {
    const next = sessions.get(sessionId);
    if (next) {
      next.paneEl.style.display = "block";
      next.termHandle.fit.fit();
      next.termHandle.term.focus();
    }
  }

  onChange();
}

export function removeSession(sessionId: string): void {
  const entry = sessions.get(sessionId);
  if (!entry) return;

  entry.unlistens.data();
  entry.unlistens.exit();
  entry.unlistens.state();
  entry.termHandle.term.dispose();
  entry.paneEl.remove();
  sessions.delete(sessionId);

  if (activeSessionId === sessionId) {
    // Switch to most-recently-active surviving session, or null if none left.
    const survivors = getAllSessions();
    setActiveSession(survivors.length > 0 ? survivors[0].sessionId : null);
  } else {
    onChange();
  }
}

export async function hydrateFromBackend(panesContainer: HTMLElement): Promise<void> {
  // On app load (or WebView reload), pull the current session list from the
  // backend (Tauri Rust process keeps the Store alive across reloads) and
  // rebuild SessionEntry / xterm / listeners for each.
  const infos: SessionAddedPayload[] = await invoke("list_sessions");
  for (const info of infos) {
    await addSession(info, panesContainer);
  }
  // Most-recent first (already sorted by backend); make it active.
  if (infos.length > 0) {
    setActiveSession(infos[0].session_id);
  }
}
