# Plan 9 — Repos Panel + Discovery + Sub-dir cwd

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Repos sidebar above the existing Sessions sidebar with scan/add/expand-tree/select interactions, enabling sub-directory cwd selection for new sessions.

**Architecture:** New `repos_state.rs` / `scan_roots_state.rs` / `panel_state.rs` persistence modules and a `repos.rs` scanner mirror Plan 7/8's `layout_state.rs` pattern (atomic-rename JSON files in `%LOCALAPPDATA%/ClaudeMultiplex/`). New frontend module `src/panels/repos.ts` owns the tree UI; `src/panels/resize_handles.ts` owns drag-resize. Top-bar `+ New Session` is removed and an equivalent button is added to each sidebar header (Repos = context-driven, Sessions = always enabled, opens existing modal).

**Tech Stack:** Tauri 2, Rust (`walkdir` for tree traversal, `serde` for JSON), TypeScript, xterm.js, WebDriverIO for e2e.

**Spec:** `docs/superpowers/specs/2026-05-07-claude-multiplex-plan-9-repos-panel-design.md`

---

## Task 1: Feature branch + dependency

**Files:**
- Modify: `claude-multiplex/src-tauri/Cargo.toml`

- [ ] **Step 1: Create feature branch from master**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git checkout master && git pull
git checkout -b feat/plan-9-repos-panel
```

- [ ] **Step 2: Add `walkdir` to Cargo.toml dependencies**

In `claude-multiplex/src-tauri/Cargo.toml`, find the `[dependencies]` section and add:

```toml
walkdir = "2"
```

- [ ] **Step 3: Verify it compiles**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -3
```

Expected: clean build.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/Cargo.toml
git commit -m "chore(plan-9): branch + walkdir dependency"
```

---

## Task 2: `repos_state.rs` persistence module

**Files:**
- Create: `claude-multiplex/src-tauri/src/repos_state.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `repos_state.rs` with the data model**

Create `claude-multiplex/src-tauri/src/repos_state.rs`:

```rust
//! Repo entry persistence at `%LOCALAPPDATA%/ClaudeMultiplex/repos.json`.
//! Stores the unified list of folders the user has either scan-discovered or
//! manually added. Each entry is independent of the scan_roots that produced
//! it — manually-added entries are never touched by re-scans.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RepoKind {
    Git,
    Folder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum RepoSource {
    Manual,
    Scan { root_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoEntry {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: RepoKind,
    #[serde(rename = "addedAtMs")]
    pub added_at_ms: i64,
    pub source: RepoSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ReposFile {
    #[serde(default)]
    pub entries: Vec<RepoEntry>,
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("repos.json"))
}

pub fn load() -> Result<ReposFile> {
    let p = path()?;
    if !p.exists() {
        return Ok(ReposFile::default());
    }
    let bytes = std::fs::read(&p)?;
    match serde_json::from_slice::<ReposFile>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "repos.json malformed; using empty list");
            Ok(ReposFile::default())
        }
    }
}

pub fn save(state: &ReposFile) -> Result<()> {
    let p = path()?;
    let json = serde_json::to_string_pretty(state)?;
    crate::paths::atomic_write(&p, json.as_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    fn sample_entry() -> RepoEntry {
        RepoEntry {
            id: "a-uuid".to_string(),
            path: "C:\\source\\repos\\foo".to_string(),
            name: "foo".to_string(),
            kind: RepoKind::Git,
            added_at_ms: 1700000000000,
            source: RepoSource::Manual,
        }
    }

    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert!(s.entries.is_empty());
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = ReposFile { entries: vec![sample_entry()] };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }

    #[test]
    fn malformed_json_falls_back_to_default() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"{not json").unwrap();
            let s = load().expect("load");
            assert_eq!(s, ReposFile::default());
        });
    }

    #[test]
    fn scan_source_round_trips_with_root_id() {
        with_tmp_local_appdata(|| {
            let mut e = sample_entry();
            e.source = RepoSource::Scan { root_id: "root-uuid".to_string() };
            let s = ReposFile { entries: vec![e.clone()] };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.entries[0].source, RepoSource::Scan { root_id: "root-uuid".to_string() });
        });
    }
}
```

- [ ] **Step 2: Register the module in `lib.rs`**

In `claude-multiplex/src-tauri/src/lib.rs`, find the existing `mod layout_state;` line and add directly below it:

```rust
mod repos_state;
```

- [ ] **Step 3: Run the tests**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo test --manifest-path src-tauri/Cargo.toml repos_state 2>&1 | grep "test result"
```

Expected: `4 passed; 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos_state.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): repos_state.rs — RepoEntry persistence"
```

---

## Task 3: `scan_roots_state.rs` persistence module

**Files:**
- Create: `claude-multiplex/src-tauri/src/scan_roots_state.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `scan_roots_state.rs`**

Create `claude-multiplex/src-tauri/src/scan_roots_state.rs`:

```rust
//! Scan-root persistence at `%LOCALAPPDATA%/ClaudeMultiplex/scan_roots.json`.
//! Each ScanRoot is a folder the user has scanned for git repos at least once.
//! Recorded so the Settings UI can show them and offer a Refresh-all action.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScanRoot {
    pub id: String,
    pub path: String,
    #[serde(rename = "lastScannedAtMs")]
    pub last_scanned_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ScanRootsFile {
    #[serde(default)]
    pub roots: Vec<ScanRoot>,
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("scan_roots.json"))
}

pub fn load() -> Result<ScanRootsFile> {
    let p = path()?;
    if !p.exists() {
        return Ok(ScanRootsFile::default());
    }
    let bytes = std::fs::read(&p)?;
    match serde_json::from_slice::<ScanRootsFile>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "scan_roots.json malformed; using empty list");
            Ok(ScanRootsFile::default())
        }
    }
}

pub fn save(state: &ScanRootsFile) -> Result<()> {
    let p = path()?;
    let json = serde_json::to_string_pretty(state)?;
    crate::paths::atomic_write(&p, json.as_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert!(s.roots.is_empty());
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = ScanRootsFile {
                roots: vec![ScanRoot {
                    id: "r-uuid".to_string(),
                    path: "C:\\source".to_string(),
                    last_scanned_at_ms: 1700000000000,
                }],
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }
}
```

- [ ] **Step 2: Register the module**

In `claude-multiplex/src-tauri/src/lib.rs`, add directly below `mod repos_state;`:

```rust
mod scan_roots_state;
```

- [ ] **Step 3: Run the tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml scan_roots_state 2>&1 | grep "test result"
```

Expected: `2 passed; 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/scan_roots_state.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): scan_roots_state.rs — ScanRoot persistence"
```

---

## Task 4: `panel_state.rs` persistence module

**Files:**
- Create: `claude-multiplex/src-tauri/src/panel_state.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `panel_state.rs`**

Create `claude-multiplex/src-tauri/src/panel_state.rs`:

```rust
//! Panel resize state at `%LOCALAPPDATA%/ClaudeMultiplex/panel_state.json`.
//! Stores sidebar width (px) and the vertical split between Repos and Sessions
//! panels (0..1 ratio). Written debounced (250 ms) on every drag end.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PanelState {
    #[serde(rename = "sidebarWidthPx", default = "default_sidebar_width")]
    pub sidebar_width_px: u32,
    #[serde(rename = "repoPanelRatio", default = "default_repo_panel_ratio")]
    pub repo_panel_ratio: f64,
}

fn default_sidebar_width() -> u32 { 250 }
fn default_repo_panel_ratio() -> f64 { 0.6 }

impl Default for PanelState {
    fn default() -> Self {
        Self {
            sidebar_width_px: default_sidebar_width(),
            repo_panel_ratio: default_repo_panel_ratio(),
        }
    }
}

fn path() -> Result<PathBuf> {
    Ok(crate::paths::local_app_dir()?.join("panel_state.json"))
}

pub fn load() -> Result<PanelState> {
    let p = path()?;
    if !p.exists() {
        return Ok(PanelState::default());
    }
    let bytes = std::fs::read(&p)?;
    match serde_json::from_slice::<PanelState>(&bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "panel_state.json malformed; using defaults");
            Ok(PanelState::default())
        }
    }
}

pub fn save(state: &PanelState) -> Result<()> {
    let p = path()?;
    let json = serde_json::to_string_pretty(state)?;
    crate::paths::atomic_write(&p, json.as_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert_eq!(s.sidebar_width_px, 250);
            assert!((s.repo_panel_ratio - 0.6).abs() < 1e-9);
        });
    }

    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = PanelState { sidebar_width_px: 320, repo_panel_ratio: 0.45 };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }

    #[test]
    fn malformed_json_falls_back_to_default() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"{nope").unwrap();
            let s = load().expect("load");
            assert_eq!(s, PanelState::default());
        });
    }
}
```

- [ ] **Step 2: Register the module**

In `claude-multiplex/src-tauri/src/lib.rs`, add below `mod scan_roots_state;`:

```rust
mod panel_state;
```

- [ ] **Step 3: Run the tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml panel_state 2>&1 | grep "test result"
```

Expected: `3 passed; 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/panel_state.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): panel_state.rs — sidebar+split resize persistence"
```

---

## Task 5: `repos.rs` scanner — pure walker logic

**Files:**
- Create: `claude-multiplex/src-tauri/src/repos.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

This task adds the walker function and unit tests. Tauri command surface lands in Tasks 6 / 9 / 10.

- [ ] **Step 1: Create `repos.rs` with the walker**

Create `claude-multiplex/src-tauri/src/repos.rs`:

```rust
//! Repo discovery + Tauri command facades.
//!
//! - `walk_for_git_repos` is the pure walker: ≤ 10 levels deep, prunes
//!   `.git`/`node_modules`/`target`/`.venv`/`dist`/`.cache`, treats a directory
//!   containing `.git` as a git repo (and stops descending into it).
//! - Tauri commands (list_repos / add_folder / scan_for_repos / etc.) live
//!   in this file too and call into repos_state / scan_roots_state.

use std::path::{Path, PathBuf};
use walkdir::{DirEntry, WalkDir};

const MAX_SCAN_DEPTH: usize = 10;
const PRUNED_DIRS: &[&str] = &[".git", "node_modules", "target", ".venv", "dist", ".cache"];

/// Walk the directory tree under `root` looking for git repositories. Returns
/// canonicalized absolute paths of all directories that contain a `.git`
/// child. Stops descending into a repo once found (outer wins). Skips pruned
/// directories. Does not follow symlinks.
pub fn walk_for_git_repos(root: &Path) -> Vec<PathBuf> {
    if !root.exists() {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut walker = WalkDir::new(root)
        .max_depth(MAX_SCAN_DEPTH)
        .follow_links(false)
        .into_iter();
    loop {
        let entry = match walker.next() {
            Some(Ok(e)) => e,
            Some(Err(_)) => continue,
            None => break,
        };
        if !entry.file_type().is_dir() {
            continue;
        }
        if is_pruned(&entry) {
            walker.skip_current_dir();
            continue;
        }
        if entry.path().join(".git").exists() {
            // Canonicalize so duplicate-detection works regardless of how the
            // user typed the path.
            let canon = entry.path().canonicalize().unwrap_or_else(|_| entry.path().to_path_buf());
            found.push(canon);
            walker.skip_current_dir();
        }
    }
    found
}

fn is_pruned(entry: &DirEntry) -> bool {
    let name = entry.file_name().to_string_lossy();
    PRUNED_DIRS.iter().any(|p| *p == name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn mkrepo(parent: &Path, name: &str) -> PathBuf {
        let dir = parent.join(name);
        fs::create_dir_all(dir.join(".git")).unwrap();
        dir
    }

    #[test]
    fn finds_git_repos_at_any_depth() {
        let tmp = tempdir().unwrap();
        let r1 = mkrepo(tmp.path(), "a");
        let r2 = mkrepo(&tmp.path().join("nested/b"), "c");
        let found = walk_for_git_repos(tmp.path());
        // Canonicalize expected to match what the walker returns.
        let want: std::collections::HashSet<_> = [r1, r2]
            .iter()
            .map(|p| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()))
            .collect();
        let got: std::collections::HashSet<_> = found.into_iter().collect();
        assert_eq!(got, want);
    }

    #[test]
    fn outer_repo_wins_over_nested() {
        let tmp = tempdir().unwrap();
        let outer = mkrepo(tmp.path(), "outer");
        // Nested repo inside outer/sub/inner — should NOT be returned.
        let _inner_path = mkrepo(&outer.join("sub"), "inner");
        let found = walk_for_git_repos(tmp.path());
        let outer_canon = outer.canonicalize().unwrap_or_else(|_| outer.clone());
        assert_eq!(found, vec![outer_canon]);
    }

    #[test]
    fn pruned_dirs_skipped() {
        let tmp = tempdir().unwrap();
        // A repo directly under a pruned name — its parent is pruned, so the
        // walker never sees it.
        let pruned_parent = tmp.path().join("node_modules");
        fs::create_dir_all(&pruned_parent).unwrap();
        let _hidden = mkrepo(&pruned_parent, "x");
        // A normal repo at the same level — should be found.
        let visible = mkrepo(tmp.path(), "y");
        let found = walk_for_git_repos(tmp.path());
        let visible_canon = visible.canonicalize().unwrap_or_else(|_| visible.clone());
        assert_eq!(found, vec![visible_canon]);
    }

    #[test]
    fn missing_root_returns_empty() {
        let found = walk_for_git_repos(Path::new("Z:\\does\\not\\exist\\plan9"));
        assert!(found.is_empty());
    }

    #[test]
    fn depth_limit_at_10_levels() {
        let tmp = tempdir().unwrap();
        // Build a chain a/b/c/.../l (12 levels). Walker root is at depth 0; a
        // repo at depth 11 should NOT be found.
        let mut p = tmp.path().to_path_buf();
        for i in 0..11 {
            p = p.join(format!("d{i}"));
        }
        fs::create_dir_all(p.join(".git")).unwrap();
        let found = walk_for_git_repos(tmp.path());
        assert!(found.is_empty(), "expected depth-11 repo to be pruned, got: {:?}", found);
    }
}
```

- [ ] **Step 2: Add `tempfile` to dev-dependencies if not present**

In `claude-multiplex/src-tauri/Cargo.toml`, find `[dev-dependencies]` and ensure `tempfile = "3"` is present. (Plan 7 likely added it; if so, skip.)

```bash
grep "^tempfile" claude-multiplex/src-tauri/Cargo.toml
```

If missing, add to `[dev-dependencies]`:

```toml
tempfile = "3"
```

- [ ] **Step 3: Register the module**

In `claude-multiplex/src-tauri/src/lib.rs`, add below `mod panel_state;`:

```rust
mod repos;
```

- [ ] **Step 4: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml repos:: 2>&1 | grep "test result"
```

Expected: `5 passed; 0 failed`.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/lib.rs claude-multiplex/src-tauri/Cargo.toml
git commit -m "feat(plan-9): repos.rs walker — ≤10-level git discovery + pruning"
```

---

## Task 6: Tauri commands — list_repos / add_folder / remove_repo

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add the view type + commands at the bottom of `repos.rs` (above `#[cfg(test)] mod tests`)**

In `claude-multiplex/src-tauri/src/repos.rs`, before the `#[cfg(test)]` block, add:

```rust
use crate::repos_state::{self, RepoEntry, RepoKind, RepoSource, ReposFile};
use serde::Serialize;

/// Wire-shape for `list_repos`: same as `RepoEntry` plus a runtime `exists` bit.
#[derive(Debug, Clone, Serialize)]
pub struct RepoEntryView {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: RepoKind,
    #[serde(rename = "addedAtMs")]
    pub added_at_ms: i64,
    pub source: RepoSource,
    pub exists: bool,
}

fn to_view(e: &RepoEntry) -> RepoEntryView {
    RepoEntryView {
        id: e.id.clone(),
        path: e.path.clone(),
        name: e.name.clone(),
        kind: e.kind,
        added_at_ms: e.added_at_ms,
        source: e.source.clone(),
        exists: Path::new(&e.path).exists(),
    }
}

#[tauri::command]
pub fn list_repos() -> Result<Vec<RepoEntryView>, String> {
    let f = repos_state::load().map_err(|e| format!("load: {e}"))?;
    Ok(f.entries.iter().map(to_view).collect())
}

fn detect_kind(path: &Path) -> RepoKind {
    if path.join(".git").exists() {
        RepoKind::Git
    } else {
        RepoKind::Folder
    }
}

fn canon_or_self(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_uuid() -> String {
    // We already use uuid crate elsewhere (sessions). Rely on it.
    uuid::Uuid::new_v4().to_string()
}

#[tauri::command]
pub fn add_folder(path: String) -> Result<RepoEntryView, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("path does not exist: {}", path));
    }
    let canon = canon_or_self(&p);
    let canon_str = canon.to_string_lossy().to_string();
    let mut f = repos_state::load().map_err(|e| format!("load: {e}"))?;
    if f.entries.iter().any(|e| canon_or_self(Path::new(&e.path)) == canon) {
        return Err(format!("already in list: {}", canon_str));
    }
    let entry = RepoEntry {
        id: new_uuid(),
        path: canon_str.clone(),
        name: canon
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| canon_str.clone()),
        kind: detect_kind(&canon),
        added_at_ms: now_ms(),
        source: RepoSource::Manual,
    };
    f.entries.push(entry.clone());
    repos_state::save(&f).map_err(|e| format!("save: {e}"))?;
    Ok(to_view(&entry))
}

#[tauri::command]
pub fn remove_repo(id: String) -> Result<(), String> {
    let mut f = repos_state::load().map_err(|e| format!("load: {e}"))?;
    let before = f.entries.len();
    f.entries.retain(|e| e.id != id);
    if f.entries.len() == before {
        return Err(format!("not found: {}", id));
    }
    repos_state::save(&f).map_err(|e| format!("save: {e}"))?;
    Ok(())
}
```

- [ ] **Step 2: Register the commands in `lib.rs`'s invoke handler**

Find the `tauri::generate_handler![...]` macro call in `claude-multiplex/src-tauri/src/lib.rs` and append:

```rust
            crate::repos::list_repos,
            crate::repos::add_folder,
            crate::repos::remove_repo,
```

(Add inside the existing handler list with the surrounding commas as appropriate.)

- [ ] **Step 3: Add unit tests for these commands at the bottom of the existing `#[cfg(test)] mod tests` in `repos.rs`**

```rust
    use crate::repos_state;
    use crate::test_utils::with_tmp_local_appdata;

    #[test]
    fn add_folder_persists_a_new_entry() {
        with_tmp_local_appdata(|| {
            let tmp = tempdir().unwrap();
            let view = super::add_folder(tmp.path().to_string_lossy().to_string()).expect("ok");
            assert_eq!(view.kind, RepoKind::Folder);
            let f = repos_state::load().unwrap();
            assert_eq!(f.entries.len(), 1);
            assert_eq!(f.entries[0].id, view.id);
        });
    }

    #[test]
    fn add_folder_rejects_duplicate() {
        with_tmp_local_appdata(|| {
            let tmp = tempdir().unwrap();
            super::add_folder(tmp.path().to_string_lossy().to_string()).expect("first ok");
            let err = super::add_folder(tmp.path().to_string_lossy().to_string()).unwrap_err();
            assert!(err.contains("already in list"), "got: {}", err);
        });
    }

    #[test]
    fn add_folder_detects_git_kind() {
        with_tmp_local_appdata(|| {
            let tmp = tempdir().unwrap();
            std::fs::create_dir_all(tmp.path().join(".git")).unwrap();
            let view = super::add_folder(tmp.path().to_string_lossy().to_string()).expect("ok");
            assert_eq!(view.kind, RepoKind::Git);
        });
    }

    #[test]
    fn remove_repo_drops_the_entry() {
        with_tmp_local_appdata(|| {
            let tmp = tempdir().unwrap();
            let view = super::add_folder(tmp.path().to_string_lossy().to_string()).expect("ok");
            super::remove_repo(view.id.clone()).expect("ok");
            let f = repos_state::load().unwrap();
            assert!(f.entries.is_empty());
        });
    }
```

- [ ] **Step 4: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml repos 2>&1 | grep "test result"
```

Expected: `9 passed; 0 failed`.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): list_repos / add_folder / remove_repo Tauri commands"
```

---

## Task 7: `list_subdirs` Tauri command

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add the command and its test in `repos.rs`**

In `claude-multiplex/src-tauri/src/repos.rs`, append below `remove_repo`:

```rust
#[derive(Debug, Clone, Serialize)]
pub struct DirEntryView {
    pub name: String,
    pub path: String,
}

#[tauri::command]
pub fn list_subdirs(path: String) -> Result<Vec<DirEntryView>, String> {
    let p = Path::new(&path);
    if !p.is_dir() {
        return Err(format!("not a directory: {}", path));
    }
    let mut out = Vec::new();
    let read = std::fs::read_dir(p).map_err(|e| format!("read_dir: {e}"))?;
    for entry in read.flatten() {
        let ft = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        out.push(DirEntryView {
            name,
            path: entry.path().to_string_lossy().to_string(),
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}
```

In the same file's `#[cfg(test)] mod tests` block, add:

```rust
    #[test]
    fn list_subdirs_returns_sorted_directories_only() {
        let tmp = tempdir().unwrap();
        std::fs::create_dir(tmp.path().join("zebra")).unwrap();
        std::fs::create_dir(tmp.path().join("alpha")).unwrap();
        std::fs::write(tmp.path().join("file.txt"), b"x").unwrap();
        let v = super::list_subdirs(tmp.path().to_string_lossy().to_string()).expect("ok");
        let names: Vec<_> = v.iter().map(|e| e.name.clone()).collect();
        assert_eq!(names, vec!["alpha".to_string(), "zebra".to_string()]);
    }

    #[test]
    fn list_subdirs_hides_dotfiles() {
        let tmp = tempdir().unwrap();
        std::fs::create_dir(tmp.path().join(".hidden")).unwrap();
        std::fs::create_dir(tmp.path().join("visible")).unwrap();
        let v = super::list_subdirs(tmp.path().to_string_lossy().to_string()).expect("ok");
        let names: Vec<_> = v.iter().map(|e| e.name.clone()).collect();
        assert_eq!(names, vec!["visible".to_string()]);
    }

    #[test]
    fn list_subdirs_errors_on_missing() {
        let err = super::list_subdirs("Z:\\nope\\plan9".to_string()).unwrap_err();
        assert!(err.contains("not a directory"), "got: {}", err);
    }
```

- [ ] **Step 2: Register the command**

In `claude-multiplex/src-tauri/src/lib.rs`'s `tauri::generate_handler![...]`, append:

```rust
            crate::repos::list_subdirs,
```

- [ ] **Step 3: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml repos 2>&1 | grep "test result"
```

Expected: `12 passed; 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): list_subdirs Tauri command for tree expansion"
```

---

## Task 8: `scan_for_repos` Tauri command

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add the command and its tests**

In `claude-multiplex/src-tauri/src/repos.rs`, append below `list_subdirs`:

```rust
use crate::scan_roots_state::{self, ScanRoot, ScanRootsFile};

#[derive(Debug, Clone, Serialize)]
pub struct ScanResult {
    pub added: Vec<RepoEntryView>,
    #[serde(rename = "skippedDuplicates")]
    pub skipped_duplicates: u32,
    #[serde(rename = "rootId")]
    pub root_id: String,
}

#[tauri::command]
pub fn scan_for_repos(root_path: String) -> Result<ScanResult, String> {
    let root = PathBuf::from(&root_path);
    if !root.is_dir() {
        return Err(format!("not a directory: {}", root_path));
    }
    let canon_root = canon_or_self(&root);
    let canon_root_str = canon_root.to_string_lossy().to_string();

    // Upsert the scan_root.
    let mut roots = scan_roots_state::load().map_err(|e| format!("load roots: {e}"))?;
    let root_id = match roots
        .roots
        .iter_mut()
        .find(|r| canon_or_self(Path::new(&r.path)) == canon_root)
    {
        Some(existing) => {
            existing.last_scanned_at_ms = now_ms();
            existing.id.clone()
        }
        None => {
            let id = new_uuid();
            roots.roots.push(ScanRoot {
                id: id.clone(),
                path: canon_root_str.clone(),
                last_scanned_at_ms: now_ms(),
            });
            id
        }
    };
    scan_roots_state::save(&roots).map_err(|e| format!("save roots: {e}"))?;

    // Walk for repos.
    let found = walk_for_git_repos(&canon_root);

    // Merge with existing entries.
    let mut entries_file = repos_state::load().map_err(|e| format!("load entries: {e}"))?;
    let mut added = Vec::new();
    let mut skipped: u32 = 0;
    for repo_path in found {
        let canon = canon_or_self(&repo_path);
        if entries_file
            .entries
            .iter()
            .any(|e| canon_or_self(Path::new(&e.path)) == canon)
        {
            skipped += 1;
            continue;
        }
        let entry = RepoEntry {
            id: new_uuid(),
            path: canon.to_string_lossy().to_string(),
            name: canon
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| canon.to_string_lossy().to_string()),
            kind: RepoKind::Git,
            added_at_ms: now_ms(),
            source: RepoSource::Scan { root_id: root_id.clone() },
        };
        entries_file.entries.push(entry.clone());
        added.push(to_view(&entry));
    }
    repos_state::save(&entries_file).map_err(|e| format!("save entries: {e}"))?;

    Ok(ScanResult { added, skipped_duplicates: skipped, root_id })
}

// Wipe-and-test helper used by integration tests.
#[cfg(test)]
fn _wipe_for_tests() {
    let _ = repos_state::save(&ReposFile::default());
    let _ = scan_roots_state::save(&ScanRootsFile::default());
}
```

In the test module, add:

```rust
    #[test]
    fn scan_for_repos_records_root_and_adds_entries() {
        with_tmp_local_appdata(|| {
            super::_wipe_for_tests();
            let tmp = tempdir().unwrap();
            std::fs::create_dir_all(tmp.path().join("a/.git")).unwrap();
            std::fs::create_dir_all(tmp.path().join("b/.git")).unwrap();
            let result = super::scan_for_repos(tmp.path().to_string_lossy().to_string()).expect("ok");
            assert_eq!(result.added.len(), 2);
            assert_eq!(result.skipped_duplicates, 0);
            let entries = repos_state::load().unwrap();
            assert_eq!(entries.entries.len(), 2);
            let roots = crate::scan_roots_state::load().unwrap();
            assert_eq!(roots.roots.len(), 1);
        });
    }

    #[test]
    fn scan_for_repos_skips_duplicates_and_preserves_manual_source() {
        with_tmp_local_appdata(|| {
            super::_wipe_for_tests();
            let tmp = tempdir().unwrap();
            std::fs::create_dir_all(tmp.path().join("a/.git")).unwrap();
            // Pre-add as manual.
            super::add_folder(tmp.path().join("a").to_string_lossy().to_string()).expect("ok");
            let result = super::scan_for_repos(tmp.path().to_string_lossy().to_string()).expect("ok");
            assert_eq!(result.added.len(), 0);
            assert_eq!(result.skipped_duplicates, 1);
            let entries = repos_state::load().unwrap();
            assert_eq!(entries.entries.len(), 1);
            assert_eq!(entries.entries[0].source, RepoSource::Manual);
        });
    }

    #[test]
    fn scan_for_repos_updates_existing_root_timestamp() {
        with_tmp_local_appdata(|| {
            super::_wipe_for_tests();
            let tmp = tempdir().unwrap();
            super::scan_for_repos(tmp.path().to_string_lossy().to_string()).expect("first");
            let roots1 = crate::scan_roots_state::load().unwrap();
            let id1 = roots1.roots[0].id.clone();
            let ts1 = roots1.roots[0].last_scanned_at_ms;
            std::thread::sleep(std::time::Duration::from_millis(5));
            super::scan_for_repos(tmp.path().to_string_lossy().to_string()).expect("second");
            let roots2 = crate::scan_roots_state::load().unwrap();
            assert_eq!(roots2.roots.len(), 1);
            assert_eq!(roots2.roots[0].id, id1);
            assert!(roots2.roots[0].last_scanned_at_ms >= ts1);
        });
    }
```

- [ ] **Step 2: Register the command**

In `claude-multiplex/src-tauri/src/lib.rs`'s `tauri::generate_handler![...]`, append:

```rust
            crate::repos::scan_for_repos,
```

- [ ] **Step 3: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml repos 2>&1 | grep "test result"
```

Expected: `15 passed; 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): scan_for_repos Tauri command + scan-root upsert"
```

---

## Task 9: scan-roots commands — list / refresh-all / remove

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add commands**

In `claude-multiplex/src-tauri/src/repos.rs`, append:

```rust
#[derive(Debug, Clone, Serialize)]
pub struct ScanRootView {
    pub id: String,
    pub path: String,
    #[serde(rename = "lastScannedAtMs")]
    pub last_scanned_at_ms: i64,
    pub exists: bool,
}

#[tauri::command]
pub fn list_scan_roots() -> Result<Vec<ScanRootView>, String> {
    let f = scan_roots_state::load().map_err(|e| format!("load: {e}"))?;
    Ok(f.roots
        .iter()
        .map(|r| ScanRootView {
            id: r.id.clone(),
            path: r.path.clone(),
            last_scanned_at_ms: r.last_scanned_at_ms,
            exists: Path::new(&r.path).is_dir(),
        })
        .collect())
}

#[derive(Debug, Clone, Serialize)]
pub struct RootRefreshResult {
    #[serde(rename = "rootId")]
    pub root_id: String,
    pub path: String,
    pub added: u32,
    #[serde(rename = "skippedDuplicates")]
    pub skipped_duplicates: u32,
    pub missing: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RefreshResult {
    #[serde(rename = "perRoot")]
    pub per_root: Vec<RootRefreshResult>,
}

#[tauri::command]
pub fn refresh_all_scan_roots() -> Result<RefreshResult, String> {
    let f = scan_roots_state::load().map_err(|e| format!("load: {e}"))?;
    let mut out = Vec::new();
    for r in f.roots.iter() {
        if !Path::new(&r.path).is_dir() {
            out.push(RootRefreshResult {
                root_id: r.id.clone(),
                path: r.path.clone(),
                added: 0,
                skipped_duplicates: 0,
                missing: true,
            });
            continue;
        }
        let res = scan_for_repos(r.path.clone()).map_err(|e| format!("scan {}: {e}", r.path))?;
        out.push(RootRefreshResult {
            root_id: res.root_id,
            path: r.path.clone(),
            added: res.added.len() as u32,
            skipped_duplicates: res.skipped_duplicates,
            missing: false,
        });
    }
    Ok(RefreshResult { per_root: out })
}

#[tauri::command]
pub fn remove_scan_root(id: String) -> Result<(), String> {
    let mut f = scan_roots_state::load().map_err(|e| format!("load: {e}"))?;
    let before = f.roots.len();
    f.roots.retain(|r| r.id != id);
    if f.roots.len() == before {
        return Err(format!("not found: {}", id));
    }
    scan_roots_state::save(&f).map_err(|e| format!("save: {e}"))?;
    Ok(())
}
```

In the test module, add:

```rust
    #[test]
    fn refresh_all_handles_missing_root() {
        with_tmp_local_appdata(|| {
            super::_wipe_for_tests();
            // Manually inject a missing root.
            let mut roots = crate::scan_roots_state::load().unwrap();
            roots.roots.push(crate::scan_roots_state::ScanRoot {
                id: "ghost".to_string(),
                path: "Z:\\nope\\plan9".to_string(),
                last_scanned_at_ms: 1,
            });
            crate::scan_roots_state::save(&roots).unwrap();
            let r = super::refresh_all_scan_roots().expect("ok");
            assert_eq!(r.per_root.len(), 1);
            assert!(r.per_root[0].missing);
        });
    }

    #[test]
    fn remove_scan_root_drops_root_but_keeps_entries() {
        with_tmp_local_appdata(|| {
            super::_wipe_for_tests();
            let tmp = tempdir().unwrap();
            std::fs::create_dir_all(tmp.path().join("a/.git")).unwrap();
            let res = super::scan_for_repos(tmp.path().to_string_lossy().to_string()).expect("ok");
            super::remove_scan_root(res.root_id).expect("ok");
            let roots = crate::scan_roots_state::load().unwrap();
            assert!(roots.roots.is_empty());
            let entries = repos_state::load().unwrap();
            assert_eq!(entries.entries.len(), 1, "scan-sourced entries stay");
        });
    }
```

- [ ] **Step 2: Register the commands**

In `claude-multiplex/src-tauri/src/lib.rs`, append to the handler list:

```rust
            crate::repos::list_scan_roots,
            crate::repos::refresh_all_scan_roots,
            crate::repos::remove_scan_root,
```

- [ ] **Step 3: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml repos 2>&1 | grep "test result"
```

Expected: `17 passed; 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): list/refresh-all/remove scan-root commands"
```

---

## Task 10: panel_state Tauri commands

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos.rs` (or a new small file — see step 1)
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add commands at the bottom of `repos.rs` (above the `#[cfg(test)]` block)**

```rust
#[tauri::command]
pub fn get_panel_state() -> Result<crate::panel_state::PanelState, String> {
    crate::panel_state::load().map_err(|e| format!("load: {e}"))
}

#[tauri::command]
pub fn save_panel_state(state: crate::panel_state::PanelState) -> Result<(), String> {
    crate::panel_state::save(&state).map_err(|e| format!("save: {e}"))
}
```

- [ ] **Step 2: Register the commands**

In `claude-multiplex/src-tauri/src/lib.rs`, append:

```rust
            crate::repos::get_panel_state,
            crate::repos::save_panel_state,
```

- [ ] **Step 3: Verify build**

```bash
cargo build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -3
```

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-9): get_panel_state / save_panel_state commands"
```

---

## Task 11: Integration test — `tests/repos_pipeline.rs`

**Files:**
- Create: `claude-multiplex/src-tauri/tests/repos_pipeline.rs`

- [ ] **Step 1: Write the integration tests**

Create `claude-multiplex/src-tauri/tests/repos_pipeline.rs`:

```rust
//! Integration test for the repos persistence pipeline. Mirrors `layout_pipeline.rs`.

#![cfg(target_os = "windows")]

use claude_multiplex_lib::repos_state::{self, RepoEntry, RepoKind, RepoSource, ReposFile};

mod common;
use common::with_tmp_local_appdata;

#[test]
fn repos_round_trip_preserves_entries() {
    with_tmp_local_appdata(|| {
        let entry = RepoEntry {
            id: "u".to_string(),
            path: "C:\\x\\y".to_string(),
            name: "y".to_string(),
            kind: RepoKind::Git,
            added_at_ms: 1,
            source: RepoSource::Scan { root_id: "r".to_string() },
        };
        let f = ReposFile { entries: vec![entry.clone()] };
        repos_state::save(&f).expect("save");
        let loaded = repos_state::load().expect("load");
        assert_eq!(loaded.entries[0], entry);
    });
}

#[test]
fn repos_default_when_missing() {
    with_tmp_local_appdata(|| {
        let f = repos_state::load().expect("load");
        assert!(f.entries.is_empty());
    });
}
```

- [ ] **Step 2: Expose `repos_state` in the lib**

In `claude-multiplex/src-tauri/src/lib.rs`, find the `mod repos_state;` line and change it to `pub mod repos_state;`.

(Same pattern Plan 8 used for `layout_state`. Check whether existing `mod layout_state;` is `pub`.)

- [ ] **Step 3: Run integration tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test repos_pipeline 2>&1 | grep "test result"
```

Expected: `2 passed; 0 failed`.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/tests/repos_pipeline.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "test(plan-9): repos_pipeline integration test"
```

---

## Task 12: index.html — restructure left column

**Files:**
- Modify: `claude-multiplex/index.html`

- [ ] **Step 1: Replace the current `#bar` and `#layout` blocks**

Open `claude-multiplex/index.html`. Find the current body content (`#bar` + `#layout`) and replace with:

```html
    <div id="bar">
      <span id="hooks-label" class="hooks-label hidden"></span>
      <span class="spacer"></span>
      <select id="layout-mode">
        <option value="auto">Layout: Auto</option>
        <option value="fixed_1x2">Layout: 1×2</option>
        <option value="fixed_2x2">Layout: 2×2</option>
        <option value="fixed_3x3">Layout: 3×3</option>
      </select>
      <button id="settings" class="gear" title="Settings">⚙</button>
    </div>
    <div id="layout">
      <div id="sidebar">
        <div id="repos-panel" class="side-panel">
          <div class="panel-header">
            <span class="panel-title">REPOS</span>
            <button id="repos-new-session" class="primary panel-new-session" disabled>＋ New Session</button>
          </div>
          <div class="panel-actions">
            <button id="repos-scan" class="secondary">Scan folder…</button>
            <button id="repos-add" class="secondary">Add folder…</button>
          </div>
          <div id="repos-tree" class="repo-tree"></div>
        </div>
        <div class="resize-handle vertical" id="resize-vertical"></div>
        <div id="sessions-panel" class="side-panel">
          <div class="panel-header">
            <span class="panel-title">SESSIONS</span>
            <button id="sessions-new-session" class="primary panel-new-session">＋ New Session</button>
          </div>
          <div id="session-list"></div>
        </div>
      </div>
      <div class="resize-handle horizontal" id="resize-horizontal"></div>
      <div id="panes-wrap">
        <button class="page-chevron prev hidden" type="button" tabindex="-1">‹</button>
        <div id="panes"></div>
        <button class="page-chevron next hidden" type="button" tabindex="-1">›</button>
      </div>
    </div>
```

(Top-bar `+ New Session` and `<div class="sidebar-header">SESSIONS</div>` are removed; the existing `#session-list` is now a child of `#sessions-panel`.)

- [ ] **Step 2: Verify tsc clean**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean (HTML changes don't affect tsc, but an associated reference may break — see Task 13 for `#new-session` removal in main.ts; this task may temporarily break wiring).

If tsc complains about a missing element id, that's expected — it's fixed in Task 13.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/index.html
git commit -m "feat(plan-9): index.html — stacked sidebars + resize handles"
```

---

## Task 13: main.ts — wire new buttons; drop top-bar new-session wiring

**Files:**
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Replace the `+ New Session` wiring**

In `claude-multiplex/src/main.ts`, find the existing block:

```ts
  const newSessionBtn = document.getElementById("new-session") as HTMLButtonElement;
  newSessionBtn.addEventListener("click", () => {
    openNewSessionModal().catch(e => console.warn("openNewSessionModal failed:", e));
  });
```

Replace with:

```ts
  const sessionsNewBtn = document.getElementById("sessions-new-session") as HTMLButtonElement;
  sessionsNewBtn.addEventListener("click", () => {
    openNewSessionModal().catch(e => console.warn("openNewSessionModal failed:", e));
  });
```

(The repos-panel button is wired in Task 17.)

- [ ] **Step 2: Verify tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/main.ts
git commit -m "refactor(plan-9): main.ts — sessions-panel + button replaces top-bar one"
```

---

## Task 14: styles.css — repos panel + sessions header + resize handles

**Files:**
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Append the Plan 9 styles to `styles.css`**

```css
/* Plan 9: stacked sidebars + resize handles */
#sidebar {
  display: flex;
  flex-direction: column;
  width: var(--cmx-sidebar-width, 250px);
  flex: 0 0 var(--cmx-sidebar-width, 250px);
}

.side-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
#repos-panel { flex: 0 0 var(--cmx-repos-height, 60%); border-bottom: 1px solid #333; }
#sessions-panel { flex: 1 1 0; min-height: 80px; }

.panel-header {
  display: flex;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid #2f2f2f;
  gap: 6px;
}
.panel-title {
  flex: 1 1 auto;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: #888;
}
.panel-new-session {
  flex: 0 0 auto;
  background: #0a5;
  color: #fff;
  border: 0;
  border-radius: 3px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.panel-new-session:hover { background: #0c6; }
.panel-new-session:disabled { background: #2a3a30; color: #788; cursor: default; }

.panel-actions {
  display: flex;
  gap: 4px;
  padding: 4px 6px;
  border-bottom: 1px solid #2f2f2f;
}
.panel-actions .secondary {
  flex: 1 1 auto;
  background: #1a1a1a;
  color: #aaa;
  border: 1px solid #444;
  padding: 3px 6px;
  border-radius: 3px;
  font-size: 11px;
  cursor: pointer;
}
.panel-actions .secondary:hover { color: #fff; background: #222; }

.repo-tree {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 2px 0;
  font-size: 11px;
}

.repo-row, .dir-row {
  position: relative;
  cursor: pointer;
  user-select: none;
}
.repo-row:hover, .dir-row:hover { background: #252525; }
.repo-row.selected, .dir-row.selected { background: #2a3540; }

.repo-row-header, .dir-row-header {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  color: #ddd;
}
.row-chevron {
  width: 12px;
  text-align: center;
  color: #aaa;
  cursor: pointer;
  flex: 0 0 auto;
}
.row-chevron:hover { color: #fff; }
.row-icon { width: 14px; text-align: center; flex: 0 0 auto; }
.row-icon.git { color: #5fa; }
.row-icon.folder { color: #888; }
.row-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-path {
  font-size: 9px;
  color: #888;
  padding-left: 30px;
  padding-bottom: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.repo-row.missing { opacity: 0.5; }
.repo-row.missing .row-name::after { content: " (missing)"; color: #c33; }

.repo-row .remove-btn {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 16px;
  height: 16px;
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid #555;
  border-radius: 3px;
  color: #aaa;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  z-index: 10;
}
.repo-row:hover .remove-btn { opacity: 1; }
.repo-row .remove-btn:hover { color: #fff; background: #444; }

.repo-row .children, .dir-row .children {
  padding-left: 16px;
}

/* Resize handles */
.resize-handle.vertical {
  flex: 0 0 4px;
  background: transparent;
  cursor: ns-resize;
  border-top: 1px solid #181818;
  border-bottom: 1px solid #181818;
}
.resize-handle.vertical:hover { background: #5fa; }
.resize-handle.horizontal {
  flex: 0 0 4px;
  background: transparent;
  cursor: ew-resize;
  border-left: 1px solid #181818;
  border-right: 1px solid #181818;
}
.resize-handle.horizontal:hover { background: #5fa; }
```

- [ ] **Step 2: Visual sanity check via dev binary (optional)**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

Expected: clean build.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/styles.css
git commit -m "feat(plan-9): repo panel + resize handle CSS"
```

---

## Task 15: panels/repos.ts — types + hydration skeleton (no tree yet)

**Files:**
- Create: `claude-multiplex/src/panels/repos.ts`

- [ ] **Step 1: Create the module with hydration + flat list rendering**

Create `claude-multiplex/src/panels/repos.ts`:

```ts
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
```

- [ ] **Step 2: Wire hydration in main.ts**

In `claude-multiplex/src/main.ts`, find the existing imports block. Add after the `import * as layout from "./layout";` line:

```ts
import * as reposPanel from "./panels/repos";
```

Then find the existing `await layout.hydrateLayoutState(panes);` line. Add directly above it:

```ts
  const reposTree = document.getElementById("repos-tree");
  if (reposTree) await reposPanel.hydrateReposPanel(reposTree);
```

- [ ] **Step 3: Verify tsc + build**

```bash
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/panels/repos.ts claude-multiplex/src/main.ts
git commit -m "feat(plan-9): panels/repos.ts — hydration + flat row rendering"
```

---

## Task 16: panels/repos.ts — selection + remove

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`

- [ ] **Step 1: Add selection wiring + remove-button affordance**

Replace the `buildRepoRow` and `renderTree` functions in `claude-multiplex/src/panels/repos.ts` with:

```ts
function renderTree(): void {
  if (!treeContainer) return;
  treeContainer.innerHTML = "";
  for (const entry of entries) {
    treeContainer.appendChild(buildRepoRow(entry));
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
    if (target.dataset.action === "toggle") return;
    selectFolder(entry.path);
    e.stopPropagation();
  });
  row.appendChild(header);

  const sub = document.createElement("div");
  sub.className = "row-path";
  sub.textContent = entry.path;
  row.appendChild(sub);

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
  btn.disabled = selectedPath === null;
}
```

- [ ] **Step 2: Verify tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/panels/repos.ts
git commit -m "feat(plan-9): panels/repos.ts — selection + remove affordance"
```

---

## Task 17: panels/repos.ts — tree expansion (lazy list_subdirs)

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`

- [ ] **Step 1: Add tree expansion logic**

Append to `claude-multiplex/src/panels/repos.ts`:

```ts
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
  return row;
}
```

Also wire chevron clicks on the repo header. Inside `buildRepoRow`, replace the existing `header.addEventListener("click", e => {...})` block with:

```ts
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
```

- [ ] **Step 2: Verify tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/panels/repos.ts
git commit -m "feat(plan-9): panels/repos.ts — lazy tree expansion + sub-dir selection"
```

---

## Task 18: panels/repos.ts — header buttons (Scan, Add, + New Session)

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Export wiring helpers**

Append to `claude-multiplex/src/panels/repos.ts`:

```ts
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";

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
      await invoke("add_folder", { path: picked });
    } catch (e) {
      console.warn("add_folder failed:", e);
    }
    await reloadEntries();
  });

  buttons.newSessionBtn.addEventListener("click", () => {
    const sel = selectedFolder();
    if (!sel) return;
    onSpawn(sel.path);
  });
}
```

- [ ] **Step 2: Wire from main.ts**

In `claude-multiplex/src/main.ts`, find the block where `reposPanel.hydrateReposPanel` is called. Just below it, add:

```ts
  const reposScanBtn = document.getElementById("repos-scan") as HTMLButtonElement | null;
  const reposAddBtn = document.getElementById("repos-add") as HTMLButtonElement | null;
  const reposNewBtn = document.getElementById("repos-new-session") as HTMLButtonElement | null;
  if (reposScanBtn && reposAddBtn && reposNewBtn) {
    reposPanel.wirePanelButtons(
      { scanBtn: reposScanBtn, addBtn: reposAddBtn, newSessionBtn: reposNewBtn },
      async cwd => {
        try {
          let settings: { default_args?: string[]; default_model?: string };
          try {
            settings = await invoke<{ default_args: string[]; default_model: string }>("get_settings");
          } catch {
            settings = { default_args: [], default_model: "" };
          }
          const args: string[] = [];
          if (settings.default_model) args.push("--model", settings.default_model);
          if (settings.default_args) args.push(...settings.default_args);
          await invoke<string>("spawn_pty", {
            cmd: "",
            args,
            cwd,
            env: [],
            cols: 80,
            rows: 24,
          });
        } catch (e) {
          console.warn("spawn_pty failed:", e);
        }
      },
    );
  }
```

- [ ] **Step 3: Verify tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/panels/repos.ts claude-multiplex/src/main.ts
git commit -m "feat(plan-9): panels/repos.ts — Scan/Add/+ New Session buttons"
```

---

## Task 19: panels/resize_handles.ts — drag-resize wiring + persistence

**Files:**
- Create: `claude-multiplex/src/panels/resize_handles.ts`
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Create the resize module**

Create `claude-multiplex/src/panels/resize_handles.ts`:

```ts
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
```

- [ ] **Step 2: Wire from main.ts**

In `claude-multiplex/src/main.ts`, add to the imports:

```ts
import { hydrateResizeHandles } from "./panels/resize_handles";
```

Then call `await hydrateResizeHandles();` once after the existing `await reposPanel.hydrateReposPanel(...)` line.

- [ ] **Step 3: Verify tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/panels/resize_handles.ts claude-multiplex/src/main.ts
git commit -m "feat(plan-9): resize_handles.ts — drag + persist sidebar width / repo ratio"
```

---

## Task 20: settings modal — Scan roots section

**Files:**
- Modify: `claude-multiplex/src/modals/settings.ts`

- [ ] **Step 1: Add the Scan roots section to `buildModal`**

In `claude-multiplex/src/modals/settings.ts`, find the existing Hooks section markup inside `buildModal`:

```ts
    <div class="section-divider"></div>
    <div class="section-title">Hooks</div>
    <div class="hooks-status" data-status="missing">…</div>
    <div class="hooks-actions">
      <button data-action="install-hooks">Install</button>
      <button data-action="uninstall-hooks">Uninstall</button>
    </div>
```

Add directly below it:

```ts
    <div class="section-divider"></div>
    <div class="section-title">Scan roots <button class="refresh-all" type="button">Refresh all</button></div>
    <div class="scan-roots-list">…</div>
```

- [ ] **Step 2: Add the wiring inside `openSettingsModal`**

After the existing `installBtn` / `uninstallBtn` event listener wiring (just before the Cancel button wiring), add:

```ts
    // Scan roots
    const scanRootsList = modal.querySelector(".scan-roots-list") as HTMLElement;
    const refreshAllBtn = modal.querySelector(".refresh-all") as HTMLButtonElement;
    await renderScanRoots(scanRootsList);
    refreshAllBtn.addEventListener("click", async () => {
      try {
        await invoke("refresh_all_scan_roots");
      } catch (e) {
        console.warn("refresh_all_scan_roots failed:", e);
      }
      await renderScanRoots(scanRootsList);
    });
```

Add the helper at the bottom of the file (above the closing brace of the module):

```ts
interface ScanRootView {
  id: string;
  path: string;
  lastScannedAtMs: number;
  exists: boolean;
}

async function renderScanRoots(container: HTMLElement): Promise<void> {
  let roots: ScanRootView[];
  try {
    roots = await invoke<ScanRootView[]>("list_scan_roots");
  } catch (e) {
    console.warn("list_scan_roots failed:", e);
    roots = [];
  }
  if (roots.length === 0) {
    container.innerHTML = `<div class="helper">No scan roots yet. Use "Scan folder…" in the Repos panel.</div>`;
    return;
  }
  container.innerHTML = "";
  for (const r of roots) {
    const row = document.createElement("div");
    row.className = "scan-root-row";
    row.innerHTML = `
      <span class="scan-root-path${r.exists ? "" : " missing"}">${escapeHtml(r.path)}</span>
      <span class="scan-root-time">${new Date(r.lastScannedAtMs).toLocaleString()}</span>
      <button class="scan-root-remove" type="button" title="Remove from list">×</button>
    `;
    const removeBtn = row.querySelector(".scan-root-remove") as HTMLButtonElement;
    removeBtn.addEventListener("click", async () => {
      try {
        await invoke("remove_scan_root", { id: r.id });
      } catch (e) {
        console.warn("remove_scan_root failed:", e);
      }
      await renderScanRoots(container);
    });
    container.appendChild(row);
  }
}
```

- [ ] **Step 3: Add CSS for the new section**

In `claude-multiplex/src/modals/modals.css` (or `claude-multiplex/src/styles.css` — match where existing modal styles live; for Plan 8 they were in `modals.css`). Append:

```css
.section-title .refresh-all {
  margin-left: 8px;
  background: #1a1a1a;
  border: 1px solid #444;
  color: #aaa;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 11px;
  cursor: pointer;
}
.section-title .refresh-all:hover { color: #fff; background: #222; }
.scan-roots-list { font-size: 12px; }
.scan-root-row {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 0;
  border-bottom: 1px solid #2a2a2a;
}
.scan-root-path { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scan-root-path.missing { color: #c33; }
.scan-root-time { flex: 0 0 auto; color: #888; font-size: 10px; }
.scan-root-remove {
  background: transparent;
  color: #777;
  border: 0;
  cursor: pointer;
  width: 18px;
  height: 18px;
  border-radius: 3px;
}
.scan-root-remove:hover { background: #3a2222; color: #d77; }
```

- [ ] **Step 4: Verify tsc + build**

```bash
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/modals/settings.ts claude-multiplex/src/modals/modals.css
git commit -m "feat(plan-9): settings modal — Scan roots section + Refresh all"
```

---

## Task 21: Pre-flight (mid-plan)

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo test --workspace --manifest-path src-tauri/Cargo.toml 2>&1 | grep "test result"
```

Expected: ≥ 70 tests pass (Plan 8 baseline 53 + 17 new from Plan 9).

- [ ] **Step 2: tsc clean (src + e2e)**

```bash
npx tsc --noEmit 2>&1 | head -10
cd e2e && npx tsc --noEmit 2>&1 | head -10 && cd ..
```

Expected: both clean.

- [ ] **Step 3: tauri build**

```bash
npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

Expected: clean.

- [ ] **Step 4: Manual smoke (optional but recommended)**

```bash
npm run tauri dev
```

Verify:
- App launches with two stacked sidebars in the left column.
- Top-bar `+ New Session` is gone.
- Sessions sidebar header has its own `+ New Session` button (always enabled).
- Repos panel header has a (greyed) `+ New Session` button + `Scan folder…` + `Add folder…`.
- Drag the vertical handle between repos and sessions — the split moves and persists across reload.
- Drag the horizontal handle on the sidebar's right edge — width changes and persists across reload.

Stop the dev binary before continuing.

- [ ] **Step 5: Commit any pre-flight fixes**

```bash
git add -A
git commit -m "fix(plan-9): pre-flight smoke fixes"
```

(Skip if no fixes.)

---

## Task 22: E2E — `repos-add-folder.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-add-folder.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-add-folder.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — add_folder backend command populates the panel", () => {
  it("invoking add_folder via the Tauri bridge renders a row", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "echo", "hi"],
    });

    await waitForAppReady();

    // Use a temp folder we can guarantee exists for this run.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-repos-"));
    try {
      await browser.execute(async (folder: string) => {
        // @ts-expect-error — __TAURI_INTERNALS__ shape is internal
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      await wait(400);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1, "expected 1 repo row after add_folder");
      const name = await rows[0].$(".row-name").getText();
      expect(name).to.equal(path.basename(tmp));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify e2e tsc + run**

```bash
cd e2e && npx tsc --noEmit 2>&1 | head -10
npx wdio run wdio.conf.ts --spec specs/repos-add-folder.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/repos-add-folder.e2e.ts
git commit -m "test(plan-9): e2e — add_folder populates the repos panel"
```

---

## Task 23: E2E — `repos-scan-discovers-repos.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-scan-discovers-repos.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-scan-discovers-repos.e2e.ts`:

```ts
import { browser, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — scan_for_repos discovers git repos and skips pruned dirs", () => {
  it("scanning a tree adds two git repos and ignores node_modules contents", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-scan-"));
    try {
      fs.mkdirSync(path.join(tmp, "alpha", ".git"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "nested", "beta", ".git"), { recursive: true });
      // Pruned: a repo under node_modules should be ignored.
      fs.mkdirSync(path.join(tmp, "node_modules", "ignored", ".git"), { recursive: true });

      const result = await browser.execute(async (root: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("scan_for_repos", { rootPath: root });
      }, tmp);
      await wait(500);

      // The result is a ScanResult — added length 2.
      const added = (result as { added: unknown[] }).added.length;
      expect(added).to.equal(2);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify e2e tsc + run**

```bash
cd e2e && npx tsc --noEmit 2>&1 | head -10
npx wdio run wdio.conf.ts --spec specs/repos-scan-discovers-repos.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/repos-scan-discovers-repos.e2e.ts
git commit -m "test(plan-9): e2e — scan_for_repos discovers + prunes node_modules"
```

---

## Task 24: E2E — `repos-tree-expand.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-tree-expand.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-tree-expand.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — tree expansion shows sub-folders and they are selectable", () => {
  it("clicking the chevron lists sub-dirs; clicking a sub-dir selects it", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-tree-"));
    try {
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "README.md"), "x");

      await browser.execute(async (folder: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      await wait(400);

      // Expand the row.
      const chevron = await $("#repos-tree .repo-row .row-chevron");
      await chevron.click();
      await wait(400);

      const dirRows = await $$("#repos-tree .repo-row .dir-row");
      expect(dirRows.length).to.equal(2, "expected 2 sub-dirs (src, tests; README ignored)");

      // Click a sub-dir body → selected class applied.
      const firstDirHeader = await dirRows[0].$(".dir-row-header");
      await firstDirHeader.click();
      await wait(200);
      const cls = (await dirRows[0].getAttribute("class")) ?? "";
      expect(cls).to.include("selected");

      // Repos `+ New Session` button should now be enabled.
      const btn = await $("#repos-new-session");
      expect(await btn.isEnabled()).to.equal(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd e2e && npx tsc --noEmit && npx wdio run wdio.conf.ts --spec specs/repos-tree-expand.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/repos-tree-expand.e2e.ts
git commit -m "test(plan-9): e2e — tree expansion + sub-dir selection"
```

---

## Task 25: E2E — `repos-spawn-from-selection.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-spawn-from-selection.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-spawn-from-selection.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — Repos panel + New Session spawns with selected cwd", () => {
  it("selecting a folder + clicking the panel button creates a session in that cwd", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-spawn-"));
    try {
      await browser.execute(async (folder: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      await wait(400);

      // Click the row body (not the chevron) to select.
      const rowHeader = await $("#repos-tree .repo-row .repo-row-header");
      await rowHeader.click();
      await wait(200);

      const btn = await $("#repos-new-session");
      expect(await btn.isEnabled()).to.equal(true);
      await btn.click();
      await wait(800);

      const panes = await $$("#panes .pane");
      expect(panes.length).to.equal(1, "expected one pane after spawn");
      const rows = await $$(".session-row");
      expect(rows.length).to.equal(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd e2e && npx tsc --noEmit && npx wdio run wdio.conf.ts --spec specs/repos-spawn-from-selection.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/repos-spawn-from-selection.e2e.ts
git commit -m "test(plan-9): e2e — spawn from repos panel selection"
```

---

## Task 26: E2E — `repos-missing-on-disk.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-missing-on-disk.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-missing-on-disk.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — entries whose path no longer exists are flagged missing", () => {
  it("after deleting the folder and reloading, the row gets the .missing class", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-missing-"));
    await browser.execute(async (folder: string) => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
    }, tmp);
    await wait(400);

    // Delete the folder, then refresh the WebView.
    fs.rmSync(tmp, { recursive: true, force: true });
    await browser.refresh();
    await waitForAppReady();
    await wait(800);

    const row = await $("#repos-tree .repo-row");
    const cls = (await row.getAttribute("class")) ?? "";
    expect(cls).to.include("missing");
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd e2e && npx tsc --noEmit && npx wdio run wdio.conf.ts --spec specs/repos-missing-on-disk.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/repos-missing-on-disk.e2e.ts
git commit -m "test(plan-9): e2e — missing-on-disk entries flagged"
```

---

## Task 27: E2E — `repos-resize-persist.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-resize-persist.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-resize-persist.e2e.ts`:

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — sidebar width + repo-panel ratio persist across reload", () => {
  it("save_panel_state -> refresh -> values applied", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    await browser.execute(async () => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("save_panel_state", {
        state: { sidebarWidthPx: 320, repoPanelRatio: 0.45 },
      });
    });
    await wait(300);

    await browser.refresh();
    await waitForAppReady();
    await wait(800);

    const widthPx = await browser.execute(() => {
      return getComputedStyle(document.documentElement).getPropertyValue("--cmx-sidebar-width").trim();
    });
    expect(widthPx).to.equal("320px");

    const ratio = await browser.execute(() => {
      return getComputedStyle(document.documentElement).getPropertyValue("--cmx-repos-height").trim();
    });
    expect(ratio).to.match(/^45/, `expected ~45%, got: ${ratio}`);
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd e2e && npx tsc --noEmit && npx wdio run wdio.conf.ts --spec specs/repos-resize-persist.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/repos-resize-persist.e2e.ts
git commit -m "test(plan-9): e2e — panel_state persists across reload"
```

---

## Task 28: E2E — `panel-button-disabled-without-selection.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/panel-button-disabled-without-selection.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/panel-button-disabled-without-selection.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — Repos panel + New Session is disabled until a folder is selected", () => {
  it("button is disabled at boot, enabled after selection, disabled again after remove", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const btn = await $("#repos-new-session");
    expect(await btn.isEnabled()).to.equal(false, "expected disabled on empty panel");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-disabled-"));
    try {
      await browser.execute(async (folder: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: folder });
      }, tmp);
      await wait(400);

      // Still disabled until the user actually selects.
      expect(await btn.isEnabled()).to.equal(false, "expected disabled before selection");

      const header = await $("#repos-tree .repo-row .repo-row-header");
      await header.click();
      await wait(200);
      expect(await btn.isEnabled()).to.equal(true, "expected enabled after selection");

      // Hover the row, click − to remove. Selection should clear; button disabled again.
      const row = await $("#repos-tree .repo-row");
      await row.moveTo();
      const removeBtn = await row.$(".remove-btn");
      await removeBtn.click();
      await wait(400);

      expect(await btn.isEnabled()).to.equal(false, "expected disabled after remove");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd e2e && npx tsc --noEmit && npx wdio run wdio.conf.ts --spec specs/panel-button-disabled-without-selection.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/panel-button-disabled-without-selection.e2e.ts
git commit -m "test(plan-9): e2e — panel button disabled without selection"
```

---

## Task 29: E2E — `sessions-button-opens-modal.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/sessions-button-opens-modal.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/sessions-button-opens-modal.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Plan 9 — Sessions panel + New Session opens the existing modal", () => {
  it("clicking the sessions panel button opens the New Session modal", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const sessionsBtn = await $("#sessions-new-session");
    expect(await sessionsBtn.isEnabled()).to.equal(true);
    await sessionsBtn.click();
    await wait(300);

    const modal = await $(".modal.new-session-modal");
    expect(await modal.isExisting()).to.equal(true);
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd e2e && npx tsc --noEmit && npx wdio run wdio.conf.ts --spec specs/sessions-button-opens-modal.e2e.ts 2>&1 | grep -E "PASSED|FAILED|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd ..
git add claude-multiplex/e2e/specs/sessions-button-opens-modal.e2e.ts
git commit -m "test(plan-9): e2e — sessions panel button opens existing modal"
```

---

## Task 30: Existing e2e drift check

**Files:**
- Possibly modify: any existing e2e spec that referenced `#new-session` (the old top-bar id) or `.sidebar-header`.

- [ ] **Step 1: Find references to the removed selectors**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
grep -rn "#new-session\b" specs/ helpers/
grep -rn "sidebar-header" specs/ helpers/
```

For each match: replace `#new-session` with `#sessions-new-session`. The `.sidebar-header` element no longer exists; either remove the assertion or retarget to `.panel-title` if equivalent.

- [ ] **Step 2: Update `helpers/spawn.ts` if it references the old id**

In `claude-multiplex/e2e/helpers/spawn.ts`, find `waitForAppReady`. The current implementation likely waits for `#new-session`:

```ts
await $("#new-session").waitForExist({ timeout: timeoutMs });
```

Change to:

```ts
await $("#sessions-new-session").waitForExist({ timeout: timeoutMs });
```

- [ ] **Step 3: Run the full e2e suite to verify no drift**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
npm run e2e 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: every existing Plan 8 spec still passes; the 8 new Plan 9 specs all pass.

- [ ] **Step 4: Commit any updates**

```bash
cd ..
git add claude-multiplex/e2e/helpers/ claude-multiplex/e2e/specs/
git commit -m "test(plan-9): drift fixes for sidebar id rename"
```

(Skip if no drift.)

---

## Task 31: Full pre-flight verification

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo test --workspace --manifest-path src-tauri/Cargo.toml 2>&1 | grep -E "test result|FAILED" | tail -20
```

Expected: ≥ 70 tests pass; 0 failures.

- [ ] **Step 2: tsc + e2e tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
cd e2e && npx tsc --noEmit 2>&1 | head -10 && cd ..
```

Expected: both clean.

- [ ] **Step 3: tauri build**

```bash
npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

Expected: clean.

- [ ] **Step 4: Full e2e suite**

```bash
cd e2e && npm run e2e 2>&1 | tee /tmp/p9-final-e2e.log | grep -E "Spec Files"
```

Expected: ≥ 39 specs pass (Plan 8's 31 + 8 new from Plan 9).

- [ ] **Step 5: eprintln check**

```bash
cd ..
grep -rn "eprintln!" claude-multiplex/src-tauri/src/
```

Expected: only the intentional `lib.rs:77` tracing-init fallback.

- [ ] **Step 6: Commit any pre-flight fixes**

```bash
git add -A
git commit -m "chore(plan-9): pre-flight test fixes"
```

(Skip if no fixes.)

---

## Task 32: Manual smoke + spike-results doc + merge

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-07-plan-9-smoke.md`

- [ ] **Step 1: Launch dev binary + walk smoke checklist**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npm run tauri dev
```

Walk these:
1. **Layout** — Two stacked sidebars. Top-bar `+ New Session` is gone. Both sidebar headers have `+ New Session` (Repos = greyed; Sessions = enabled).
2. **Add folder** — Click `Add folder…` → pick any folder → row appears in the panel.
3. **Scan folder** — Click `Scan folder…` → pick `C:\source\repos` (or similar) → all your git repos appear as entries. Subsequent re-scans add zero new entries.
4. **Tree expansion** — Click the `▸` chevron on a repo → sub-folders appear → click `▸` on a sub-folder → its sub-folders appear.
5. **Sub-dir cwd** — Select a sub-folder by clicking its body → repo-panel `+ New Session` enables → click → a session spawns with that sub-folder as cwd.
6. **Resize** — Drag the vertical handle between repos and sessions; drag the horizontal handle on the sidebar's right edge. Reload the app; sizes restored.
7. **Missing-on-disk** — Delete a folder you've added in File Explorer; reload the app; the entry shows greyed with `(missing)`.
8. **Settings — Scan roots** — Open Settings → see the Scan roots section listing each scanned root → `Refresh all` → toast/console summary (or no error). Remove a scan root with `×`.
9. **Top-bar absent** — confirm there's no `+ New Session` button in the top bar.

If any of these regress, fix before continuing.

- [ ] **Step 2: Write spike-results doc**

Create `docs/superpowers/spike-results/2026-05-07-plan-9-smoke.md`:

```markdown
# Plan 9 Smoke Verification — 2026-05-07

**Spec:** `docs/superpowers/specs/2026-05-07-claude-multiplex-plan-9-repos-panel-design.md`
**Plan:** `docs/superpowers/plans/2026-05-07-claude-multiplex-plan-9-repos-panel.md`
**Tester:** jeastaugh
**Branch / HEAD:** `feat/plan-9-repos-panel` / <commit>

## Summary

PASS | PARTIAL | FAIL — fill in.

## Pre-flight (T31)

- [ ] cargo test --workspace — <X> passed
- [ ] tsc clean (src + e2e)
- [ ] tauri build with --features test-utils clean
- [ ] Full e2e suite — <X> / <Y> spec files pass
- [ ] zero unintentional eprintln!

## Smoke checklist

### 1. Layout
[fill in]

### 2. Add folder
[fill in]

### 3. Scan folder
[fill in]

### 4. Tree expansion
[fill in]

### 5. Sub-dir cwd
[fill in]

### 6. Resize
[fill in]

### 7. Missing-on-disk
[fill in]

### 8. Settings — Scan roots
[fill in]

### 9. Top-bar absent
[fill in]

## Plan 10 follow-ups

- Drag-and-drop reordering of entries.
- Renaming entries (display-name override).
- Re-evaluating `kind` on refresh (folder → git when `.git` appears).
- `.gitignore`-aware traversal for the scanner.
- Search / filter in the tree.
- "Open in File Explorer" on a row.
- Auto-refresh on filesystem events (FsWatcher).

## Residual debt

[fill in]
```

Fill in actual values after the smoke walk.

- [ ] **Step 3: Commit smoke doc**

```bash
git add docs/superpowers/spike-results/2026-05-07-plan-9-smoke.md
git commit -m "docs(plan-9): smoke-results"
```

- [ ] **Step 4: Merge to master**

```bash
git checkout master
git merge --no-ff feat/plan-9-repos-panel -m "$(cat <<'EOF'
Merge plan 9: repos panel + discovery + sub-dir cwd

Adds a Repos sidebar above the existing Sessions sidebar with scan
discovery (≤10 levels, prunes node_modules/target/etc.), manual folder
add, lazy tree expansion, and sub-directory cwd selection. Top-bar
+ New Session moves into the Sessions sidebar header. Settings gains
a Scan roots section with Refresh-all.

See docs/superpowers/spike-results/2026-05-07-plan-9-smoke.md.
EOF
)"
```

- [ ] **Step 5: Verify final state**

```bash
git log --oneline -5
git status
```

Expected: merge commit at HEAD, clean working tree.

---
