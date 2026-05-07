import { invoke } from "@tauri-apps/api/core";
import { findSession, getAllSessions, setActiveSession, type SessionEntry } from "./sessions";
import { mountAndResumeSession } from "./sessions";
import { openSlotPicker, type SlotCandidate } from "./modals/slot_picker";
import { refreshSidebarHiddenState as sidebarRefreshHidden } from "./sidebar";

// SessionEntry is referenced by helpers in T16/T17; suppress unused-locals
// errors until those tasks land.
void (null as unknown as SessionEntry);

export type LayoutMode = "auto" | "fixed_1x2" | "fixed_2x2" | "fixed_3x3";

const VALID_LAYOUT_MODES: readonly LayoutMode[] = ["auto", "fixed_1x2", "fixed_2x2", "fixed_3x3"] as const;

function isValidLayoutMode(value: unknown): value is LayoutMode {
  return typeof value === "string" && (VALID_LAYOUT_MODES as readonly string[]).includes(value);
}

export interface LayoutState {
  mode: LayoutMode;
  assignments: (string | null)[];
  currentPage: number;
  hiddenSessions: string[];
  sidebarCollapsed: boolean;
}

let state: LayoutState = { mode: "auto", assignments: [], currentPage: 0, hiddenSessions: [], sidebarCollapsed: false };
let focusedSessionId: string | null = null;
let panesContainer: HTMLElement | null = null;
let saveTimer: number | null = null;
let hydrating = true;

// Plan 8: Auto-mode per-page cap, refreshed from settings on hydrate and on cmx:settings-changed.
let autoGridCap: number = 9;  // 3x3 default

/**
 * Load layout state from disk, validate against existing sessions,
 * and reconcile the panes container.
 */
export async function hydrateLayoutState(container: HTMLElement): Promise<void> {
  panesContainer = container;
  // Plan 8: load Auto grid cap from settings
  try {
    const settings = await invoke<{ default_auto_grid: string }>("get_settings");
    autoGridCap = parseAutoGrid(settings.default_auto_grid);
  } catch (e) {
    console.warn("get_settings (for auto grid cap) failed; using 3x3:", e);
    autoGridCap = 9;
  }
  try {
    const loaded = await invoke<LayoutState>("get_layout_state");
    state = loaded;
  } catch (e) {
    console.warn("get_layout_state failed; using default:", e);
    state = { mode: "auto", assignments: [], currentPage: 0, hiddenSessions: [], sidebarCollapsed: false };
  }
  // Defensive default for sidebarCollapsed (missing in older layout.json files).
  state.sidebarCollapsed = state.sidebarCollapsed ?? false;
  // C6: defend against future-version JSON downgrades — if mode isn't in the
  // allowed set (e.g. saved as fixed_4x4 by a future plan), reset to auto.
  if (!isValidLayoutMode(state.mode)) {
    console.warn("layout.json mode invalid; resetting to auto:", state.mode);
    state.mode = "auto";
  }
  // Validate assignments — drop any that reference unknown sessions.
  state.assignments = state.assignments.map(id => (id && findSession(id) ? id : null));
  // Plan 10: drop any hidden-session IDs that no longer correspond to a live session.
  state.hiddenSessions = state.hiddenSessions.filter(id => findSession(id) !== undefined);
  // Plan 10: skip sessions the user explicitly hid in a prior run.
  const known = new Set(state.assignments.filter((s): s is string => s !== null));
  const hidden = new Set(state.hiddenSessions);
  for (const session of getAllSessions()) {
    if (!known.has(session.sessionId) && !hidden.has(session.sessionId)) {
      state.assignments.push(session.sessionId);
    }
  }
  // Clamp currentPage to valid range.
  if (state.currentPage < 0) state.currentPage = 0;
  if (state.currentPage >= pageCount()) state.currentPage = pageCount() - 1;
  rerender();
  // Sidebar rows added during hydrateFromBackend ran refreshSidebarHiddenState
  // before assignments existed (so they all flagged hidden-from-grid). Refresh
  // now that assignments are populated.
  refreshSidebarHiddenState();
  // Plan 10 stage 1: subscribe to session events. Direct calls from sessions.ts
  // still happen too — the listeners are idempotent (the assignment-check guards).
  window.addEventListener("cmx:session-added", e => {
    const { sessionId } = (e as CustomEvent<{ sessionId: string }>).detail;
    if (state.assignments.includes(sessionId)) return;
    onSessionAdded(sessionId);
  });
  window.addEventListener("cmx:session-removed", e => {
    const { sessionId } = (e as CustomEvent<{ sessionId: string }>).detail;
    onSessionRemoved(sessionId);
  });
  hydrating = false;
}

export function currentMode(): LayoutMode {
  return state.mode;
}

export function currentAssignments(): (string | null)[] {
  return state.assignments;
}

export function setLayoutMode(mode: LayoutMode): void {
  if (state.mode === mode) return;
  state.mode = mode;
  // Plan 8: assignments are a flat paginated array — preserve them across
  // mode changes. Auto compacts (drops nulls); Fixed pads to a page boundary
  // so slotsOnPage returns full pages with empty slots on the last page.
  if (mode === "auto") {
    state.assignments = state.assignments.filter(s => s !== null);
  } else {
    const sp = slotsPerPage();
    const remainder = state.assignments.length % sp;
    if (remainder > 0) {
      const padding = sp - remainder;
      for (let i = 0; i < padding; i++) state.assignments.push(null);
    }
    // If we had nothing assigned, the user still expects an empty page worth of slots.
    if (state.assignments.length === 0) {
      for (let i = 0; i < sp; i++) state.assignments.push(null);
    }
  }
  // Clamp currentPage to the new geometry's page count.
  if (state.currentPage >= pageCount()) state.currentPage = pageCount() - 1;
  if (state.currentPage < 0) state.currentPage = 0;
  rerender();
  persistLayout();
}

export function focusedSession(): string | null {
  return focusedSessionId;
}

export function isSidebarCollapsed(): boolean {
  return state.sidebarCollapsed;
}

export function setSidebarCollapsed(collapsed: boolean): void {
  if (state.sidebarCollapsed === collapsed) return;
  state.sidebarCollapsed = collapsed;
  persistLayout();
}

function persistLayout(): void {
  if (hydrating) return;
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    invoke("save_layout_state", { layout: state }).catch(e =>
      console.warn("save_layout_state failed:", e),
    );
    saveTimer = null;
  }, 250);
}

function gridClassForMode(mode: LayoutMode): string {
  switch (mode) {
    case "fixed_1x2": return "grid-1x2";
    case "fixed_2x2": return "grid-2x2";
    case "fixed_3x3": return "grid-3x3";
    default: return "grid-1x1";
  }
}

function autoSlotsPerPageCap(): number {
  return autoGridCap;
}

function slotsPerPage(): number {
  if (state.mode === "auto") return autoSlotsPerPageCap();
  if (state.mode === "fixed_1x2") return 2;
  if (state.mode === "fixed_2x2") return 4;
  return 9; // fixed_3x3
}

function pageCount(): number {
  return Math.max(1, Math.ceil(state.assignments.length / slotsPerPage()));
}

function pageOfSlot(slotIdx: number): number {
  return Math.floor(slotIdx / slotsPerPage());
}

function slotsOnPage(page: number): (string | null)[] {
  const sp = slotsPerPage();
  const start = page * sp;
  const slice = state.assignments.slice(start, start + sp);
  // Pad to slotsPerPage with nulls so reconcileSlots in Fixed mode renders empty slots.
  while (slice.length < sp) slice.push(null);
  return slice;
}

function parseAutoGrid(value: string): number {
  if (value === "1x2") return 2;
  if (value === "2x2") return 4;
  return 9; // "3x3" or unknown → default
}


// Auto / Fixed renderers — implemented in T15 / T16.
function rerender(): void {
  if (!panesContainer) return;
  if (state.mode === "auto") {
    renderAuto();
  } else {
    renderFixed();
  }
}

function gridClassForCount(n: number): string {
  if (n <= 1) return "grid-1x1";
  if (n === 2) return "grid-1x2";
  if (n <= 4) return "grid-2x2";
  if (n <= 6) return "grid-3x2";
  if (n <= 9) return "grid-3x3";
  return "grid-4x4";
}

// Returns the largest grid class allowed by the cap.
function capToGridClass(cap: number): string {
  if (cap <= 2) return "grid-1x2";
  if (cap <= 4) return "grid-2x2";
  return "grid-3x3";
}

// Limits a "natural" grid class (from gridClassForCount) to the cap.
function capGridClass(natural: string, cap: number): string {
  const order = ["grid-1x1", "grid-1x2", "grid-2x2", "grid-3x2", "grid-3x3", "grid-4x4"];
  const naturalIdx = order.indexOf(natural);
  const capStr = capToGridClass(cap);
  const capIdx = order.indexOf(capStr);
  if (naturalIdx < 0 || capIdx < 0) return capStr;
  return naturalIdx > capIdx ? capStr : natural;
}

// Auto-mode: returns the grid class for a specific page.
// Non-last pages are full → use the cap class. Last page scales using
// gridClassForCount on the count of sessions on that page, then capped.
function autoGridClassForPage(page: number): string {
  const cap = autoSlotsPerPageCap();
  const isLast = page === pageCount() - 1;
  if (!isLast) return capToGridClass(cap);
  const sessionsHere = slotsOnPage(page).filter(s => s !== null).length;
  const natural = gridClassForCount(sessionsHere);
  return capGridClass(natural, cap);
}

function renderAuto(): void {
  if (!panesContainer) return;
  const cls = autoGridClassForPage(state.currentPage);
  panesContainer.className = `panes ${cls}`;
  // Auto mode is dense (no nulls in valid state) but slotsOnPage pads to slotsPerPage —
  // filter to non-null sessionIds only for reconcilePanes (which doesn't render empty slots in Auto).
  const ids = slotsOnPage(state.currentPage).filter((s): s is string => s !== null);
  reconcilePanes(ids);
  renderPageNav();
}

function reconcilePanes(orderedSessionIds: string[]): void {
  if (!panesContainer) return;
  // Detach existing panes from the container (kept alive via SessionEntry.paneEl).
  // Then re-attach them in the order the layout dictates.
  panesContainer.innerHTML = "";
  for (const sessionId of orderedSessionIds) {
    const entry = findSession(sessionId);
    if (!entry) continue;
    let pane: HTMLDivElement | null = entry.paneEl;
    if (!pane) {
      pane = createResumablePanePlaceholder(entry);
      entry.paneEl = pane;
    }
    pane.style.display = ""; // Plan 6: layout owns visibility (clears Plan 5's display:none)
    panesContainer.appendChild(pane);
    attachRemoveButton(pane, sessionId);
    if (entry.termHandle) attachLiveClickHandler(pane, entry.sessionId);
    if (entry.termHandle) entry.termHandle.fit.fit();
  }
  applyFocusBorder();
}

function createResumablePanePlaceholder(entry: SessionEntry): HTMLDivElement {
  const pane = document.createElement("div");
  pane.className = "pane resumable";
  pane.dataset.sessionId = entry.sessionId;
  pane.innerHTML = `
    <div class="resumable-content">
      <div class="resumable-name">${escapeHtml(entry.name)}</div>
      <div class="resumable-hint">Click to resume</div>
    </div>
  `;
  pane.addEventListener("click", () => {
    if (pane.classList.contains("resumable")) {
      mountAndResumeSession(entry.sessionId).catch(err =>
        console.warn("mountAndResumeSession failed:", err),
      );
    }
  });
  return pane;
}

function applyFocusBorder(): void {
  if (!panesContainer) return;
  panesContainer.querySelectorAll<HTMLElement>(".pane.focused").forEach(el =>
    el.classList.remove("focused"),
  );
  if (focusedSessionId) {
    const pane = panesContainer.querySelector<HTMLElement>(
      `.pane[data-session-id="${focusedSessionId}"]`,
    );
    if (pane) pane.classList.add("focused");
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderFixed(): void {
  if (!panesContainer) return;
  panesContainer.className = `panes ${gridClassForMode(state.mode)}`;
  const slots = slotsOnPage(state.currentPage);
  const baseOffset = state.currentPage * slotsPerPage();
  reconcileSlots(slots, baseOffset);
  renderPageNav();
}

function reconcileSlots(slots: (string | null)[], baseOffset: number): void {
  if (!panesContainer) return;
  panesContainer.innerHTML = "";
  slots.forEach((sessionId, localIdx) => {
    const globalIdx = baseOffset + localIdx;
    if (sessionId) {
      const entry = findSession(sessionId);
      if (!entry) {
        // Stale assignment — clear and render an empty slot.
        state.assignments[globalIdx] = null;
        panesContainer!.appendChild(buildEmptySlot(globalIdx));
        persistLayout();
        return;
      }
      let pane: HTMLDivElement | null = entry.paneEl;
      if (!pane) {
        pane = createResumablePanePlaceholder(entry);
        entry.paneEl = pane;
      }
      pane.style.display = ""; // Plan 6: layout owns visibility (clears Plan 5's display:none)
      panesContainer!.appendChild(pane);
      attachRemoveButton(pane, sessionId);
      if (entry.termHandle) attachLiveClickHandler(pane, entry.sessionId);
      if (entry.termHandle) entry.termHandle.fit.fit();
    } else {
      panesContainer!.appendChild(buildEmptySlot(globalIdx));
    }
  });
  applyFocusBorder();
}

function buildEmptySlot(slotIdx: number): HTMLDivElement {
  const slot = document.createElement("div");
  slot.className = "pane empty";
  slot.dataset.slotIdx = String(slotIdx);
  const candidates = unassignedSessions();
  if (candidates.length === 0) {
    slot.classList.add("disabled");
    slot.innerHTML = `
      <div class="empty-content">
        <div class="empty-hint">＋ Empty slot</div>
        <div class="empty-detail">No unassigned sessions</div>
      </div>
    `;
  } else {
    slot.innerHTML = `
      <div class="empty-content">
        <div class="empty-hint">＋ Click to assign a session</div>
        <div class="empty-detail">${candidates.length} session(s) available</div>
      </div>
    `;
    slot.addEventListener("click", () => handleEmptySlotClick(slotIdx));
  }
  return slot;
}

async function handleEmptySlotClick(slotIdx: number): Promise<void> {
  const candidates = unassignedSessions();
  if (candidates.length === 0) return;
  const picked = await openSlotPicker(slotIdx, candidates);
  if (picked) {
    assignSessionToSlot(picked, slotIdx);
  }
}

export function onSessionAdded(sessionId: string): void {
  // Plan 8: both modes use a flat assignments array. Find first empty slot,
  // or append at the end (auto-grow page count if needed).
  // Plan 10: this function is now only called via the cmx:session-added event
  // listener, which is registered inside hydrateLayoutState AFTER panesContainer
  // is set. Pre-hydrate adds (during hydrateFromBackend) are caught by the
  // merge step at the end of hydrateLayoutState instead.
  if (state.assignments.includes(sessionId)) {
    // Already assigned (e.g., reset_session_state_for_test re-emitted) — no-op.
    rerender();
    return;
  }
  let idx = state.assignments.findIndex(s => s === null);
  if (idx < 0) {
    state.assignments.push(sessionId);
    idx = state.assignments.length - 1;
  } else {
    state.assignments[idx] = sessionId;
  }
  // Auto-jump to the page containing the new slot.
  const targetPage = pageOfSlot(idx);
  if (state.currentPage !== targetPage) {
    state.currentPage = targetPage;
    flashPageIndicator();
  }
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}

export function showSessionInGrid(sessionId: string): void {
  const entry = findSession(sessionId);
  if (!entry) return;
  state.hiddenSessions = state.hiddenSessions.filter(id => id !== sessionId);
  // Already in the grid: jump to its page and focus.
  const existing = state.assignments.indexOf(sessionId);
  if (existing >= 0) {
    const targetPage = pageOfSlot(existing);
    if (state.currentPage !== targetPage) {
      state.currentPage = targetPage;
      flashPageIndicator();
      persistLayout();
    }
    rerender();
    focusPane(sessionId);
    return;
  }
  // Hidden — assign to first empty slot, or append at the end.
  let idx = state.assignments.findIndex(s => s === null);
  if (idx < 0) {
    state.assignments.push(sessionId);
    idx = state.assignments.length - 1;
  } else {
    state.assignments[idx] = sessionId;
  }
  const targetPage = pageOfSlot(idx);
  if (state.currentPage !== targetPage) {
    state.currentPage = targetPage;
    flashPageIndicator();
  }
  rerender();
  focusPane(sessionId);
  refreshSidebarHiddenState();
  persistLayout();
}

export function removeSessionFromGrid(sessionId: string): void {
  const idx = state.assignments.indexOf(sessionId);
  if (idx < 0) return;
  state.assignments[idx] = null;
  if (state.mode === "auto") {
    compactAuto();
  }
  collapseEmptyPages();
  // Detach the pane from DOM (it's no longer assigned to a slot). Keep entry.paneEl
  // referenced so the xterm survives — we'll re-attach on next assignment.
  const entry = findSession(sessionId);
  if (entry?.paneEl?.parentNode) entry.paneEl.parentNode.removeChild(entry.paneEl);
  if (focusedSessionId === sessionId) focusedSessionId = null;
  if (state.currentPage >= pageCount()) {
    state.currentPage = pageCount() - 1;
    flashPageIndicator();
  }
  // Plan 10: record explicit hide so it persists across restart.
  if (!state.hiddenSessions.includes(sessionId)) {
    state.hiddenSessions.push(sessionId);
  }
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}

export function onSessionRemoved(sessionId: string): void {
  // Plan 10: drop the entry from hidden_sessions so closed-while-hidden IDs don't linger.
  state.hiddenSessions = state.hiddenSessions.filter(id => id !== sessionId);
  const idx = state.assignments.indexOf(sessionId);
  if (idx < 0) {
    // Wasn't in any slot (e.g., closed while hidden) — sidebar update only.
    if (focusedSessionId === sessionId) focusedSessionId = null;
    refreshSidebarHiddenState();
    persistLayout();
    return;
  }
  state.assignments[idx] = null;
  if (state.mode === "auto") {
    compactAuto();
  }
  collapseEmptyPages();
  if (focusedSessionId === sessionId) focusedSessionId = null;
  if (state.currentPage >= pageCount()) {
    state.currentPage = pageCount() - 1;
    flashPageIndicator();
  }
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}

export function onSessionStateChanged(_sessionId: string): void {
  // Auto mode: re-render if a Resumable session became live or vice versa.
  // (Cheap; full re-render only swaps DOM order.)
  rerender();
}

export function highlightPaneForRow(sessionId: string, on: boolean): void {
  if (!panesContainer) return;
  const pane = panesContainer.querySelector<HTMLElement>(
    `.pane[data-session-id="${sessionId}"]`,
  );
  if (!pane) return;
  if (on) pane.classList.add("row-hover-target");
  else pane.classList.remove("row-hover-target");
}

export function focusPane(sessionId: string): void {
  if (focusedSessionId === sessionId) return;
  focusedSessionId = sessionId;
  applyFocusBorder();
  // xterm focus
  const entry = findSession(sessionId);
  if (entry?.termHandle) {
    entry.termHandle.term.focus();
  }
  // Plan 6 spec: sidebar .active class follows the focused pane.
  // setActiveSession will call back into focusPane(sessionId), but the
  // early-return guard above (focusedSessionId === sessionId) already
  // matches at that point, so the recursion terminates immediately.
  setActiveSession(sessionId);
}

function attachLiveClickHandler(pane: HTMLElement, sessionId: string): void {
  if (pane.dataset.liveClickAttached === "true") return;
  pane.dataset.liveClickAttached = "true";
  pane.addEventListener("click", e => {
    if (pane.classList.contains("resumable")) return;
    if (pane.classList.contains("empty")) return;
    e.stopPropagation();
    focusPane(sessionId);
  });
}

export function assignSessionToSlot(sessionId: string, slotIdx: number): void {
  if (state.mode === "auto") return;
  if (slotIdx < 0 || slotIdx >= state.assignments.length) return;
  // If the session is already assigned to another slot, clear that one.
  const existingIdx = state.assignments.indexOf(sessionId);
  if (existingIdx >= 0 && existingIdx !== slotIdx) {
    state.assignments[existingIdx] = null;
  }
  state.assignments[slotIdx] = sessionId;
  rerender();
  persistLayout();
}

// Helpers used by later tasks.
export function unassignedSessions(): SlotCandidate[] {
  const assigned = new Set(state.assignments.filter((s): s is string => s !== null));
  return getAllSessions()
    .filter(s => !assigned.has(s.sessionId))
    .map(s => ({
      sessionId: s.sessionId,
      name: s.name,
      state: s.lastState,
    }));
}

// Plan 8: react to settings changes (auto grid cap re-page).
window.addEventListener("cmx:settings-changed", () => {
  invoke<{ default_auto_grid: string }>("get_settings")
    .then(s => {
      const newCap = parseAutoGrid(s.default_auto_grid);
      if (newCap !== autoGridCap) {
        autoGridCap = newCap;
        // Re-page: clamp currentPage to new pageCount.
        if (state.currentPage >= pageCount()) state.currentPage = pageCount() - 1;
        if (state.currentPage < 0) state.currentPage = 0;
        rerender();
        flashPageIndicator();
      }
    })
    .catch(e => console.warn("settings-changed handler failed:", e));
});

function flashPageIndicator(): void {
  if (!panesContainer) return;
  // Plan 8 fix: attach to #panes-wrap (parent), not #panes — rerender wipes
  // panesContainer.innerHTML and would kill the indicator before the animation
  // can play. CSS already gives #panes-wrap position:relative so absolute
  // positioning still centers correctly.
  const wrap = panesContainer.parentElement;
  if (!wrap) return;
  // Spam-click safety: drop any existing indicator before adding a new one.
  wrap.querySelectorAll(":scope > .page-indicator").forEach(el => el.remove());
  const ind = document.createElement("div");
  ind.className = "page-indicator";
  ind.textContent = `${state.currentPage + 1} / ${pageCount()}`;
  wrap.appendChild(ind);
  // The CSS animation runs once and ends with opacity 0; remove from DOM after the duration.
  window.setTimeout(() => ind.remove(), 1300);
}

function renderPageNav(): void {
  if (!panesContainer) return;
  const wrap = panesContainer.parentElement;
  if (!wrap) return;
  const prev = wrap.querySelector<HTMLElement>(".page-chevron.prev");
  const next = wrap.querySelector<HTMLElement>(".page-chevron.next");
  if (!prev || !next) return;
  // Wire click handlers exactly once.
  if (!prev.dataset.pgWired) {
    prev.dataset.pgWired = "true";
    // Suppress focus on mousedown so clicking chevrons doesn't steal xterm focus.
    prev.addEventListener("mousedown", e => e.preventDefault());
    prev.addEventListener("click", () => {
      if (state.currentPage > 0) {
        state.currentPage -= 1;
        flashPageIndicator();
        rerender();
        persistLayout();
      }
    });
  }
  if (!next.dataset.pgWired) {
    next.dataset.pgWired = "true";
    next.addEventListener("mousedown", e => e.preventDefault());
    next.addEventListener("click", () => {
      if (state.currentPage < pageCount() - 1) {
        state.currentPage += 1;
        flashPageIndicator();
        rerender();
        persistLayout();
      }
    });
  }
  const pages = pageCount();
  if (pages <= 1) {
    prev.classList.add("hidden");
    next.classList.add("hidden");
  } else {
    prev.classList.remove("hidden");
    next.classList.remove("hidden");
    prev.classList.toggle("disabled", state.currentPage === 0);
    next.classList.toggle("disabled", state.currentPage === pages - 1);
  }
}

function attachRemoveButton(pane: HTMLElement, sessionId: string): void {
  // Empty slots (the slot picker) don't get a − button. Resumable panes do —
  // user shouldn't have to resume just to hide.
  if (pane.classList.contains("empty")) return;
  // Dedup — element-scoped, since paneEls are re-attached across renders.
  if (pane.querySelector(":scope > .remove-btn")) return;
  const btn = document.createElement("button");
  btn.className = "remove-btn";
  btn.type = "button";
  btn.textContent = "−";
  btn.title = "Remove from grid (session stays alive)";
  btn.tabIndex = -1;
  btn.addEventListener("mousedown", e => e.preventDefault());
  btn.addEventListener("click", e => {
    e.stopPropagation();
    removeSessionFromGrid(sessionId);
  });
  pane.appendChild(btn);
}

function compactAuto(): void {
  state.assignments = state.assignments.filter(s => s !== null);
}

function collapseEmptyPages(): void {
  const sp = slotsPerPage();
  if (state.assignments.length === 0) return;
  const totalPages = Math.ceil(state.assignments.length / sp);
  const result: (string | null)[] = [];
  for (let p = 0; p < totalPages; p++) {
    const slots = state.assignments.slice(p * sp, (p + 1) * sp);
    if (slots.some(s => s !== null)) {
      result.push(...slots);
    }
    // else: page is fully empty, drop it
  }
  // Trim trailing nulls from the final page so we don't keep zombie empty pages.
  while (result.length > 0 && result[result.length - 1] === null) {
    result.pop();
  }
  state.assignments = result;
}

function refreshSidebarHiddenState(): void {
  sidebarRefreshHidden();
}
