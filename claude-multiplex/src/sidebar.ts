import { getAllSessions, getActiveSessionId, setActiveSession } from "./sessions";

const STATE_TITLES: Record<string, string> = {
  spawning: "starting",
  idle: "idle",
  processing: "processing",
  waiting: "waiting",
  attention: "needs input",
  closed: "closed",
  error: "exited with error",
};

export function renderSidebar(): void {
  const list = document.getElementById("session-list");
  if (!list) return;

  // Clear and rebuild. Per Plan 3 spec section 9 open question — full repaint
  // is fine at small N; switch to per-row updates if jank shows up at large N.
  list.innerHTML = "";

  const active = getActiveSessionId();
  const now = Date.now();

  for (const session of getAllSessions()) {
    const row = document.createElement("div");
    row.className = "session-row";
    row.dataset.sessionId = session.sessionId;
    if (session.sessionId === active) {
      row.classList.add("active");
    }
    if (session.lastState === "closed" || session.lastState === "error") {
      // Add `.fading` on the next animation frame so the CSS opacity transition
      // sees the change (1 → 0) rather than starting at 0 with no animation.
      requestAnimationFrame(() => row.classList.add("fading"));
    }
    row.addEventListener("click", () => {
      setActiveSession(session.sessionId);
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
    time.textContent = formatTimeSince(now - session.lastEventAtMs);
    line1.appendChild(time);

    row.appendChild(line1);

    const statusText = document.createElement("div");
    statusText.className = "row-status-text";
    statusText.textContent = STATE_TITLES[session.lastState] ?? session.lastState;
    row.appendChild(statusText);

    list.appendChild(row);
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
