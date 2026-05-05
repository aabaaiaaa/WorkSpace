import { invoke } from "@tauri-apps/api/core";
import { findSession, getAllSessions, type SessionEntry } from "./sessions";
import { mountAndResumeSession } from "./sessions";
import { openSlotPicker, type SlotCandidate } from "./modals/slot_picker";

// SessionEntry and mountAndResumeSession are imported now for use in T15–T17;
// suppress unused-locals errors until those tasks land.
void (null as unknown as SessionEntry);
void mountAndResumeSession;
// openSlotPicker is used in T16 (assignSessionToSlot); referenced here to
// keep the import live.
void openSlotPicker;

export type LayoutMode = "auto" | "fixed_1x2" | "fixed_2x2" | "fixed_3x3";

export interface LayoutState {
  mode: LayoutMode;
  assignments: (string | null)[];
}

let state: LayoutState = { mode: "auto", assignments: [] };
let focusedSessionId: string | null = null;
let panesContainer: HTMLElement | null = null;
let saveTimer: number | null = null;

/**
 * Load layout state from disk, validate against existing sessions,
 * and reconcile the panes container.
 */
export async function hydrateLayoutState(container: HTMLElement): Promise<void> {
  panesContainer = container;
  try {
    const loaded = await invoke<LayoutState>("get_layout_state");
    state = loaded;
  } catch (e) {
    console.warn("get_layout_state failed; using default:", e);
    state = { mode: "auto", assignments: [] };
  }
  // Validate assignments — drop any that reference unknown sessions.
  state.assignments = state.assignments.map(id => (id && findSession(id) ? id : null));
  rerender();
}

export function currentMode(): LayoutMode {
  return state.mode;
}

export function setLayoutMode(mode: LayoutMode): void {
  if (state.mode === mode) return;
  state.mode = mode;
  // Resize the assignments array for the new mode.
  if (mode !== "auto") {
    const slotCount = slotsForMode(mode);
    while (state.assignments.length < slotCount) state.assignments.push(null);
    state.assignments.length = slotCount;
  }
  rerender();
  persistLayout();
}

export function focusedSession(): string | null {
  return focusedSessionId;
}

function persistLayout(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    invoke("save_layout_state", { layout: state }).catch(e =>
      console.warn("save_layout_state failed:", e),
    );
    saveTimer = null;
  }, 250);
}

function slotsForMode(mode: LayoutMode): number {
  switch (mode) {
    case "fixed_1x2": return 2;
    case "fixed_2x2": return 4;
    case "fixed_3x3": return 9;
    default: return 0;
  }
}

function gridClassForMode(mode: LayoutMode): string {
  switch (mode) {
    case "fixed_1x2": return "grid-1x2";
    case "fixed_2x2": return "grid-2x2";
    case "fixed_3x3": return "grid-3x3";
    default: return "grid-1x1";
  }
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

function renderAuto(): void {
  // Implemented in Task 15
}

function renderFixed(): void {
  // gridClassForMode is used here in T16; reference it now to keep it live.
  void gridClassForMode;
  // Implemented in Task 16
}

// Stubs for downstream tasks.
export function onSessionAdded(_sessionId: string): void {
  // Implemented in Task 18
}

export function onSessionRemoved(_sessionId: string): void {
  // Implemented in Task 18
}

export function onSessionStateChanged(_sessionId: string): void {
  // Implemented in Task 18
}

export function handleSidebarClick(_sessionId: string): void {
  // Implemented in Task 20
}

export function highlightPaneForRow(_sessionId: string, _on: boolean): void {
  // Implemented in Task 20
}

export function focusPane(_sessionId: string): void {
  // Implemented in Task 19
}

export function assignSessionToSlot(_sessionId: string, _slotIdx: number): void {
  // Implemented in Task 16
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
