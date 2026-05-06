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
}
