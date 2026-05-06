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
