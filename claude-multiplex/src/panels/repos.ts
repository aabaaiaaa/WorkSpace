import { invoke } from "@tauri-apps/api/core";

export type RepoKind = "git" | "folder";

export interface RepoSource {
  type: "manual" | "scan";
  root_id?: string;
}

export interface RepoEntryView {
  id: string;
  path: string;
  name: string;
  kind: RepoKind;
  addedAtMs: number;
  source: RepoSource;
  exists: boolean;
}

export interface DirEntryView {
  name: string;
  path: string;
}

let treeContainer: HTMLElement | null = null;
let entries: RepoEntryView[] = [];
let selectedPath: string | null = null;

export async function hydrateReposPanel(container: HTMLElement): Promise<void> {
  treeContainer = container;
  await reloadEntries();
}

export function selectedFolder(): { path: string } | null {
  return selectedPath ? { path: selectedPath } : null;
}

async function reloadEntries(): Promise<void> {
  try {
    entries = await invoke<RepoEntryView[]>("list_repos");
  } catch (e) {
    console.warn("list_repos failed:", e);
    entries = [];
  }
  renderTree();
}

function renderTree(): void {
  if (!treeContainer) return;
  treeContainer.innerHTML = "";
  for (const entry of entries) {
    treeContainer.appendChild(buildRepoRow(entry));
  }
}

function buildRepoRow(entry: RepoEntryView): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "repo-row";
  if (!entry.exists) row.classList.add("missing");
  row.dataset.repoId = entry.id;
  row.dataset.path = entry.path;

  const header = document.createElement("div");
  header.className = "repo-row-header";
  header.innerHTML = `
    <span class="row-chevron" data-action="toggle">▸</span>
    <span class="row-icon ${entry.kind}">${entry.kind === "git" ? "⎇" : "▢"}</span>
    <span class="row-name">${escapeHtml(entry.name)}</span>
  `;
  row.appendChild(header);

  const sub = document.createElement("div");
  sub.className = "row-path";
  sub.textContent = entry.path;
  row.appendChild(sub);

  return row;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export async function refresh(): Promise<void> {
  await reloadEntries();
}
