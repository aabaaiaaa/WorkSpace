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

use crate::repos_state::{self, RepoEntry, RepoKind, RepoSource};
#[cfg(test)]
use crate::repos_state::ReposFile;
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
    let display_path = strip_extended_prefix(Path::new(&e.path)).to_string_lossy().to_string();
    let exists = Path::new(&e.path).exists();
    // Plan 10: re-evaluate kind on every view. The persisted entry's `kind`
    // is treated as a hint; the live result is what the panel renders.
    let live_kind = if exists && Path::new(&e.path).join(".git").exists() {
        RepoKind::Git
    } else if exists {
        RepoKind::Folder
    } else {
        e.kind
    };
    RepoEntryView {
        id: e.id.clone(),
        path: display_path,
        name: e.name.clone(),
        kind: live_kind,
        added_at_ms: e.added_at_ms,
        source: e.source.clone(),
        exists,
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

/// Windows `Path::canonicalize()` returns extended-length paths (`\\?\C:\...`).
/// `cmd.exe` rejects those as UNC paths and falls back to %SystemRoot%, so we
/// strip the prefix for normal drive-letter paths. `\\?\UNC\server\share\...`
/// must keep its prefix because the path really is UNC.
pub fn strip_extended_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if !rest.starts_with("UNC\\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

fn canon_or_self(path: &Path) -> PathBuf {
    let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    strip_extended_prefix(&canon)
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

use crate::scan_roots_state::{self, ScanRoot};
#[cfg(test)]
use crate::scan_roots_state::ScanRootsFile;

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

#[tauri::command]
pub fn get_panel_state() -> Result<crate::panel_state::PanelState, String> {
    crate::panel_state::load().map_err(|e| format!("load: {e}"))
}

#[tauri::command]
pub fn save_panel_state(state: crate::panel_state::PanelState) -> Result<(), String> {
    crate::panel_state::save(&state).map_err(|e| format!("save: {e}"))
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
pub fn open_in_file_explorer(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("path does not exist: {}", path));
    }
    std::process::Command::new("explorer.exe")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("failed to launch explorer.exe: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repos_state;
    use crate::test_utils::with_tmp_local_appdata;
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

    #[test]
    fn strip_extended_prefix_drops_drive_letter_prefix() {
        let p = Path::new(r"\\?\C:\Users\foo");
        let stripped = super::strip_extended_prefix(p);
        assert_eq!(stripped, PathBuf::from(r"C:\Users\foo"));
    }

    #[test]
    fn strip_extended_prefix_keeps_unc_prefix() {
        let p = Path::new(r"\\?\UNC\server\share\foo");
        let stripped = super::strip_extended_prefix(p);
        assert_eq!(stripped, p.to_path_buf());
    }

    #[test]
    fn strip_extended_prefix_passes_normal_path_through() {
        let p = Path::new(r"C:\Users\foo");
        let stripped = super::strip_extended_prefix(p);
        assert_eq!(stripped, p.to_path_buf());
    }

    #[test]
    fn add_folder_stores_clean_path_no_extended_prefix() {
        with_tmp_local_appdata(|| {
            let tmp = tempdir().unwrap();
            let view = super::add_folder(tmp.path().to_string_lossy().to_string()).expect("ok");
            assert!(!view.path.starts_with(r"\\?\"),
                    "view.path should not have \\\\?\\ prefix, got: {}", view.path);
            let f = repos_state::load().unwrap();
            assert!(!f.entries[0].path.starts_with(r"\\?\"),
                    "stored path should not have \\\\?\\ prefix, got: {}", f.entries[0].path);
        });
    }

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
    fn to_view_returns_live_kind_when_dot_git_appears_after_save() {
        with_tmp_local_appdata(|| {
            let tmp = tempdir().unwrap();
            // Add as a plain folder (no .git yet).
            let view = super::add_folder(tmp.path().to_string_lossy().to_string()).expect("ok");
            assert_eq!(view.kind, RepoKind::Folder);

            // git init the folder out-of-band.
            std::fs::create_dir_all(tmp.path().join(".git")).unwrap();

            // list_repos should report kind: Git now.
            let listed = super::list_repos().expect("ok");
            assert_eq!(listed[0].kind, RepoKind::Git);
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

    #[test]
    fn path_exists_returns_true_for_existing_dir() {
        let tmp = tempdir().unwrap();
        assert!(super::path_exists(tmp.path().to_string_lossy().to_string()));
    }

    #[test]
    fn path_exists_returns_false_for_missing_dir() {
        assert!(!super::path_exists("Z:\\nope\\plan10".to_string()));
    }

    #[test]
    fn open_in_file_explorer_errors_on_missing_path() {
        let err = super::open_in_file_explorer("Z:\\nope\\plan10".to_string()).unwrap_err();
        assert!(err.contains("path does not exist"), "got: {}", err);
    }
}
