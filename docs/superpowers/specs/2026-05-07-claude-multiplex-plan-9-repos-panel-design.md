# Plan 9 — Repos Panel + Discovery + Sub-dir cwd

**Date:** 2026-05-07
**Status:** Spec, awaiting plan
**Author:** jeastaugh (with claude)

## Goal

Add a "Repos" sidebar above the existing Sessions sidebar that lets the user:
- Maintain a unified list of project folders that drive cwd selection for new sessions.
- Add folders one of two ways: a "Scan folder" action that walks for git repos up to 10 levels deep, or "Add folder" for any individual folder (git or not).
- Expand any entry into a tree of sub-folders so a session can be spawned with a sub-directory as cwd.
- Spawn sessions from the panel without going through a modal (single-click `+ New Session`).

The current top-bar `+ New Session` button moves into the Sessions sidebar header (relocated, behaviour unchanged). The Repos panel gets its own context-aware `+ New Session` button.

## Layout

- **Top bar.** Keep settings gear, hooks label, layout-mode dropdown. **Remove** the top-bar `+ New Session` button.
- **Left column.** Two sidebars stacked vertically:
  - **Repos** (top). Header row: `REPOS` label + context-aware `+ New Session` button (greyed unless a folder is selected). Sub-header row: `Scan folder…` and `Add folder…` buttons. Body: tree view.
  - **Sessions** (bottom). Header row: `SESSIONS` label + always-enabled `+ New Session` button (opens the existing modal). Body: existing session-row list — unchanged.
- **Resize handles.**
  - Vertical: between Repos and Sessions, drag updates flex-basis. Default split ~60/40 (Repos / Sessions).
  - Horizontal: between left column and panes area, drag updates sidebar width. Default 250 px.
  - Both persisted to a new `panel_state.json` (250 ms debounce, atomic-rename).
- **Panes area.** Unchanged from Plan 8.

## Data model

Two new JSON files under `%LOCALAPPDATA%/ClaudeMultiplex/`:

### `repos.json`

```jsonc
{
  "entries": [
    {
      "id": "uuid-v4",
      "path": "C:\\source\\repos\\Experiments\\WorkSpace",
      "name": "WorkSpace",
      "kind": "git",
      "added_at_ms": 1714502400000,
      "source": { "type": "scan", "root_id": "uuid-of-scan-root" }
    },
    {
      "id": "uuid-v4",
      "path": "C:\\Users\\jeastaugh\\Documents\\notes",
      "name": "notes",
      "kind": "folder",
      "added_at_ms": 1714502500000,
      "source": { "type": "manual" }
    }
  ]
}
```

- `kind` is `"git"` or `"folder"`. Drives the icon (`⎇` git, `▢` folder). Detected once at add time; not re-evaluated on refresh in v1.
- `source` is `{ "type": "manual" }` or `{ "type": "scan", "root_id": "..." }`. Manually-added entries are never modified by re-scans.
- `name` defaults to the path basename, stored separately so a future rename feature is cheap.

### `scan_roots.json`

```jsonc
{
  "roots": [
    { "id": "uuid", "path": "C:\\source\\repos", "last_scanned_at_ms": 1714502400000 }
  ]
}
```

### `panel_state.json`

```jsonc
{
  "sidebar_width_px": 250,
  "repo_panel_ratio": 0.6
}
```

All three files use `serde(default)` for missing fields so pre-existing installs hydrate cleanly.

## Backend (Rust / Tauri)

New module **`src-tauri/src/repos.rs`** owns persistence + scanning. Existing `paths.rs::atomic_write` handles writes.

Tauri commands:

| Command | Returns | Notes |
| --- | --- | --- |
| `list_repos()` | `Vec<RepoEntryView>` | Reads `repos.json`; augments each entry with a runtime `exists: bool` (live `Path::exists` check). |
| `add_folder(path)` | `RepoEntryView` | Auto-detects `kind` (presence of `.git` dir). Rejects duplicates by canonicalized path. |
| `scan_for_repos(root_path)` | `ScanResult { added: Vec<RepoEntryView>, skipped_duplicates: u32 }` | Async walk ≤ 10 levels deep. Updates `scan_roots.json`. |
| `remove_repo(id)` | `()` | Deletes from `repos.json`. |
| `list_subdirs(path)` | `Vec<DirEntry>` | Lazy tree expansion. Directories only; alphabetical; hides dotfiles. |
| `list_scan_roots()` | `Vec<ScanRoot>` | For Settings UI. |
| `refresh_all_scan_roots()` | `RefreshResult { per_root: Vec<RootRefreshResult> }` | Re-scans every recorded root; missing roots are skipped with a warning. |
| `remove_scan_root(id)` | `()` | Removes a root entry; entries it produced stay in `repos.json`. |

### Walker

- `walkdir` crate. Hard-coded prunes: `.git`, `node_modules`, `target`, `.venv`, `dist`, `.cache`.
- A directory containing a `.git` child is recorded as a `git` repo and its descendants are NOT descended into (outer repo wins; nested submodules are not surfaced).
- 10-level depth limit measured from the scan root.
- Symlink loop guard: don't follow symlinks.

### Persistence

- Atomic-rename via `paths::atomic_write` for all three new JSON files.
- Debounced save (250 ms) for `panel_state.json` since drag-resize fires frequently.

## Frontend

New module **`src/panels/repos.ts`** owns the Repos panel UI. Mirrors the structure of `src/sidebar.ts`.

### Public surface

- `hydrateReposPanel(container: HTMLElement): Promise<void>` — paint tree, wire buttons, apply persisted resize.
- `selectedFolder(): { path: string } | null` — exposes the panel's selection to the spawn path.

### Tree rendering

- One `<div class="repo-row">` per entry. Header row contains: chevron `▸/▾`, kind icon (`⎇` / `▢`), name, full-path subtitle, status marker (`(missing)` if `exists === false`).
- Missing entries: dim opacity + `class="missing"`. Still selectable so the user can remove them or re-scan.
- Body click → select. Tree-click model is consistent with VS Code: chevron alone toggles expand; clicking the body selects (does not toggle).
- On first expand, `list_subdirs(path)` populates child `<div class="dir-row">` rows with their own chevrons. Sub-folders are also selectable (single-select across the whole tree).
- Hover affordance per repo entry: `−` button top-right (Plan 8 pattern). Calls `remove_repo(id)`. Sub-folder rows do not get this affordance.

### Header buttons

- **`+ New Session` (Repos panel)** — `spawn_pty({ cwd: selectedFolder().path, cmd: "", args: argsFromSettings(), ... })`. No modal. Settings supplies cmd resolution + default model + default args (existing logic).
- **`+ New Session` (Sessions panel)** — `openNewSessionModal()` (existing function). Always enabled.
- **`Scan folder…`** — native folder dialog → `scan_for_repos(picked)` → toast with `{ added, skipped_duplicates }` → re-render.
- **`Add folder…`** — native folder dialog → `add_folder(picked)` → re-render.

### Resize handles

- Two `<div class="resize-handle">` elements (4 px hover-target). One vertical between panels, one horizontal at the sidebar's right edge.
- Drag updates flex-basis live; `mouseup` triggers `panel_state.json` save (debounced).
- Min/max guards: sidebar width 180–600 px; repo panel ratio 0.2–0.8.

### Settings modal additions

A new section under existing Hooks block: **"Scan roots"**.
- Lists each `ScanRoot` row: path + relative timestamp (`last scanned 2 days ago`) + `×` remove button.
- Section-level `Refresh all` button → `refresh_all_scan_roots()` → toast summary.

## Data flow

### App boot
1. `hydrateFromBackend()` — populates session map (unchanged).
2. `hydrateSidebar()` — paints sessions list (unchanged).
3. `hydrateReposPanel()` — calls `list_repos`, paints tree, applies `panel_state.json` resize.
4. `hydrateLayoutState()` — paints panes (unchanged).

### Spawn from Repos panel
1. User clicks a row body → selection updated → `+ New Session` enabled.
2. Click → `spawn_pty({ cwd, cmd: "", args })`.
3. Backend resolves cmd from settings; emits `session:added`.
4. Existing flow paints the sidebar row + pane.

### Scan flow
1. `Scan folder…` → native picker → `scan_for_repos(picked)`.
2. Backend records the root, walks ≤ 10 levels, prunes hard-coded dirs, records git repos.
3. Returns `{ added, skipped_duplicates }`. Frontend toasts and re-renders.

### Edge cases

| Case | Behaviour |
| --- | --- |
| Manually-added path is later scan-discovered | Scanner sees the canonicalized path is already in the list → skips (counts as duplicate). The manual entry's `source` is preserved. |
| Manually-added folder happens to be a git repo | `kind` auto-detected at add time. Flagged `git`. |
| Path becomes a git repo *after* it's added | `kind` is not re-evaluated. v1 limitation. Plan 10+ follow-up. |
| Scan root deleted from disk | `refresh_all_scan_roots` skips that root with a warning. Other roots proceed. |
| Tree expansion of a missing path | `list_subdirs` returns `Err`. Frontend shows inline "(missing)" instead of a child list. |
| Same scan root scanned twice | Existing `ScanRoot` entry's `last_scanned_at_ms` updated; no duplicate root created. |
| Pre-Plan-9 install | All three new JSON files missing on disk → serde defaults → empty list / 250 px / 0.6 ratio. |
| Symlink loop in scan tree | `walkdir` configured to not follow symlinks. |

## Testing

### Rust unit tests (`repos.rs::tests`)
- Walker depth limit (10 levels stop).
- Hard-coded prunes (`.git`, `node_modules`, `target`, `.venv`, `dist`, `.cache`) skipped.
- Nested git repos: outer wins, inner not descended into.
- `add_folder` duplicate detection via canonicalized path.
- Manually-added entries are not overwritten by a later scan.
- Symlink loop guard.

### Rust integration tests (`tests/repos_pipeline.rs`)
- Build fake repo tree under `tempfile::tempdir`; call `scan_for_repos`; assert entries match.
- `refresh_all_scan_roots` with one missing + one valid root → partial success.
- Persistence round-trip for `repos.json`, `scan_roots.json`, `panel_state.json`.

### E2E specs (one `it` per spec file; clean tauri-driver session each)
- `repos-add-folder.e2e.ts` — `Add folder…` populates the panel.
- `repos-scan-discovers-repos.e2e.ts` — Scan a fake tree, count entries; verify pruned dirs ignored.
- `repos-tree-expand.e2e.ts` — Expand a row; sub-folders render; sub-folder selectable.
- `repos-spawn-from-selection.e2e.ts` — Select a folder, click panel `+ New Session`, pane appears with that cwd.
- `repos-missing-on-disk.e2e.ts` — Delete a folder after adding; re-render; entry shows `(missing)`.
- `repos-resize-persist.e2e.ts` — Drag both boundaries; reload; sizes restored.
- `panel-button-disabled-without-selection.e2e.ts` — Header button disabled until a row is selected.
- `sessions-button-opens-modal.e2e.ts` — Sessions-panel `+ New Session` opens existing modal.

## Out of scope (Plan 10+)

- Drag-and-drop reordering of entries.
- Renaming entries (display-name override).
- Re-evaluating `kind` on refresh.
- `.gitignore`-aware traversal in the scanner.
- Search / filter in the tree.
- Multi-select in the tree.
- "Open in File Explorer" on a row.
- Auto-refresh on filesystem events (FsWatcher).
- Sort modes (v1 ships insertion order at top level; alphabetical for sub-folder lists).
