import { invoke } from "@tauri-apps/api/core";

interface PanelState {
  sidebarWidthPx: number;
  repoPanelRatio: number;
}

const MIN_SIDEBAR_PX = 180;
const MAX_SIDEBAR_PX = 600;
const MIN_RATIO = 0.2;
const MAX_RATIO = 0.8;

let state: PanelState = { sidebarWidthPx: 250, repoPanelRatio: 0.6 };
let saveTimer: number | null = null;

export async function hydrateResizeHandles(): Promise<void> {
  try {
    state = await invoke<PanelState>("get_panel_state");
  } catch (e) {
    console.warn("get_panel_state failed; using defaults:", e);
  }
  applyState();

  const horizontal = document.getElementById("resize-horizontal");
  const vertical = document.getElementById("resize-vertical");
  if (horizontal) wireHorizontal(horizontal);
  if (vertical) wireVertical(vertical);
}

function applyState(): void {
  document.documentElement.style.setProperty("--cmx-sidebar-width", `${state.sidebarWidthPx}px`);
  document.documentElement.style.setProperty(
    "--cmx-repos-height",
    `${(state.repoPanelRatio * 100).toFixed(2)}%`,
  );
}

function persist(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    invoke("save_panel_state", { state }).catch(e => console.warn("save_panel_state failed:", e));
    saveTimer = null;
  }, 250);
}

function wireHorizontal(handle: HTMLElement): void {
  handle.addEventListener("mousedown", e => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = state.sidebarWidthPx;
    const onMove = (mv: MouseEvent) => {
      const delta = mv.clientX - startX;
      const next = clamp(startWidth + delta, MIN_SIDEBAR_PX, MAX_SIDEBAR_PX);
      state.sidebarWidthPx = next;
      applyState();
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      persist();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
}

function wireVertical(handle: HTMLElement): void {
  handle.addEventListener("mousedown", e => {
    e.preventDefault();
    const sidebar = document.getElementById("sidebar");
    if (!sidebar) return;
    const rect = sidebar.getBoundingClientRect();
    const startRatio = state.repoPanelRatio;
    const startY = e.clientY;
    const onMove = (mv: MouseEvent) => {
      const delta = mv.clientY - startY;
      const ratioDelta = delta / rect.height;
      const next = clamp(startRatio + ratioDelta, MIN_RATIO, MAX_RATIO);
      state.repoPanelRatio = next;
      applyState();
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      persist();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
