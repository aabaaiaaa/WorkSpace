import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { mountTerminal, TerminalHandle } from "./terminal";
import {
  addSessionRow,
  updateSessionRow,
  removeSessionRow,
  refreshActiveHighlight,
} from "./sidebar";
import * as layout from "./layout";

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

export function getAllSessions(): SessionEntry[] {
  return [...sessions.values()].sort((a, b) => b.lastEventAtMs - a.lastEventAtMs);
}

export function findSession(sessionId: string): SessionEntry | undefined {
  return sessions.get(sessionId);
}

export function getActiveSessionId(): string | null {
  return activeSessionId;
}

export async function addSession(payload: SessionAddedPayload): Promise<void> {
  if (sessions.has(payload.session_id)) return;

  if (payload.state === "resumable") {
    // Lightweight: register entry without xterm or listeners. Resources are
    // mounted on demand when the user body-clicks the row (mountAndResumeSession).
    const entry: SessionEntry = {
      sessionId: payload.session_id,
      name: payload.name,
      paneEl: null as unknown as HTMLDivElement,
      termHandle: null as unknown as TerminalHandle,
      lastState: payload.state,
      claudeSessionId: payload.claude_session_id,
      addedAtMs: Date.now(),
      lastEventAtMs: payload.last_event_at_ms,
      unlistens: { data: () => {}, exit: () => {}, state: () => {} },
    };
    sessions.set(payload.session_id, entry);
    addSessionRow(entry);
    window.dispatchEvent(new CustomEvent("cmx:session-added", { detail: { sessionId: payload.session_id } }));
    return;
  }

  await mountLiveSession(payload);
}

async function mountLiveSession(
  payload: SessionAddedPayload,
): Promise<void> {
  // Plan 6: layout.ts owns pane placement. Create the paneEl detached;
  // layout.onSessionAdded() will append it to the panes container.
  const paneEl = document.createElement("div");
  paneEl.className = "pane live";
  paneEl.dataset.sessionId = payload.session_id;
  // NOTE: not appending to panesContainer here — layout module does that.

  const termHandle = mountTerminal(paneEl);
  // Expose the terminal handle on the pane element so e2e tests can read
  // the buffer (xterm's WebGL renderer paints to a canvas, leaving the
  // .xterm-rows DOM empty — there is no other way to inspect rendered text).
  (paneEl as unknown as { __cmxTerm: typeof termHandle.term }).__cmxTerm = termHandle.term;

  // Clipboard wiring per session (xterm intercepts Ctrl+V/Ctrl+C in WebView2;
  // route through Tauri clipboard plugin). Also Esc on Processing/Attention
  // dispatches mark_interrupt so the dot is a pure projection of state_store.
  termHandle.term.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    if (event.type !== "keydown") return true;

    if (event.key === "Escape" && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      const entry = sessions.get(payload.session_id);
      if (entry && (entry.lastState === "processing" || entry.lastState === "attention")) {
        invoke("mark_interrupt", { sessionId: payload.session_id }).catch(e =>
          console.warn("mark_interrupt failed:", e)
        );
      }
      return true; // forward Esc to PTY
    }

    if (!event.ctrlKey || event.shiftKey || event.altKey) return true;

    if (event.key === "v" || event.key === "V") {
      (async () => {
        try {
          const text = await readText();
          if (text) {
            const bytes = Array.from(new TextEncoder().encode(text));
            await invoke("pty_write", { sessionId: payload.session_id, data: bytes });
          }
        } catch (e) {
          console.warn("clipboard paste failed:", e);
        }
      })();
      return false;
    }

    if (event.key === "c" || event.key === "C") {
      const term = termHandle.term;
      if (term.hasSelection()) {
        (async () => {
          try {
            await writeText(term.getSelection());
            term.clearSelection();
          } catch (e) {
            console.warn("clipboard copy failed:", e);
          }
        })();
        return false;
      }
      return true;
    }

    return true;
  });

  // Pipe xterm keystrokes to the PTY for this session.
  termHandle.term.onData(async data => {
    const bytes = Array.from(new TextEncoder().encode(data));
    try {
      await invoke("pty_write", { sessionId: payload.session_id, data: bytes });
    } catch (e) {
      console.warn("pty_write failed:", e);
    }
  });

  // Keep the backend PTY's reported size in sync with what xterm is rendering.
  // FitAddon recomputes cols/rows on initial mount, window resize, and pane
  // swap (setActiveSession calls fit.fit()); xterm.js fires `onResize` whenever
  // those dimensions actually change. Without this, claude (and any other TUI)
  // formats output for the spawn-time hardcoded 80×24 while xterm renders at a
  // wider/taller pane size — cursor positioning lands in the wrong columns and
  // long lines wrap incorrectly.
  termHandle.term.onResize(({ cols, rows }) => {
    invoke("pty_resize", { sessionId: payload.session_id, cols, rows }).catch(e =>
      console.warn("pty_resize failed:", e)
    );
  });

  // Hydrate from backend scrollback BEFORE subscribing to pty:data so:
  //  - snapshot bytes are written into xterm first (correct visual order)
  //  - then we listen so any new chunks appear after the snapshot
  //  - then we mark_session_ready so the emitter thread starts pumping
  // This mirrors the spawn-time race fix from Plan 3 (mark_session_ready
  // gates the backend pump until listeners are wired).
  try {
    const snapshot: number[] = await invoke("get_scrollback", { sessionId: payload.session_id });
    if (snapshot.length > 0) {
      termHandle.term.write(new Uint8Array(snapshot));
    }
  } catch (e) {
    console.warn("get_scrollback failed:", e);
  }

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
      const prevState = entry.lastState;
      entry.lastState = e.payload.state;
      entry.claudeSessionId = e.payload.claude_session_id;
      entry.lastEventAtMs = Date.now();
      updateSessionRow(entry);
      layout.onSessionStateChanged(payload.session_id);
      // Plan 10: dispatch transition event for notifications + future subscribers.
      window.dispatchEvent(
        new CustomEvent("cmx:session-state-transition", {
          detail: { sessionId: payload.session_id, prevState, newState: e.payload.state },
        }),
      );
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
  addSessionRow(entry);
  window.dispatchEvent(new CustomEvent("cmx:session-added", { detail: { sessionId: payload.session_id } }));

  // Tell the backend the frontend listeners are ready. The emitter thread
  // is currently spin-waiting on this flag before it pumps PTY bytes; until
  // we send this, claude is sitting on a DSR query waiting for the response
  // we'd otherwise drop.
  try {
    await invoke("mark_session_ready", { sessionId: payload.session_id });
  } catch (e) {
    console.warn("mark_session_ready failed:", e);
  }

  setActiveSession(payload.session_id);
}

export async function mountAndResumeSession(sessionId: string): Promise<void> {
  const entry = sessions.get(sessionId);
  if (!entry) return;
  // If the entry already has a live xterm mounted, just focus it instead.
  if (entry.termHandle) return;

  // Layout.ts may have already created a Resumable placeholder paneEl.
  // If so, upgrade it in place. Otherwise create a fresh one (caller wasn't
  // going through layout — e.g., direct sidebar click on a Resumable row
  // when no pane exists for it yet).
  let paneEl = entry.paneEl as HTMLDivElement | null;
  if (paneEl) {
    paneEl.classList.remove("resumable");
    paneEl.classList.add("live");
    paneEl.innerHTML = ""; // remove placeholder content; xterm fills it
  } else {
    paneEl = document.createElement("div");
    paneEl.className = "pane live";
    paneEl.dataset.sessionId = sessionId;
    entry.paneEl = paneEl;
    // Plan 7 C3: layout owns pane placement. onSessionAdded triggers reconcile,
    // which appends entry.paneEl to panesContainer in the correct layout slot.
    window.dispatchEvent(new CustomEvent("cmx:session-added", { detail: { sessionId } }));
  }

  const termHandle = mountTerminal(paneEl);
  (paneEl as unknown as { __cmxTerm: typeof termHandle.term }).__cmxTerm = termHandle.term;

  // Clipboard wiring (Ctrl+V/Ctrl+C) — same as mountLiveSession.
  termHandle.term.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    if (event.type !== "keydown") return true;
    if (event.key === "Escape" && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      const e = sessions.get(sessionId);
      if (e && (e.lastState === "processing" || e.lastState === "attention")) {
        invoke("mark_interrupt", { sessionId }).catch(err =>
          console.warn("mark_interrupt failed:", err),
        );
      }
      return true;
    }
    if (!event.ctrlKey || event.shiftKey || event.altKey) return true;
    if (event.key === "v" || event.key === "V") {
      (async () => {
        try {
          const text = await readText();
          if (text) {
            const bytes = Array.from(new TextEncoder().encode(text));
            await invoke("pty_write", { sessionId, data: bytes });
          }
        } catch (e) {
          console.warn("clipboard paste failed:", e);
        }
      })();
      return false;
    }
    if (event.key === "c" || event.key === "C") {
      const term = termHandle.term;
      if (term.hasSelection()) {
        (async () => {
          try {
            await writeText(term.getSelection());
            term.clearSelection();
          } catch (e) {
            console.warn("clipboard copy failed:", e);
          }
        })();
        return false;
      }
      return true;
    }
    return true;
  });

  termHandle.term.onData(async data => {
    const bytes = Array.from(new TextEncoder().encode(data));
    try {
      await invoke("pty_write", { sessionId, data: bytes });
    } catch (e) {
      console.warn("pty_write failed:", e);
    }
  });

  termHandle.term.onResize(({ cols, rows }) => {
    invoke("pty_resize", { sessionId, cols, rows }).catch(e =>
      console.warn("pty_resize failed:", e),
    );
  });

  // Subscribe per-session listeners.
  const unlistenData = await listen<number[]>(`pty:data:${sessionId}`, e => {
    termHandle.term.write(new Uint8Array(e.payload));
  });
  const unlistenExit = await listen(`pty:exit:${sessionId}`, () => {
    termHandle.term.writeln("\r\n[process exited]");
    termHandle.term.options.cursorBlink = false;
    termHandle.term.write("\x1b[?25l");
  });
  const unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${sessionId}`,
    e => {
      const updated = sessions.get(sessionId);
      if (!updated) return;
      const prevState = updated.lastState;
      updated.lastState = e.payload.state;
      updated.claudeSessionId = e.payload.claude_session_id;
      updated.lastEventAtMs = Date.now();
      updateSessionRow(updated);
      layout.onSessionStateChanged(sessionId);
      window.dispatchEvent(
        new CustomEvent("cmx:session-state-transition", {
          detail: { sessionId, prevState, newState: e.payload.state },
        }),
      );
    },
  );

  // Mutate the existing entry in place.
  entry.paneEl = paneEl;
  entry.termHandle = termHandle;
  entry.unlistens = { data: unlistenData, exit: unlistenExit, state: unlistenState };

  // Trigger backend resume — backend spawns PTY, dispatches ResumeClicked.
  // Plan 11: pass current term dimensions so claude's welcome banner is
  // emitted at the actual pane width (a later fit.fit() can only resize the
  // canvas — historical lines stay at the spawn-time cols).
  try {
    await invoke("resume_session", {
      sessionId,
      cols: termHandle.term.cols,
      rows: termHandle.term.rows,
    });
  } catch (e) {
    console.warn("resume_session failed:", e);
  }

  // Mark session ready so backend's emitter thread starts pumping.
  try {
    await invoke("mark_session_ready", { sessionId });
  } catch (e) {
    console.warn("mark_session_ready failed:", e);
  }

  setActiveSession(sessionId);

  // Plan 11: the pane was upgraded in place from the Resumable placeholder, so
  // its xterm initial fit ran while the placeholder still controlled flexbox
  // sizing. Dispatch a window resize once the layout has settled so all panes
  // (including this one) refit to their current grid-slot dimensions.
  requestAnimationFrame(() => {
    try { termHandle.fit.fit(); } catch { /* no-op */ }
    window.dispatchEvent(new Event("resize"));
  });
  setTimeout(() => {
    try { termHandle.fit.fit(); } catch { /* no-op */ }
    window.dispatchEvent(new Event("resize"));
  }, 80);
}

export function setActiveSession(sessionId: string | null): void {
  activeSessionId = sessionId;
  if (sessionId) {
    layout.focusPane(sessionId);
  }
  refreshActiveHighlight();
}

export function removeSession(sessionId: string): void {
  const entry = sessions.get(sessionId);
  if (!entry) return;

  entry.unlistens.data();
  entry.unlistens.exit();
  entry.unlistens.state();
  // Resumable rows that have never been mounted (paneEl/termHandle were
  // initialized to null in addSession's lightweight branch) have nothing
  // to dispose. Only dispose if the live mount actually happened.
  if (entry.termHandle) {
    entry.termHandle.term.dispose();
  }
  if (entry.paneEl) {
    entry.paneEl.remove();
  }
  sessions.delete(sessionId);
  removeSessionRow(sessionId);
  window.dispatchEvent(new CustomEvent("cmx:session-removed", { detail: { sessionId } }));

  if (activeSessionId === sessionId) {
    // Switch to most-recently-active surviving session, or null if none left.
    const survivors = getAllSessions();
    setActiveSession(survivors.length > 0 ? survivors[0].sessionId : null);
  }
}

export async function hydrateFromBackend(): Promise<void> {
  // On app load (or WebView reload), pull the current session list from the
  // backend (Tauri Rust process keeps the Store alive across reloads, and
  // also seeds the store with Resumable records from disk on cold start)
  // and register each one. Live records get the full mount; Resumable
  // records take the lightweight path and stay inactive until the user
  // body-clicks to resume.
  const infos: SessionAddedPayload[] = await invoke("list_sessions");
  for (const info of infos) {
    await addSession(info);
  }
  // Plan 5: do NOT auto-activate any row on hydrate. main.ts calls
  // setActiveSession(null) after this returns. The user must explicitly
  // click a Resumable row to mount + resume it. Auto-activation would
  // also crash on Resumable rows (paneEl=null until mounted).
}
