import { invoke } from "@tauri-apps/api/core";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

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
// Plan 10: search/filter state.
let filterText: string = "";
let expansionPreFilter: Set<string> | null = null;

export async function hydrateReposPanel(container: HTMLElement): Promise<void> {
  treeContainer = container;
  await reloadEntries();
  await preloadShallowChildren();

  const searchInput = document.getElementById("repos-search") as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener("focus", () => {
      preloadShallowChildren().catch(err => console.warn("preload failed:", err));
    });
    searchInput.addEventListener("input", () => {
      const next = searchInput.value;
      if (filterText === "" && next !== "" && expansionPreFilter === null) {
        expansionPreFilter = new Set(expanded);
      }
      if (filterText !== "" && next === "" && expansionPreFilter !== null) {
        expanded.clear();
        for (const p of expansionPreFilter) expanded.add(p);
        expansionPreFilter = null;
      }
      filterText = next;
      renderTree();
    });
  }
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

async function preloadShallowChildren(): Promise<void> {
  const promises = entries.map(async entry => {
    if (subdirCache.has(entry.path)) return;
    if (!entry.exists) return;
    try {
      const children = await invoke<DirEntryView[]>("list_subdirs", { path: entry.path });
      subdirCache.set(entry.path, children);
    } catch {
      // Don't poison the cache on errors.
    }
  });
  await Promise.all(promises);
}

function matchesFilter(text: string): boolean {
  if (filterText === "") return true;
  return text.toLowerCase().includes(filterText.toLowerCase());
}

function entryMatchesFilter(entry: RepoEntryView): boolean {
  if (matchesFilter(entry.name) || matchesFilter(entry.path)) return true;
  const children = subdirCache.get(entry.path) ?? [];
  return children.some(c => matchesFilter(c.name) || matchesFilter(c.path));
}

function renderTree(): void {
  if (!treeContainer) return;
  treeContainer.innerHTML = "";
  for (const entry of entries) {
    if (filterText !== "" && !entryMatchesFilter(entry)) continue;
    const rowEl = buildRepoRow(entry);
    treeContainer.appendChild(rowEl);

    // Plan 10: under filter, auto-add any repo whose pre-loaded child matches
    // to the expanded set so children render below.
    if (filterText !== "") {
      const children = subdirCache.get(entry.path) ?? [];
      const childMatches = children.some(c => matchesFilter(c.name) || matchesFilter(c.path));
      if (childMatches) expanded.add(entry.path);
    }

    // Re-attach children DOM if expanded. innerHTML="" wiped them, so this
    // must be idempotent across renderTree calls — not gated on toggleExpand.
    if (expanded.has(entry.path)) {
      const allChildren = subdirCache.get(entry.path) ?? [];
      // Under filter, only show children that match (or are under a matching parent).
      // If the parent name/path itself matches, show all its children.
      const parentMatches = filterText !== "" && (matchesFilter(entry.name) || matchesFilter(entry.path));
      const children = filterText === "" || parentMatches
        ? allChildren
        : allChildren.filter(c => matchesFilter(c.name) || matchesFilter(c.path));
      const headerEl = rowEl.querySelector<HTMLElement>(".repo-row-header");
      const chev = headerEl?.querySelector<HTMLElement>(".row-chevron");
      if (chev) chev.textContent = "▾";
      const childrenEl = document.createElement("div");
      childrenEl.className = "children";
      for (const c of children) {
        childrenEl.appendChild(buildDirRow(c));
      }
      rowEl.appendChild(childrenEl);
    }
  }
  applySelectionClasses();
  refreshNewSessionButton();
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
  // Click body → select. Chevron click is handled separately (Task 17).
  header.addEventListener("click", e => {
    const target = e.target as HTMLElement;
    if (target.dataset.action === "toggle") {
      toggleExpand(entry.path, header).catch(err => console.warn(err));
      e.stopPropagation();
      return;
    }
    selectFolder(entry.path);
    e.stopPropagation();
  });
  row.appendChild(header);

  const sub = document.createElement("div");
  sub.className = "row-path";
  sub.textContent = entry.path;
  row.appendChild(sub);

  // Plan 10: Open in File Explorer (hover button left of the remove button).
  const openBtn = document.createElement("button");
  openBtn.className = "open-explorer-btn";
  openBtn.type = "button";
  openBtn.textContent = "↗";
  openBtn.title = "Open in File Explorer";
  openBtn.tabIndex = -1;
  openBtn.addEventListener("mousedown", e => e.preventDefault());
  openBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      const exists = await invoke<boolean>("path_exists", { path: entry.path });
      if (!exists) {
        notifyMissingPath(entry.path);
        await refresh();
        return;
      }
      await invoke("open_in_file_explorer", { path: entry.path });
    } catch (err) {
      console.warn("open_in_file_explorer failed:", err);
    }
  });
  row.appendChild(openBtn);

  const termBtn = document.createElement("button");
  termBtn.className = "open-terminal-btn";
  termBtn.type = "button";
  termBtn.textContent = "⌨";
  termBtn.title = "Open terminal here";
  termBtn.tabIndex = -1;
  termBtn.addEventListener("mousedown", e => e.preventDefault());
  termBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      const exists = await invoke<boolean>("path_exists", { path: entry.path });
      if (!exists) {
        notifyMissingPath(entry.path);
        await refresh();
        return;
      }
      await invoke("open_terminal", { path: entry.path });
    } catch (err) {
      console.warn("open_terminal failed:", err);
    }
  });
  row.appendChild(termBtn);

  // Hover − to remove the entry from the list (does not delete from disk).
  const removeBtn = document.createElement("button");
  removeBtn.className = "remove-btn";
  removeBtn.type = "button";
  removeBtn.textContent = "−";
  removeBtn.title = "Remove from list";
  removeBtn.tabIndex = -1;
  removeBtn.addEventListener("mousedown", e => e.preventDefault());
  removeBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      await invoke("remove_repo", { id: entry.id });
    } catch (err) {
      console.warn("remove_repo failed:", err);
    }
    if (selectedPath === entry.path) {
      selectedPath = null;
    }
    await reloadEntries();
  });
  row.appendChild(removeBtn);

  return row;
}

function selectFolder(path: string): void {
  selectedPath = path;
  applySelectionClasses();
  refreshNewSessionButton();
}

function applySelectionClasses(): void {
  if (!treeContainer) return;
  treeContainer.querySelectorAll<HTMLElement>(".repo-row.selected, .dir-row.selected").forEach(el =>
    el.classList.remove("selected"),
  );
  if (!selectedPath) return;
  const sel = treeContainer.querySelector<HTMLElement>(`[data-path="${cssEscape(selectedPath)}"]`);
  if (sel) sel.classList.add("selected");
}

function cssEscape(s: string): string {
  // Minimal CSS-attribute-selector escaping for backslash + double-quote.
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function refreshNewSessionButton(): void {
  const btn = document.getElementById("repos-new-session") as HTMLButtonElement | null;
  if (!btn) return;
  if (selectedPath === null) {
    btn.disabled = true;
    return;
  }
  // Disable when the selection is a known repo entry whose path no longer
  // exists on disk. (Sub-folder rows aren't tracked in `entries`; assume
  // they're under an existing repo and let spawn surface any error.)
  const matched = entries.find(e => e.path === selectedPath);
  btn.disabled = matched ? !matched.exists : false;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export async function refresh(): Promise<void> {
  await reloadEntries();
  await preloadShallowChildren();
}

// Tracks expanded paths so a re-render preserves expansion state.
const expanded = new Set<string>();
// Caches list_subdirs results so repeated expand/collapse doesn't re-invoke.
const subdirCache = new Map<string, DirEntryView[]>();

async function toggleExpand(path: string, headerEl: HTMLElement): Promise<void> {
  const row = headerEl.closest(".repo-row, .dir-row") as HTMLElement | null;
  if (!row) return;
  const chevron = headerEl.querySelector<HTMLElement>(".row-chevron");
  if (expanded.has(path)) {
    expanded.delete(path);
    const existing = row.querySelector<HTMLElement>(":scope > .children");
    if (existing) existing.remove();
    if (chevron) chevron.textContent = "▸";
    return;
  }
  expanded.add(path);
  if (chevron) chevron.textContent = "▾";
  let children = subdirCache.get(path);
  if (!children) {
    try {
      children = await invoke<DirEntryView[]>("list_subdirs", { path });
    } catch (e) {
      console.warn("list_subdirs failed:", e);
      children = [];
    }
    subdirCache.set(path, children);
  }
  const childrenEl = document.createElement("div");
  childrenEl.className = "children";
  for (const child of children) {
    childrenEl.appendChild(buildDirRow(child));
  }
  row.appendChild(childrenEl);
  applySelectionClasses();
}

function buildDirRow(entry: DirEntryView): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "dir-row";
  row.dataset.path = entry.path;
  const header = document.createElement("div");
  header.className = "dir-row-header";
  header.innerHTML = `
    <span class="row-chevron" data-action="toggle">▸</span>
    <span class="row-icon folder">▢</span>
    <span class="row-name">${escapeHtml(entry.name)}</span>
  `;
  header.addEventListener("click", e => {
    const target = e.target as HTMLElement;
    if (target.dataset.action === "toggle") {
      toggleExpand(entry.path, header).catch(err => console.warn(err));
      e.stopPropagation();
      return;
    }
    selectFolder(entry.path);
    e.stopPropagation();
  });
  row.appendChild(header);

  // Plan 11: hover affordances on dir rows — same as repo rows, minus the
  // remove button (sub-folders aren't entries in repos.json).
  const openBtn = document.createElement("button");
  openBtn.className = "open-explorer-btn";
  openBtn.type = "button";
  openBtn.textContent = "↗";
  openBtn.title = "Open in File Explorer";
  openBtn.tabIndex = -1;
  openBtn.addEventListener("mousedown", e => e.preventDefault());
  openBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      const exists = await invoke<boolean>("path_exists", { path: entry.path });
      if (!exists) {
        notifyMissingPath(entry.path);
        await refresh();
        return;
      }
      await invoke("open_in_file_explorer", { path: entry.path });
    } catch (err) {
      console.warn("open_in_file_explorer failed:", err);
    }
  });
  row.appendChild(openBtn);

  const termBtn = document.createElement("button");
  termBtn.className = "open-terminal-btn";
  termBtn.type = "button";
  termBtn.textContent = "⌨";
  termBtn.title = "Open terminal here";
  termBtn.tabIndex = -1;
  termBtn.addEventListener("mousedown", e => e.preventDefault());
  termBtn.addEventListener("click", async e => {
    e.stopPropagation();
    try {
      const exists = await invoke<boolean>("path_exists", { path: entry.path });
      if (!exists) {
        notifyMissingPath(entry.path);
        await refresh();
        return;
      }
      await invoke("open_terminal", { path: entry.path });
    } catch (err) {
      console.warn("open_terminal failed:", err);
    }
  });
  row.appendChild(termBtn);

  return row;
}

export interface PanelButtons {
  scanBtn: HTMLButtonElement;
  addBtn: HTMLButtonElement;
  newSessionBtn: HTMLButtonElement;
}

export function wirePanelButtons(buttons: PanelButtons, onSpawn: (cwd: string) => void): void {
  buttons.scanBtn.addEventListener("click", async () => {
    try {
      const picked = await openFolderDialog({ directory: true });
      if (typeof picked !== "string") return;
      const result = await invoke<{ added: RepoEntryView[]; skippedDuplicates: number; rootId: string }>(
        "scan_for_repos",
        { rootPath: picked },
      );
      console.info(`[plan-9] scan: added=${result.added.length} skipped=${result.skippedDuplicates}`);
    } catch (e) {
      console.warn("scan_for_repos failed:", e);
    }
    await reloadEntries();
  });

  buttons.addBtn.addEventListener("click", async () => {
    try {
      const picked = await openFolderDialog({ directory: true });
      if (typeof picked !== "string") return;
      // Evict any stale shallow-children cache for this path so a re-add
      // (after a remove) reflects the current disk contents.
      subdirCache.delete(picked);
      expanded.delete(picked);
      await invoke("add_folder", { path: picked });
    } catch (e) {
      console.warn("add_folder failed:", e);
    }
    await reloadEntries();
    await preloadShallowChildren();
  });

  buttons.newSessionBtn.addEventListener("click", async () => {
    const sel = selectedFolder();
    if (!sel) return;
    try {
      const exists = await invoke<boolean>("path_exists", { path: sel.path });
      if (!exists) {
        notifyMissingPath(sel.path);
        await refresh();
        return;
      }
    } catch (err) {
      console.warn("path_exists check failed:", err);
      return;
    }
    onSpawn(sel.path);
  });
}

function notifyMissingPath(missingPath: string): void {
  showToast(`Folder no longer exists — refreshing\n${missingPath}`, 2000, "error");
}

export function showToast(message: string, durationMs: number = 3000, kind: "info" | "error" = "info"): void {
  const wrap = document.getElementById("panes-wrap");
  if (!wrap) return;
  // Spam-click safety.
  wrap.querySelectorAll(":scope > .repos-toast").forEach(el => el.remove());
  const toast = document.createElement("div");
  toast.className = kind === "error" ? "repos-toast toast-error" : "repos-toast";
  toast.textContent = message;
  wrap.appendChild(toast);
  window.setTimeout(() => toast.remove(), durationMs);
}
