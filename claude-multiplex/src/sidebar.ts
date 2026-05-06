import { getAllSessions, getActiveSessionId, type SessionEntry } from "./sessions";
import { invoke } from "@tauri-apps/api/core";
import * as layout from "./layout";

const STATE_TITLES: Record<string, string> = {
  spawning: "starting",
  idle: "idle",
  processing: "processing",
  waiting: "waiting",
  attention: "needs input",
  closed: "closed",
  error: "exited with error",
  resumable: "click to resume",
};

const rowEls = new Map<string, HTMLElement>();

function buildRow(session: SessionEntry): HTMLElement {
  const row = document.createElement("div");
  row.className = "session-row";
  row.dataset.sessionId = session.sessionId;
  row.dataset.uniq = crypto.randomUUID();
  row.addEventListener("click", () => {
    if (session.lastState === "resumable") {
      // Resumable rows resume on body click. The actual mount + invoke is
      // handled by sessions.ts (which has the panes container + listener
      // setup). We dispatch a custom event so sidebar.ts stays UI-only.
      window.dispatchEvent(
        new CustomEvent("cmx:resume-row-clicked", { detail: { sessionId: session.sessionId } })
      );
    } else {
      // Plan 8: uniform path — show on grid (handles already-on-grid + hidden + auto-jump).
      layout.showSessionInGrid(session.sessionId);
    }
  });
  row.addEventListener("mouseenter", () => {
    layout.highlightPaneForRow(session.sessionId, true);
  });
  row.addEventListener("mouseleave", () => {
    layout.highlightPaneForRow(session.sessionId, false);
  });

  const line1 = document.createElement("div");
  line1.className = "row-line-1";

  const dot = document.createElement("span");
  dot.className = `row-dot state-${session.lastState}`;
  line1.appendChild(dot);

  const name = document.createElement("span");
  name.className = "row-name";
  name.textContent = session.name;
  line1.appendChild(name);

  const time = document.createElement("span");
  time.className = "row-time";
  time.textContent = formatTimeSince(Date.now() - session.lastEventAtMs);
  line1.appendChild(time);

  const close = document.createElement("span");
  close.className = "row-close";
  close.textContent = "×";
  close.title = "Close session";
  close.addEventListener("click", e => {
    e.stopPropagation();
    invoke("close_session", { sessionId: session.sessionId }).catch(err =>
      console.warn("close_session failed:", err)
    );
  });
  line1.appendChild(close);

  row.appendChild(line1);

  const statusText = document.createElement("div");
  statusText.className = "row-status-text";
  statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;
  row.appendChild(statusText);

  return row;
}

function applyState(row: HTMLElement, session: SessionEntry, active: string | null) {
  const dot = row.querySelector(".row-dot")!;
  dot.className = `row-dot state-${session.lastState}`;

  const statusText = row.querySelector(".row-status-text")!;
  statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;

  const time = row.querySelector(".row-time")!;
  time.textContent = formatTimeSince(Date.now() - session.lastEventAtMs);

  if (session.sessionId === active) row.classList.add("active");
  else row.classList.remove("active");

  if (session.lastState === "resumable") row.classList.add("resumable");
  else row.classList.remove("resumable");

  if (session.lastState === "closed" || session.lastState === "error") {
    requestAnimationFrame(() => row.classList.add("fading"));
  }
}

export function addSessionRow(session: SessionEntry): void {
  const list = document.getElementById("session-list");
  if (!list) return;
  const row = buildRow(session);
  rowEls.set(session.sessionId, row);
  list.appendChild(row);
  applyState(row, session, getActiveSessionId());
  refreshSidebarHiddenState();
}

export function updateSessionRow(session: SessionEntry): void {
  const row = rowEls.get(session.sessionId);
  if (!row) return;
  applyState(row, session, getActiveSessionId());
  refreshSidebarHiddenState();
}

/**
 * Plan 8: dim sidebar rows for sessions that aren't currently in any layout slot.
 * Called by layout.ts after every state change that may affect grid membership.
 */
export function refreshSidebarHiddenState(): void {
  const assignments = layout.currentAssignments();
  const inGrid = new Set<string>();
  for (const a of assignments) {
    if (a) inGrid.add(a);
  }
  document.querySelectorAll<HTMLElement>(".session-row").forEach(row => {
    const id = row.dataset.sessionId ?? "";
    if (!id) return;
    row.classList.toggle("hidden-from-grid", !inGrid.has(id));
  });
}

export function removeSessionRow(sessionId: string): void {
  const row = rowEls.get(sessionId);
  if (!row) return;
  row.remove();
  rowEls.delete(sessionId);
}

export function refreshActiveHighlight(): void {
  // After setActiveSession, the two affected rows need their .active class updated.
  const active = getActiveSessionId();
  for (const [id, row] of rowEls) {
    if (id === active) row.classList.add("active");
    else row.classList.remove("active");
  }
}

export function tickTimes(): void {
  // Periodic refresh of the "12s ago" labels — touches only the .row-time text.
  const now = Date.now();
  for (const session of getAllSessions()) {
    const row = rowEls.get(session.sessionId);
    if (!row) continue;
    const time = row.querySelector(".row-time")!;
    time.textContent = formatTimeSince(now - session.lastEventAtMs);
  }
}

export function hydrateSidebar(): void {
  const list = document.getElementById("session-list");
  if (!list) return;
  list.innerHTML = "";
  rowEls.clear();
  for (const session of getAllSessions()) {
    addSessionRow(session);
  }
}

function formatTimeSince(ms: number): string {
  if (ms < 1000) return "now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d`;
}
