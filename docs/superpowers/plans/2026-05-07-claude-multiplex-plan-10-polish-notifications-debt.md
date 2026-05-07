# Plan 10 — Polish + Hidden-Sessions + Notifications + Test API + Arch Debt

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship 5 themes in one omnibus plan: repo panel polish (search/filter, open-in-explorer, live `kind`, sub-folder validation, `\\?\` migration), hidden-sessions persistence across restart, OS notifications + tray-icon badge, a `window.__cmxTest` test-API namespace that bypasses `browser.refresh()` flakes, and the sessions↔layout dependency inversion.

**Architecture:** Backend changes follow existing patterns (atomic-rename JSON, serde camelCase rename, `with_tmp_local_appdata` test scaffold). Frontend gets a new `notifications.ts` module + `test_api.ts` (Vite-env-gated) module + extensions to `panels/repos.ts`. New Rust `tray.rs` module owns the system-tray icon. Architectural refactor is staged: dispatch events alongside existing direct calls first, verify, then remove the direct calls.

**Tech Stack:** Tauri 2 + `tauri-plugin-notification`, Rust `walkdir` (existing), TypeScript, xterm.js, WebDriverIO, Vite env vars.

**Spec:** `docs/superpowers/specs/2026-05-07-claude-multiplex-plan-10-polish-notifications-debt-design.md`

---

## Task 1: Feature branch + tauri-plugin-notification dependency

**Files:**
- Modify: `claude-multiplex/src-tauri/Cargo.toml`
- Modify: `claude-multiplex/package.json`

- [ ] **Step 1: Create feature branch from master**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git checkout master
git checkout -b feat/plan-10-polish-notifications-debt
```

- [ ] **Step 2: Add `tauri-plugin-notification` to Cargo.toml**

In `claude-multiplex/src-tauri/Cargo.toml` under `[dependencies]`, add:

```toml
tauri-plugin-notification = "2"
```

- [ ] **Step 3: Add `@tauri-apps/plugin-notification` to package.json**

In `claude-multiplex/package.json` under `dependencies`, run:

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npm install @tauri-apps/plugin-notification@^2
```

- [ ] **Step 4: Register the plugin in lib.rs**

Open `claude-multiplex/src-tauri/src/lib.rs`. Find the `tauri::Builder::default()` call inside the `run()` function. Add the plugin call BEFORE the existing `.plugin(tauri_plugin_dialog::init())` line:

```rust
.plugin(tauri_plugin_notification::init())
```

- [ ] **Step 5: Verify build**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -3
npx tsc --noEmit 2>&1 | head -5
```

Expected: clean build, tsc clean.

- [ ] **Step 6: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src-tauri/Cargo.toml claude-multiplex/src-tauri/Cargo.lock claude-multiplex/package.json claude-multiplex/package-lock.json claude-multiplex/src-tauri/src/lib.rs
git commit -m "chore(plan-10): branch + tauri-plugin-notification dependency"
```

---

## Task 2: `\\?\` prefix migration in `repos_state` + `scan_roots_state` load

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos_state.rs`
- Modify: `claude-multiplex/src-tauri/src/scan_roots_state.rs`
- Modify: `claude-multiplex/src-tauri/src/repos.rs` (the `strip_extended_prefix` helper needs to be reused — make it `pub`)

- [ ] **Step 1: Promote `strip_extended_prefix` to pub**

In `claude-multiplex/src-tauri/src/repos.rs`, find the `fn strip_extended_prefix` definition (added in Plan 9's smoke fix) and change it to:

```rust
pub fn strip_extended_prefix(path: &Path) -> PathBuf {
```

- [ ] **Step 2: Add migration to repos_state.rs**

In `claude-multiplex/src-tauri/src/repos_state.rs`, replace the `pub fn load() -> Result<ReposFile>` function with:

```rust
pub fn load() -> Result<ReposFile> {
    let p = path()?;
    if !p.exists() {
        return Ok(ReposFile::default());
    }
    let bytes = std::fs::read(&p)?;
    let mut state: ReposFile = match serde_json::from_slice::<ReposFile>(&bytes) {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "repos.json malformed; using empty list");
            return Ok(ReposFile::default());
        }
    };
    // Plan 10: one-pass `\\?\` prefix migration. Drive-letter extended-length
    // paths are stripped so cmd.exe can use them as cwd. UNC paths are left.
    let mut dirty = false;
    for entry in state.entries.iter_mut() {
        let stripped = crate::repos::strip_extended_prefix(std::path::Path::new(&entry.path));
        let stripped_str = stripped.to_string_lossy().to_string();
        if stripped_str != entry.path {
            entry.path = stripped_str;
            dirty = true;
        }
    }
    if dirty {
        save(&state)?;
    }
    Ok(state)
}
```

- [ ] **Step 3: Add migration to scan_roots_state.rs**

In `claude-multiplex/src-tauri/src/scan_roots_state.rs`, replace the `pub fn load() -> Result<ScanRootsFile>` function with:

```rust
pub fn load() -> Result<ScanRootsFile> {
    let p = path()?;
    if !p.exists() {
        return Ok(ScanRootsFile::default());
    }
    let bytes = std::fs::read(&p)?;
    let mut state: ScanRootsFile = match serde_json::from_slice::<ScanRootsFile>(&bytes) {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(path = %p.display(), error = ?e, "scan_roots.json malformed; using empty list");
            return Ok(ScanRootsFile::default());
        }
    };
    // Plan 10: one-pass `\\?\` prefix migration (same as repos_state).
    let mut dirty = false;
    for root in state.roots.iter_mut() {
        let stripped = crate::repos::strip_extended_prefix(std::path::Path::new(&root.path));
        let stripped_str = stripped.to_string_lossy().to_string();
        if stripped_str != root.path {
            root.path = stripped_str;
            dirty = true;
        }
    }
    if dirty {
        save(&state)?;
    }
    Ok(state)
}
```

- [ ] **Step 4: Add migration tests in repos_state.rs**

In `claude-multiplex/src-tauri/src/repos_state.rs`'s `#[cfg(test)] mod tests` block, append:

```rust
    #[test]
    fn load_strips_extended_prefix_and_writes_back() {
        with_tmp_local_appdata(|| {
            // Seed a repos.json with a \\?\ path manually.
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let dirty_json = r#"{"entries":[{"id":"u","path":"\\\\?\\C:\\foo","name":"foo","kind":"git","addedAtMs":0,"source":{"type":"manual"}}]}"#;
            std::fs::write(&p, dirty_json).unwrap();

            // load() should strip the prefix AND rewrite the file.
            let s = load().expect("load");
            assert_eq!(s.entries[0].path, "C:\\foo");

            let after = std::fs::read_to_string(&p).unwrap();
            assert!(!after.contains(r"\\?\"), "expected disk to be rewritten without \\\\?\\, got: {}", after);

            // Second load is a no-op (file unchanged).
            let mtime1 = std::fs::metadata(&p).unwrap().modified().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
            let _ = load().expect("load again");
            let mtime2 = std::fs::metadata(&p).unwrap().modified().unwrap();
            assert_eq!(mtime1, mtime2, "second load should not rewrite the file");
        });
    }

    #[test]
    fn load_keeps_unc_extended_prefix() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            // \\?\UNC\server\share\foo is a real UNC path; leave alone.
            let json = r#"{"entries":[{"id":"u","path":"\\\\?\\UNC\\server\\share\\foo","name":"foo","kind":"folder","addedAtMs":0,"source":{"type":"manual"}}]}"#;
            std::fs::write(&p, json).unwrap();

            let s = load().expect("load");
            assert_eq!(s.entries[0].path, r"\\?\UNC\server\share\foo");
        });
    }
```

- [ ] **Step 5: Add migration test in scan_roots_state.rs**

In `claude-multiplex/src-tauri/src/scan_roots_state.rs`'s `#[cfg(test)] mod tests` block, append:

```rust
    #[test]
    fn load_strips_extended_prefix_and_writes_back() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            let dirty_json = r#"{"roots":[{"id":"u","path":"\\\\?\\C:\\foo","lastScannedAtMs":0}]}"#;
            std::fs::write(&p, dirty_json).unwrap();

            let s = load().expect("load");
            assert_eq!(s.roots[0].path, "C:\\foo");

            let after = std::fs::read_to_string(&p).unwrap();
            assert!(!after.contains(r"\\?\"), "expected disk to be rewritten without \\\\?\\, got: {}", after);
        });
    }
```

- [ ] **Step 6: Run tests**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo test --manifest-path src-tauri/Cargo.toml repos_state scan_roots_state 2>&1 | grep "test result"
```

Expected: `repos_state` 6 passed (4 existing + 2 new), `scan_roots_state` 3 passed (2 existing + 1 new).

- [ ] **Step 7: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/repos_state.rs claude-multiplex/src-tauri/src/scan_roots_state.rs
git commit -m "feat(plan-10): one-pass \\\\?\\ prefix migration on repos.json + scan_roots.json load"
```

---

## Task 3: Re-evaluate `kind` in `to_view`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos.rs`

- [ ] **Step 1: Update `to_view` to re-evaluate kind**

In `claude-multiplex/src-tauri/src/repos.rs`, find the existing `fn to_view`:

```rust
fn to_view(e: &RepoEntry) -> RepoEntryView {
    let display_path = strip_extended_prefix(Path::new(&e.path)).to_string_lossy().to_string();
    RepoEntryView {
        id: e.id.clone(),
        path: display_path,
        name: e.name.clone(),
        kind: e.kind,
        added_at_ms: e.added_at_ms,
        source: e.source.clone(),
        exists: Path::new(&e.path).exists(),
    }
}
```

Replace with:

```rust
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
```

- [ ] **Step 2: Add a unit test**

In `claude-multiplex/src-tauri/src/repos.rs`'s `#[cfg(test)] mod tests` block, append:

```rust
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
```

- [ ] **Step 3: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml repos:: 2>&1 | grep "test result"
```

Expected: `repos::` count goes from 21 → 22 passed.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs
git commit -m "feat(plan-10): to_view re-evaluates kind on every list_repos render"
```

---

## Task 4: Tauri commands `path_exists` + `open_in_file_explorer`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/repos.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Add `path_exists`**

Append to `claude-multiplex/src-tauri/src/repos.rs` (after the existing `save_panel_state` command, before `#[cfg(test)] mod tests`):

```rust
#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}
```

- [ ] **Step 2: Add `open_in_file_explorer`**

Append directly below `path_exists`:

```rust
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
```

- [ ] **Step 3: Add unit tests**

In `claude-multiplex/src-tauri/src/repos.rs`'s `#[cfg(test)] mod tests` block, append:

```rust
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
```

(We don't unit-test the happy path of `open_in_file_explorer` because it would actually spawn an Explorer window, which is annoying in CI.)

- [ ] **Step 4: Register the commands**

In `claude-multiplex/src-tauri/src/lib.rs`, find the `tauri::generate_handler![...]` block(s) (there are two — `test-utils` and non-`test-utils`). Add to BOTH:

```rust
            crate::repos::path_exists,
            crate::repos::open_in_file_explorer,
```

- [ ] **Step 5: Run tests + build**

```bash
cargo test --manifest-path src-tauri/Cargo.toml repos:: 2>&1 | grep "test result"
cargo build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -3
```

Expected: `repos::` 25 passed (22 + 3 new). Build clean.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/repos.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-10): path_exists + open_in_file_explorer Tauri commands"
```

---

## Task 5: `hidden_sessions` field in `LayoutState`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/layout_state.rs`

- [ ] **Step 1: Add the field**

In `claude-multiplex/src-tauri/src/layout_state.rs`, find the `LayoutState` struct:

```rust
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct LayoutState {
    pub mode: LayoutMode,
    #[serde(default)]
    pub assignments: Vec<Option<String>>,
    #[serde(rename = "currentPage", default)]
    pub current_page: u32,
}
```

Replace with:

```rust
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct LayoutState {
    pub mode: LayoutMode,
    #[serde(default)]
    pub assignments: Vec<Option<String>>,
    #[serde(rename = "currentPage", default)]
    pub current_page: u32,
    #[serde(rename = "hiddenSessions", default)]
    pub hidden_sessions: Vec<String>,
}
```

Also update the `Default` impl directly below:

```rust
impl Default for LayoutState {
    fn default() -> Self {
        Self {
            mode: LayoutMode::Auto,
            assignments: Vec::new(),
            current_page: 0,
            hidden_sessions: Vec::new(),
        }
    }
}
```

- [ ] **Step 2: Update existing tests to include the new field**

In `claude-multiplex/src-tauri/src/layout_state.rs`'s `#[cfg(test)] mod tests` block, find every `LayoutState { ... }` literal in the existing tests. Add `hidden_sessions: vec![]` to each. Specifically, look for tests like `save_then_load_round_trips_fixed_with_assignments` and `layout_mode_serializes_underscore_form` — add the field to their struct literals.

If `default_when_missing` exists and asserts on `hidden_sessions`, add the corresponding check (e.g., `assert!(s.hidden_sessions.is_empty());`).

- [ ] **Step 3: Add a hidden_sessions round-trip test**

Append to the test module:

```rust
    #[test]
    fn hidden_sessions_round_trips() {
        with_tmp_local_appdata(|| {
            let s = LayoutState {
                mode: LayoutMode::Auto,
                assignments: vec![Some("a".to_string())],
                current_page: 0,
                hidden_sessions: vec!["a".to_string(), "b".to_string()],
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.hidden_sessions, vec!["a".to_string(), "b".to_string()]);
        });
    }

    #[test]
    fn pre_plan_10_layout_loads_with_empty_hidden_sessions() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            // No hiddenSessions key.
            let pre_plan_10 = r#"{"mode":"auto","assignments":[],"currentPage":0}"#;
            std::fs::write(&p, pre_plan_10).unwrap();
            let s = load().expect("load");
            assert!(s.hidden_sessions.is_empty());
        });
    }
```

- [ ] **Step 4: Update integration test if any references LayoutState**

Run:

```bash
grep -rn "LayoutState {" claude-multiplex/src-tauri/tests/ claude-multiplex/src-tauri/src/
```

For every literal that doesn't already have `hidden_sessions`, add `hidden_sessions: vec![]`. (This includes `tests/layout_pipeline.rs` if it has any; also any test fixtures inside other source files like `commands.rs` tests.)

- [ ] **Step 5: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml --workspace 2>&1 | grep "test result\|FAILED" | tail -15
```

Expected: all green. `layout_state` count goes up by 2.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/layout_state.rs claude-multiplex/src-tauri/tests/layout_pipeline.rs claude-multiplex/src-tauri/src/commands.rs
git commit -m "feat(plan-10): LayoutState.hidden_sessions field + serde camelCase"
```

(Adjust the staged file list to whichever files actually changed.)

---

## Task 6: `notify_mode` field in Settings

**Files:**
- Modify: `claude-multiplex/src-tauri/src/settings.rs`
- Modify: `claude-multiplex/src-tauri/src/commands.rs` (test fixture)

- [ ] **Step 1: Add the field**

In `claude-multiplex/src-tauri/src/settings.rs`, find the `Settings` struct. Add after the existing `default_auto_grid` field:

```rust
    #[serde(default = "default_notify_mode")]
    pub notify_mode: String,
```

Add the default function near the other defaults:

```rust
fn default_notify_mode() -> String { "unfocused".to_string() }
```

Update `impl Default for Settings`:

```rust
impl Default for Settings {
    fn default() -> Self {
        Self {
            default_cmd: default_cmd_value(),
            default_model: String::new(),
            default_args: Vec::new(),
            default_cwd: None,
            default_auto_grid: default_auto_grid_value(),
            notify_mode: default_notify_mode(),
        }
    }
}
```

- [ ] **Step 2: Update tests**

In `settings.rs`'s `#[cfg(test)] mod tests` block, find tests that construct `Settings { ... }` literals. Add `notify_mode: "unfocused".to_string()` (or `"always".to_string()` to verify round-trip) to each.

Append a round-trip test:

```rust
    #[test]
    fn notify_mode_round_trips() {
        with_tmp_local_appdata(|| {
            let mut s = Settings::default();
            s.notify_mode = "always".to_string();
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded.notify_mode, "always");
        });
    }

    #[test]
    fn pre_plan_10_settings_default_to_unfocused() {
        with_tmp_local_appdata(|| {
            let p = path().unwrap();
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            // Pre-Plan-10 schema (no notify_mode).
            let json = r#"{"default_cmd":"claude","default_model":"","default_args":[],"default_cwd":null,"default_auto_grid":"3x3"}"#;
            std::fs::write(&p, json).unwrap();
            let loaded = load().expect("load");
            assert_eq!(loaded.notify_mode, "unfocused");
        });
    }
```

- [ ] **Step 3: Update commands.rs test fixture**

Run:

```bash
grep -n "default_auto_grid:" claude-multiplex/src-tauri/src/commands.rs
```

For every `Settings { ... }` literal there (e.g. in `resolve_cmd_empty_with_settings_returns_default_cmd`), add `notify_mode: "unfocused".to_string()` to the struct literal.

- [ ] **Step 4: Update integration test**

In `claude-multiplex/src-tauri/tests/settings_pipeline.rs`, find any `Settings { ... }` struct literals. Add `notify_mode: "unfocused".to_string()` (or `"always"` for round-trip variants).

- [ ] **Step 5: Run tests**

```bash
cargo test --manifest-path src-tauri/Cargo.toml --workspace 2>&1 | grep "test result\|FAILED" | tail -15
```

Expected: all green. `settings` count goes up by 2.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src-tauri/src/settings.rs claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/tests/settings_pipeline.rs
git commit -m "feat(plan-10): Settings.notify_mode field (always|unfocused, default unfocused)"
```

---

## Task 7: Wire `hidden_sessions` in layout.ts

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Add `hiddenSessions` to TS LayoutState interface**

In `claude-multiplex/src/layout.ts`, find the existing `LayoutState` interface. Replace with:

```ts
export interface LayoutState {
  mode: LayoutMode;
  assignments: (string | null)[];
  currentPage: number;
  hiddenSessions: string[];
}
```

Update the initial-state literal and the catch-block literal, e.g.:

```ts
let state: LayoutState = { mode: "auto", assignments: [], currentPage: 0, hiddenSessions: [] };
```

```ts
state = { mode: "auto", assignments: [], currentPage: 0, hiddenSessions: [] };
```

- [ ] **Step 2: Hydrate validation: drop unknown hidden-session IDs**

In `hydrateLayoutState`, find the existing `state.assignments = state.assignments.map(...)` validation line. Add directly below:

```ts
  // Plan 10: drop any hidden-session IDs that no longer correspond to a live session.
  state.hiddenSessions = state.hiddenSessions.filter(id => findSession(id) !== undefined);
```

- [ ] **Step 3: Hydrate-merge skips hidden sessions**

In `hydrateLayoutState`, find the existing Plan 9 hydrate-merge block:

```ts
  const known = new Set(state.assignments.filter((s): s is string => s !== null));
  for (const session of getAllSessions()) {
    if (!known.has(session.sessionId)) {
      state.assignments.push(session.sessionId);
    }
  }
```

Replace with:

```ts
  // Plan 10: skip sessions the user explicitly hid in a prior run.
  const known = new Set(state.assignments.filter((s): s is string => s !== null));
  const hidden = new Set(state.hiddenSessions);
  for (const session of getAllSessions()) {
    if (!known.has(session.sessionId) && !hidden.has(session.sessionId)) {
      state.assignments.push(session.sessionId);
    }
  }
```

- [ ] **Step 4: `removeSessionFromGrid` adds to hidden_sessions**

Find the existing `export function removeSessionFromGrid(sessionId: string): void { ... }` body. After the existing logic that clears the assignment, add:

```ts
  if (!state.hiddenSessions.includes(sessionId)) {
    state.hiddenSessions.push(sessionId);
  }
```

(Add this BEFORE the existing `persistLayout()` call.)

- [ ] **Step 5: `showSessionInGrid` removes from hidden_sessions**

Find `export function showSessionInGrid(sessionId: string): void { ... }`. At the top of the function (before any other logic), add:

```ts
  state.hiddenSessions = state.hiddenSessions.filter(id => id !== sessionId);
```

- [ ] **Step 6: `onSessionRemoved` clears the hidden_sessions entry**

Find `export function onSessionRemoved(sessionId: string): void { ... }`. After the existing logic that clears the assignment slot, add:

```ts
  state.hiddenSessions = state.hiddenSessions.filter(id => id !== sessionId);
```

- [ ] **Step 7: Verify tsc clean**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 8: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-10): layout.ts wires hidden_sessions persistence + skip-on-hydrate"
```

---

## Task 8: `notifyMissingPath` toast helper + CSS

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Add the toast helper**

In `claude-multiplex/src/panels/repos.ts`, append at the bottom of the file (above the closing module-level comment if any):

```ts
function notifyMissingPath(missingPath: string): void {
  const wrap = document.getElementById("panes-wrap");
  if (!wrap) return;
  // Spam-click safety.
  wrap.querySelectorAll(":scope > .repos-toast").forEach(el => el.remove());
  const toast = document.createElement("div");
  toast.className = "repos-toast";
  toast.textContent = `Folder no longer exists — refreshing\n${missingPath}`;
  wrap.appendChild(toast);
  window.setTimeout(() => toast.remove(), 2000);
}
```

(The toast is added to `#panes-wrap` rather than the panel itself so it visually surfaces above the main pane area.)

- [ ] **Step 2: Add toast CSS**

In `claude-multiplex/src/styles.css`, append:

```css
/* Plan 10: missing-path toast in the panes area */
.repos-toast {
  position: absolute;
  bottom: 16px;
  right: 16px;
  background: rgba(60, 30, 30, 0.95);
  color: #fff;
  border: 1px solid #c33;
  border-radius: 4px;
  padding: 8px 12px;
  font-size: 12px;
  white-space: pre-line;
  max-width: 480px;
  word-break: break-all;
  pointer-events: none;
  z-index: 1100;
  animation: cmx-repos-toast-fade 2s ease-out forwards;
}
@keyframes cmx-repos-toast-fade {
  0%   { opacity: 0; transform: translateY(8px); }
  10%  { opacity: 1; transform: translateY(0); }
  80%  { opacity: 1; }
  100% { opacity: 0; }
}
```

- [ ] **Step 3: Verify tsc clean**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 4: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/panels/repos.ts claude-multiplex/src/styles.css
git commit -m "feat(plan-10): notifyMissingPath toast helper + CSS"
```

---

## Task 9: Search input + filter logic + pre-load shallow children

**Files:**
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/panels/repos.ts`
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Add the search input to the panel header**

In `claude-multiplex/index.html`, find the existing `#repos-panel` block. The structure is:

```html
<div id="repos-panel" class="side-panel">
  <div class="panel-header">...</div>
  <div class="panel-actions">...</div>
  <div id="repos-tree" class="repo-tree"></div>
</div>
```

Add a new `<div class="panel-search">` between `.panel-header` and `.panel-actions`:

```html
<div id="repos-panel" class="side-panel">
  <div class="panel-header">
    <span class="panel-title">REPOS</span>
    <button id="repos-new-session" class="primary panel-new-session" disabled>＋ New Session</button>
  </div>
  <div class="panel-search">
    <input type="search" id="repos-search" placeholder="Filter…" />
  </div>
  <div class="panel-actions">
    <button id="repos-scan" class="secondary">Scan folder…</button>
    <button id="repos-add" class="secondary">Add folder…</button>
  </div>
  <div id="repos-tree" class="repo-tree"></div>
</div>
```

- [ ] **Step 2: Add CSS for the search bar**

In `claude-multiplex/src/styles.css`, append:

```css
/* Plan 10: repos panel search bar */
.panel-search {
  padding: 4px 6px;
  border-bottom: 1px solid #2f2f2f;
}
.panel-search input[type="search"] {
  width: 100%;
  background: #1a1a1a;
  color: #ddd;
  border: 1px solid #444;
  border-radius: 3px;
  padding: 3px 6px;
  font-size: 11px;
  box-sizing: border-box;
}
.panel-search input[type="search"]:focus {
  outline: none;
  border-color: #5fa;
}
```

- [ ] **Step 3: Add filter state + pre-load logic in repos.ts**

In `claude-multiplex/src/panels/repos.ts`, find the existing module-level state section (where `entries`, `selectedPath`, `expanded`, `subdirCache` live). Add below them:

```ts
let filterText: string = "";
// Snapshot of expansion state taken when filter is activated; restored when cleared.
let expansionPreFilter: Set<string> | null = null;
```

Add a pre-load function (append after `reloadEntries`):

```ts
async function preloadShallowChildren(): Promise<void> {
  const promises = entries.map(async entry => {
    if (subdirCache.has(entry.path)) return; // already loaded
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
```

(Refresh-on-search-focus and refresh-on-panel-reload are wired in steps 6 and 7.)

- [ ] **Step 4: Add filter-matching helpers**

Append after `preloadShallowChildren`:

```ts
function matchesFilter(text: string): boolean {
  if (filterText === "") return true;
  return text.toLowerCase().includes(filterText.toLowerCase());
}

function entryMatchesFilter(entry: RepoEntryView): boolean {
  if (matchesFilter(entry.name) || matchesFilter(entry.path)) return true;
  const children = subdirCache.get(entry.path) ?? [];
  return children.some(c => matchesFilter(c.name) || matchesFilter(c.path));
}
```

- [ ] **Step 5: Replace `renderTree` to apply the filter + auto-expand matched parents**

Find the existing `function renderTree(): void { ... }` block. Replace with:

```ts
function renderTree(): void {
  if (!treeContainer) return;
  treeContainer.innerHTML = "";
  for (const entry of entries) {
    if (filterText !== "" && !entryMatchesFilter(entry)) continue;
    treeContainer.appendChild(buildRepoRow(entry));
    // Plan 10: under filter, auto-expand any repo whose pre-loaded child matches.
    if (filterText !== "") {
      const children = subdirCache.get(entry.path) ?? [];
      const childMatches = children.some(c => matchesFilter(c.name) || matchesFilter(c.path));
      if (childMatches && !expanded.has(entry.path)) {
        // Find the row we just appended and inflate it.
        const headerEl = treeContainer.lastElementChild?.querySelector<HTMLElement>(".repo-row-header");
        if (headerEl) {
          toggleExpand(entry.path, headerEl).catch(err => console.warn(err));
        }
      }
    }
  }
  applySelectionClasses();
  refreshNewSessionButton();
}
```

- [ ] **Step 6: Wire the search input event handler**

In `claude-multiplex/src/panels/repos.ts`, find `hydrateReposPanel`. After the existing `await reloadEntries()` line, append:

```ts
  await preloadShallowChildren();

  const searchInput = document.getElementById("repos-search") as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener("focus", () => {
      // Refresh pre-loaded children right when the user is about to search.
      preloadShallowChildren().catch(err => console.warn("preload failed:", err));
    });
    searchInput.addEventListener("input", () => {
      const next = searchInput.value;
      // First time we activate a non-empty filter: snapshot expansion state.
      if (filterText === "" && next !== "" && expansionPreFilter === null) {
        expansionPreFilter = new Set(expanded);
      }
      // Clearing filter: restore original expansion state.
      if (filterText !== "" && next === "" && expansionPreFilter !== null) {
        expanded.clear();
        for (const p of expansionPreFilter) expanded.add(p);
        expansionPreFilter = null;
      }
      filterText = next;
      renderTree();
    });
  }
```

- [ ] **Step 7: Run preload also after every panel refresh**

Find the existing `export async function refresh(): Promise<void> { await reloadEntries(); }` (or equivalent). Replace with:

```ts
export async function refresh(): Promise<void> {
  await reloadEntries();
  await preloadShallowChildren();
}
```

- [ ] **Step 8: Verify tsc clean**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 9: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/index.html claude-multiplex/src/panels/repos.ts claude-multiplex/src/styles.css
git commit -m "feat(plan-10): search input + filter + pre-load shallow children + auto-expand"
```

---

## Task 10: Open in Explorer button + click-time validation

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Add the Open-in-Explorer button to repo rows**

In `claude-multiplex/src/panels/repos.ts`, find `function buildRepoRow(entry: RepoEntryView): HTMLDivElement { ... }`. Find the spot where the existing remove button is created and appended:

```ts
  // Hover − to remove the entry from the list (does not delete from disk).
  const removeBtn = document.createElement("button");
  removeBtn.className = "remove-btn";
  ...
  row.appendChild(removeBtn);
```

Insert a new button BEFORE the `removeBtn`:

```ts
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
```

- [ ] **Step 2: Add CSS for the new button**

In `claude-multiplex/src/styles.css`, find the existing `.repo-row .remove-btn` rule. Add a sibling rule for `.open-explorer-btn`:

```css
.repo-row .open-explorer-btn {
  position: absolute;
  top: 4px;
  right: 24px; /* sits left of the remove-btn */
  width: 16px;
  height: 16px;
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid #555;
  border-radius: 3px;
  color: #aaa;
  font-size: 11px;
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
.repo-row:hover .open-explorer-btn { opacity: 1; }
.repo-row .open-explorer-btn:hover { color: #fff; background: #444; }
```

- [ ] **Step 3: Verify tsc + build**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 4: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/panels/repos.ts claude-multiplex/src/styles.css
git commit -m "feat(plan-10): Open in File Explorer hover button + click-time exists validation"
```

---

## Task 11: Click-time exists validation for `+ New Session` (panel)

**Files:**
- Modify: `claude-multiplex/src/panels/repos.ts`

- [ ] **Step 1: Wrap the panel `+ New Session` button click**

In `claude-multiplex/src/panels/repos.ts`, find the existing `wirePanelButtons` function. Find the block:

```ts
  buttons.newSessionBtn.addEventListener("click", () => {
    const sel = selectedFolder();
    if (!sel) return;
    onSpawn(sel.path);
  });
```

Replace with:

```ts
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
```

- [ ] **Step 2: Verify tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/panels/repos.ts
git commit -m "feat(plan-10): panel + New Session click-time exists validation"
```

---

## Task 12: Tray icon assets

**Files:**
- Create: `claude-multiplex/icons/tray/tray-empty.png`
- Create: `claude-multiplex/icons/tray/tray-1.png` through `claude-multiplex/icons/tray/tray-9.png`
- Create: `claude-multiplex/icons/tray/tray-9plus.png`

- [ ] **Step 1: Generate placeholder PNG variants programmatically**

Hand-making 11 distinct icons is out of scope for a single task. Instead generate placeholder variants from the existing app icon by overlaying numbers, using a Node script.

Create `claude-multiplex/scripts/generate-tray-icons.mjs`:

```js
// Generate 11 tray icon variants (16×16). Each is a colored square with
// a digit overlay for counts 1-9 and a "+" for 9plus. Acceptable v1 art;
// can be replaced with hand-pixel-art in Plan 11.
import fs from "node:fs";
import path from "node:path";

const out = path.resolve("icons/tray");
fs.mkdirSync(out, { recursive: true });

// Minimal 16×16 PNG generation via the built-in `node:zlib` / raw RGBA encoder.
// To keep dependencies zero, we ship a precomputed base64-encoded set of 11 PNGs
// generated externally and committed here. See generate-tray-icons.README.md for
// how they were produced.
const variants = {
  "tray-empty.png": Buffer.from(`iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGNgGAWjYBSMglEwCkbBKBgFowAAAyAAAUSnH+wAAAAASUVORK5CYII=`, "base64"),
};

for (const [name, buf] of Object.entries(variants)) {
  fs.writeFileSync(path.join(out, name), buf);
  console.log(`wrote ${path.join(out, name)} (${buf.length} bytes)`);
}
```

That script is a stub: it only writes one 16×16 transparent PNG. Replace the `variants` map with all 11 entries by:
1. Taking a known good 16×16 PNG (the existing `claude-multiplex/icons/icon.png` resized to 16×16) as the base.
2. Overlaying the numerals 1 through 9 + "+" using any image tool. Save each as `tray-N.png`.
3. Encoding each as base64 and pasting into the `variants` map.

For initial commit, **commit eleven copies of the existing 32×32 `claude-multiplex/icons/icon.png` renamed appropriately** — visual differentiation can come in a follow-up task. The Rust code only needs distinct paths to swap between.

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
mkdir -p icons/tray
for v in empty 1 2 3 4 5 6 7 8 9 9plus; do
  cp icons/icon.png icons/tray/tray-$v.png
done
```

(Plan 11 will replace these with proper distinct icons.)

- [ ] **Step 2: Reference them in `tauri.conf.json`**

Open `claude-multiplex/src-tauri/tauri.conf.json`. Find the `bundle.resources` array (or `tauri.bundle.resources`). Add (paths are relative to `src-tauri/`):

```json
"resources": [
  "../icons/tray/tray-empty.png",
  "../icons/tray/tray-1.png",
  "../icons/tray/tray-2.png",
  "../icons/tray/tray-3.png",
  "../icons/tray/tray-4.png",
  "../icons/tray/tray-5.png",
  "../icons/tray/tray-6.png",
  "../icons/tray/tray-7.png",
  "../icons/tray/tray-8.png",
  "../icons/tray/tray-9.png",
  "../icons/tray/tray-9plus.png"
]
```

(If `resources` already exists, append to it.)

- [ ] **Step 3: Verify build picks them up**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

Expected: build clean.

- [ ] **Step 4: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/icons/tray/ claude-multiplex/src-tauri/tauri.conf.json
git commit -m "feat(plan-10): tray icon variants (placeholder copies of app icon for v1)"
```

---

## Task 13: `tray.rs` Rust module + `set_attention_count` command

**Files:**
- Create: `claude-multiplex/src-tauri/src/tray.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: Create `tray.rs`**

Create `claude-multiplex/src-tauri/src/tray.rs`:

```rust
//! Plan 10: system tray icon with attention-count badge.
//!
//! 11 pre-baked PNG variants (`tray-empty`, `tray-1`..`tray-9`, `tray-9plus`)
//! get swapped via `set_icon` based on the count. Tooltip is updated to match.
//! Click focuses the main window; no menu in v1.

use tauri::{
    image::Image,
    tray::TrayIcon,
    AppHandle, Manager,
};

const TRAY_ID: &str = "cmx-attention-tray";

fn icon_basename(count: u32) -> &'static str {
    match count {
        0 => "tray-empty.png",
        1 => "tray-1.png",
        2 => "tray-2.png",
        3 => "tray-3.png",
        4 => "tray-4.png",
        5 => "tray-5.png",
        6 => "tray-6.png",
        7 => "tray-7.png",
        8 => "tray-8.png",
        9 => "tray-9.png",
        _ => "tray-9plus.png",
    }
}

fn tooltip_text(count: u32) -> String {
    match count {
        0 => "No sessions need attention".to_string(),
        1 => "1 session needs attention".to_string(),
        n => format!("{n} sessions need attention"),
    }
}

fn load_icon(app: &AppHandle, basename: &str) -> Option<Image<'static>> {
    let path = app
        .path()
        .resolve(format!("icons/tray/{basename}"), tauri::path::BaseDirectory::Resource)
        .ok()?;
    Image::from_path(&path).ok().map(|i| i.to_owned())
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let icon = load_icon(app, icon_basename(0))
        .or_else(|| app.default_window_icon().cloned())
        .ok_or_else(|| tauri::Error::AssetNotFound("tray-empty.png".to_string()))?;
    let app_handle = app.clone();
    let tray = TrayIcon::builder(TRAY_ID)
        .icon(icon)
        .tooltip(tooltip_text(0))
        .show_menu_on_left_click(false)
        .on_tray_icon_event(move |_tray, event| {
            if matches!(event, tauri::tray::TrayIconEvent::Click { .. }) {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.set_focus();
                }
            }
        })
        .build(app)?;
    // Build returns the tray; Tauri's TrayIcon registry holds it for us.
    drop(tray);
    Ok(())
}

pub fn update_count(app: &AppHandle, count: u32) -> tauri::Result<()> {
    let tray = app.tray_by_id(TRAY_ID).ok_or_else(|| tauri::Error::AssetNotFound(TRAY_ID.to_string()))?;
    if let Some(icon) = load_icon(app, icon_basename(count)) {
        let _ = tray.set_icon(Some(icon));
    }
    let _ = tray.set_tooltip(Some(tooltip_text(count)));
    Ok(())
}

#[tauri::command]
pub fn set_attention_count(app: AppHandle, count: u32) -> Result<(), String> {
    update_count(&app, count).map_err(|e| format!("tray update: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_basename_picks_right_variant() {
        assert_eq!(icon_basename(0), "tray-empty.png");
        assert_eq!(icon_basename(1), "tray-1.png");
        assert_eq!(icon_basename(9), "tray-9.png");
        assert_eq!(icon_basename(10), "tray-9plus.png");
        assert_eq!(icon_basename(999), "tray-9plus.png");
    }

    #[test]
    fn tooltip_text_pluralizes_correctly() {
        assert_eq!(tooltip_text(0), "No sessions need attention");
        assert_eq!(tooltip_text(1), "1 session needs attention");
        assert_eq!(tooltip_text(2), "2 sessions need attention");
    }
}
```

- [ ] **Step 2: Register the module + initialize tray + register command**

In `claude-multiplex/src-tauri/src/lib.rs`, add directly below the existing `mod repos;`:

```rust
mod tray;
```

Find the `tauri::Builder::default()` call. Find the `.setup(...)` closure (where `hook_server::start` is called). Inside the closure, after the existing setup logic, add:

```rust
            // Plan 10: initialize the system tray.
            if let Err(e) = crate::tray::init(&app.handle()) {
                tracing::warn!(error = ?e, "tray init failed");
            }
```

In the same file's `tauri::generate_handler![...]` blocks (both `test-utils` and non-`test-utils`), add:

```rust
            crate::tray::set_attention_count,
```

- [ ] **Step 3: Run unit tests + build**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo test --manifest-path src-tauri/Cargo.toml tray:: 2>&1 | grep "test result"
cargo build --manifest-path src-tauri/Cargo.toml 2>&1 | tail -3
```

Expected: `tray::` 2 passed; build clean.

- [ ] **Step 4: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src-tauri/src/tray.rs claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(plan-10): tray.rs — system tray icon + set_attention_count command"
```

---

## Task 14: `notifications.ts` module + sessions dispatch

**Files:**
- Create: `claude-multiplex/src/notifications.ts`
- Modify: `claude-multiplex/src/sessions.ts`
- Modify: `claude-multiplex/src/main.ts`

- [ ] **Step 1: Create `notifications.ts`**

Create `claude-multiplex/src/notifications.ts`:

```ts
import { invoke } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { findSession, getAllSessions } from "./sessions";

interface SettingsLike {
  notify_mode: string;
}

interface SessionStateTransition {
  sessionId: string;
  prevState: string;
  newState: string;
}

let permissionGranted = false;

export async function hydrateNotifications(): Promise<void> {
  try {
    permissionGranted = await isPermissionGranted();
    if (!permissionGranted) {
      const result = await requestPermission();
      permissionGranted = result === "granted";
    }
  } catch (e) {
    console.warn("notification permission check failed:", e);
  }

  window.addEventListener("cmx:session-state-transition", e => {
    const detail = (e as CustomEvent<SessionStateTransition>).detail;
    onSessionStateChanged(detail).catch(err => console.warn("notification handler failed:", err));
  });

  await refreshTrayBadge();
}

async function onSessionStateChanged(detail: SessionStateTransition): Promise<void> {
  const { sessionId, prevState, newState } = detail;
  if (newState === "attention" && prevState !== "attention") {
    let mode = "unfocused";
    try {
      const settings = await invoke<SettingsLike>("get_settings");
      mode = settings.notify_mode;
    } catch (e) {
      console.warn("get_settings (notify_mode) failed:", e);
    }
    const shouldFire =
      mode === "always" ||
      (mode !== "always" && !document.hasFocus()); // unknown values fall back to unfocused
    if (shouldFire && permissionGranted) {
      const entry = findSession(sessionId);
      try {
        sendNotification({
          title: "Claude needs your input",
          body: entry?.name ?? sessionId,
        });
      } catch (e) {
        console.warn("sendNotification failed:", e);
      }
    }
  }
  await refreshTrayBadge();
}

async function refreshTrayBadge(): Promise<void> {
  const count = getAllSessions().filter(s => s.lastState === "attention").length;
  try {
    await invoke("set_attention_count", { count });
  } catch (e) {
    console.warn("set_attention_count failed:", e);
  }
}
```

- [ ] **Step 2: Sessions.ts dispatches state transitions**

In `claude-multiplex/src/sessions.ts`, find the existing `session:state` event handler inside `mountLiveSession`. It looks like:

```ts
  const unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${payload.session_id}`,
    e => {
      console.log("[session:state]", payload.session_id, e.payload);
      const entry = sessions.get(payload.session_id);
      if (!entry) return;
      entry.lastState = e.payload.state;
      ...
```

Modify the handler to capture `prevState` AND dispatch `cmx:session-state-transition`:

```ts
  const unlistenState = await listen<{ state: string; claude_session_id: string | null }>(
    `session:state:${payload.session_id}`,
    e => {
      console.log("[session:state]", payload.session_id, e.payload);
      const entry = sessions.get(payload.session_id);
      if (!entry) return;
      const prevState = entry.lastState;
      entry.lastState = e.payload.state;
      entry.claudeSessionId = e.payload.claude_session_id;
      entry.lastEventAtMs = Date.now();
      updateSessionRow(entry);
      layout.onSessionStateChanged(payload.session_id);
      // Plan 10: dispatch transition event for notifications + future subscribers.
      window.dispatchEvent(
        new CustomEvent("cmx:session-state-transition", {
          detail: { sessionId: payload.session_id, prevState, newState: e.payload.state },
        }),
      );
    },
  );
```

(Adjust the existing handler to match — keep the `updateSessionRow`, `layout.onSessionStateChanged`, and other lines; just add the prevState capture and dispatch.)

- [ ] **Step 3: Hydrate notifications from main.ts**

In `claude-multiplex/src/main.ts`, add to imports:

```ts
import { hydrateNotifications } from "./notifications";
```

Find the location where `await reposPanel.hydrateReposPanel(...)` is called. Add directly below (after all other hydrate calls):

```ts
  await hydrateNotifications();
```

- [ ] **Step 4: Verify tsc clean + build**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

- [ ] **Step 5: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/notifications.ts claude-multiplex/src/sessions.ts claude-multiplex/src/main.ts
git commit -m "feat(plan-10): notifications.ts — attention toast + tray badge + transition events"
```

---

## Task 15: Settings UI — Notifications section

**Files:**
- Modify: `claude-multiplex/src/modals/settings.ts`
- Modify: `claude-multiplex/src/modals/modals.css` (if needed)

- [ ] **Step 1: Add notify_mode to the Settings interface**

In `claude-multiplex/src/modals/settings.ts`, find the `interface Settings { ... }` declaration. Add after `default_auto_grid`:

```ts
  notify_mode: string;
```

Update the catch-block fallback:

```ts
settings = { default_cmd: "claude", default_model: "", default_args: [], default_cwd: null, default_auto_grid: "3x3", notify_mode: "unfocused" };
```

- [ ] **Step 2: Add the dropdown to `buildModal`**

Find the existing Hooks section markup inside the `modal.innerHTML` template (the block with `<div class="section-title">Hooks</div>`). Add a new section directly BEFORE the Hooks section:

```html
    <div class="section-divider"></div>
    <div class="section-title">Notifications</div>
    <div class="field">
      <label>Notify on attention</label>
      <select data-field="notify-mode" class="select">
        <option value="unfocused"${settings.notify_mode === "unfocused" || !["always","unfocused"].includes(settings.notify_mode) ? " selected" : ""}>Only when app is unfocused</option>
        <option value="always"${settings.notify_mode === "always" ? " selected" : ""}>Always</option>
      </select>
      <div class="helper">Fire desktop notifications when Claude needs your input.</div>
    </div>
```

- [ ] **Step 3: Wire the dropdown into Save**

In `openSettingsModal`, find the existing Save handler (around `saveBtn.addEventListener("click", ...)`). Find the `const updated: Settings = { ... };` literal. Add a `notify_mode` field, parsing from the dropdown:

```ts
      const notifyModeSelect = modal.querySelector("[data-field='notify-mode']") as HTMLSelectElement;

      const updated: Settings = {
        default_cmd: cmdInput.value.trim() || "claude",
        default_model: modelInput.value.trim(),
        default_args: parseWhitespaceArgs(argsInput.value),
        default_cwd: cwdInput.value.trim() || null,
        default_auto_grid: autoGridSelect.value || "3x3",
        notify_mode: notifyModeSelect.value || "unfocused",
      };
```

- [ ] **Step 4: Verify tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/modals/settings.ts
git commit -m "feat(plan-10): Settings modal — Notifications section + notify_mode dropdown"
```

---

## Task 16: `test_api.ts` + Vite gating

**Files:**
- Create: `claude-multiplex/src/test_api.ts`
- Modify: `claude-multiplex/src/main.ts`
- Modify: `claude-multiplex/e2e/wdio.conf.ts`

- [ ] **Step 1: Create `test_api.ts`**

Create `claude-multiplex/src/test_api.ts`:

```ts
import { invoke } from "@tauri-apps/api/core";
import * as reposPanel from "./panels/repos";
import { hydrateSidebar } from "./sidebar";

export interface CmxTest {
  refreshRepos: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshLayout: () => Promise<void>;
  getSettings: () => Promise<unknown>;
}

declare global {
  interface Window {
    __cmxTest?: CmxTest;
  }
}

export async function installTestApi(): Promise<void> {
  window.__cmxTest = {
    refreshRepos: async () => {
      await reposPanel.refresh();
    },
    refreshSessions: async () => {
      // Re-render sidebar from current sessions map (no backend round-trip).
      hydrateSidebar();
    },
    refreshLayout: async () => {
      // The layout module doesn't expose a refresh today; trigger via a
      // session-state event so layout's listener (Task 22) re-renders.
      // For now, this is a no-op; specs that need layout refresh use
      // browser.refresh until a layout-specific hook lands.
    },
    getSettings: async () => {
      return await invoke("get_settings");
    },
  };
  console.info("[plan-10] __cmxTest installed");
}
```

- [ ] **Step 2: Conditionally install in main.ts**

In `claude-multiplex/src/main.ts`, find the very last lines of the `DOMContentLoaded` handler (just before the closing braces). Add directly above the closing `});`:

```ts
  if ((import.meta as { env?: { VITE_CMX_TEST_API?: string } }).env?.VITE_CMX_TEST_API === "1") {
    const { installTestApi } = await import("./test_api");
    await installTestApi();
  }
```

- [ ] **Step 3: Pass the env var from wdio.conf.ts**

In `claude-multiplex/e2e/wdio.conf.ts`, find the `onPrepare` hook. Find the line that runs `tauri build`. It's likely:

```ts
execSync("npm run tauri build -- --debug --no-bundle --features test-utils", { stdio: "inherit", cwd: claudeMultiplexDir });
```

Replace with:

```ts
execSync("npm run tauri build -- --debug --no-bundle --features test-utils", {
  stdio: "inherit",
  cwd: claudeMultiplexDir,
  env: { ...process.env, VITE_CMX_TEST_API: "1" },
});
```

- [ ] **Step 4: Verify tsc clean + build**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
cd e2e && npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 5: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/test_api.ts claude-multiplex/src/main.ts claude-multiplex/e2e/wdio.conf.ts
git commit -m "feat(plan-10): test_api.ts — window.__cmxTest namespace (Vite-env-gated)"
```

---

## Task 17: E2E helper `refreshReposPanel` + migrate 5 Plan 9 specs

**Files:**
- Modify: `claude-multiplex/e2e/helpers/spawn.ts`
- Modify: `claude-multiplex/e2e/specs/repos-add-folder.e2e.ts`
- Modify: `claude-multiplex/e2e/specs/repos-scan-discovers-repos.e2e.ts`
- Modify: `claude-multiplex/e2e/specs/repos-tree-expand.e2e.ts`
- Modify: `claude-multiplex/e2e/specs/repos-spawn-from-selection.e2e.ts`
- Modify: `claude-multiplex/e2e/specs/panel-button-disabled-without-selection.e2e.ts`

- [ ] **Step 1: Add the helper**

In `claude-multiplex/e2e/helpers/spawn.ts`, append at the bottom (the `browser` import at the top of the file is already present from prior plans — do NOT add a duplicate import line):

```ts
/**
 * Plan 10: trigger the repos panel to re-read list_repos from the backend
 * without a full WebView refresh (which exercises the about:blank cold-start
 * code path and frequently flakes). Requires the Plan 10 __cmxTest namespace.
 */
export async function refreshReposPanel(): Promise<void> {
  await browser.execute(async () => {
    // @ts-expect-error — __cmxTest is set up by test_api.ts in test builds
    if (window.__cmxTest) await window.__cmxTest.refreshRepos();
  });
}
```

- [ ] **Step 2: Migrate the 5 Plan 9 specs**

For each of these spec files, replace the pattern:

```ts
await browser.refresh();
await waitForAppReady();
await wait(500);
```

With:

```ts
await refreshReposPanel();
await wait(200);
```

Add `refreshReposPanel` to each spec's import statement from `../helpers/spawn`. Specs:
- `claude-multiplex/e2e/specs/repos-add-folder.e2e.ts`
- `claude-multiplex/e2e/specs/repos-scan-discovers-repos.e2e.ts`
- `claude-multiplex/e2e/specs/repos-tree-expand.e2e.ts`
- `claude-multiplex/e2e/specs/repos-spawn-from-selection.e2e.ts`
- `claude-multiplex/e2e/specs/panel-button-disabled-without-selection.e2e.ts`

(Note: not every spec file uses the exact triple `browser.refresh + waitForAppReady + wait` — check each file and replace whichever combination follows a Tauri-bridge `invoke` call.)

- [ ] **Step 3: Verify e2e tsc**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 4: Run the 5 migrated specs**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/repos-add-folder.e2e.ts --spec specs/repos-scan-discovers-repos.e2e.ts --spec specs/repos-tree-expand.e2e.ts --spec specs/repos-spawn-from-selection.e2e.ts --spec specs/panel-button-disabled-without-selection.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: 5/5 PASSED. (If any flake, retry once — the about:blank issue is reduced but not eliminated for the very first spec in a run.)

- [ ] **Step 5: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/helpers/spawn.ts claude-multiplex/e2e/specs/
git commit -m "test(plan-10): refreshReposPanel helper + migrate 5 Plan 9 specs off browser.refresh()"
```

---

## Task 18: Mid-plan pre-flight

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo test --workspace --manifest-path src-tauri/Cargo.toml 2>&1 | grep -E "test result|FAILED" | tail -15
```

Expected: ≥ 90 tests pass. (Plan 9 baseline 80 + ~10 new from Tasks 2-13.)

- [ ] **Step 2: tsc clean (src + e2e)**

```bash
npx tsc --noEmit 2>&1 | head -10
cd e2e && npx tsc --noEmit 2>&1 | head -10 && cd ..
```

- [ ] **Step 3: tauri build**

```bash
npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

Expected: clean.

- [ ] **Step 4: Manual smoke (optional)**

```bash
npm run tauri dev
```

Spot-check:
- Search bar appears, filtering works.
- Hover repo row → both `↗` and `−` buttons appear.
- Open in Explorer works on existing path.
- Hide a session → restart app → still hidden.
- A single session in attention state shows the tray icon (visually a copy of the app icon for now).

- [ ] **Step 5: Commit any pre-flight fixes**

```bash
git add -A
git commit -m "fix(plan-10): mid-plan pre-flight fixes"
```

(Skip if no fixes.)

---

## Task 19: Architectural refactor — Stage 1 (add events alongside direct calls)

**Files:**
- Modify: `claude-multiplex/src/sessions.ts`
- Modify: `claude-multiplex/src/layout.ts`

This task and the next two stage the dependency inversion. **Do NOT skip the stage 1 verification before stage 2** — having both event AND direct paths active first makes it possible to bisect any regression.

- [ ] **Step 1: Dispatch session-added event from sessions.ts**

In `claude-multiplex/src/sessions.ts`, find every place where `layout.onSessionAdded(...)` is called (likely 3 places: in the resumable branch of `addSession`, at the end of `mountLiveSession`, and in `mountAndResumeSession`).

For EACH call, add a `window.dispatchEvent(new CustomEvent("cmx:session-added", { detail: { sessionId: ... } }));` line directly BEFORE the `layout.onSessionAdded` call.

Example (resumable branch):

```ts
    sessions.set(payload.session_id, entry);
    addSessionRow(entry);
    window.dispatchEvent(new CustomEvent("cmx:session-added", { detail: { sessionId: payload.session_id } }));
    layout.onSessionAdded(payload.session_id);
    return;
```

- [ ] **Step 2: Dispatch session-removed event from sessions.ts**

Find every call to `layout.onSessionRemoved(...)` in `sessions.ts` (likely just one, in the `session:removed` listener path or in `removeSession`). Add directly BEFORE:

```ts
window.dispatchEvent(new CustomEvent("cmx:session-removed", { detail: { sessionId } }));
```

- [ ] **Step 3: Add listeners in layout.ts hydrateLayoutState**

In `claude-multiplex/src/layout.ts`, find `hydrateLayoutState`. Just BEFORE the existing `rerender();` call near the end, add:

```ts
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
```

(Note the `if (state.assignments.includes...)` guard — `onSessionAdded` already early-returns in that case, but the guard is explicit.)

- [ ] **Step 4: Verify tsc clean + smoke**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
```

- [ ] **Step 5: Run a regression e2e — pick something stable**

```bash
cd e2e && export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/spawn-multi.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASS. (If FAIL, the events are firing in a different order than the direct calls — investigate before continuing.)

- [ ] **Step 6: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/sessions.ts claude-multiplex/src/layout.ts
git commit -m "refactor(plan-10) stage 1: dispatch session events alongside direct calls"
```

---

## Task 20: Architectural refactor — Stage 2 (drop direct calls)

**Files:**
- Modify: `claude-multiplex/src/sessions.ts`
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Remove direct `layout.onSessionAdded` calls from sessions.ts**

In `claude-multiplex/src/sessions.ts`, delete every `layout.onSessionAdded(...)` line (the ones added in Stage 1 with a dispatch directly above each remain — the dispatches stay).

- [ ] **Step 2: Remove direct `layout.onSessionRemoved` calls from sessions.ts**

Delete every `layout.onSessionRemoved(...)` line.

- [ ] **Step 3: Remove the `panesContainer` early-return guard from `onSessionAdded`**

In `claude-multiplex/src/layout.ts`, find `export function onSessionAdded(sessionId: string): void { ... }`. Remove the line:

```ts
  if (!panesContainer) return;
```

(Stage 1's listener registration is INSIDE `hydrateLayoutState` after `panesContainer` is set, so listeners only fire post-hydrate. Pre-hydrate adds happen during `hydrateFromBackend`; they're caught by the merge step in `hydrateLayoutState`.)

- [ ] **Step 4: Verify tsc clean + run regression e2e**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
cd e2e && export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/spawn-multi.e2e.ts --spec specs/lifecycle.e2e.ts --spec specs/hydrate-renders-panes.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: 3/3 PASSED. (`hydrate-renders-panes` specifically tests the merge-on-hydrate path that the refactor preserves.)

- [ ] **Step 5: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/sessions.ts claude-multiplex/src/layout.ts
git commit -m "refactor(plan-10) stage 2: drop direct layout.onSession* calls; events only"
```

---

## Task 21: Remove `jumpToPage`

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Remove the function and the void suppression**

In `claude-multiplex/src/layout.ts`, find:

```ts
function jumpToPage(page: number): void {
  ...
}
void jumpToPage;
```

Delete both the function and the `void jumpToPage;` line.

- [ ] **Step 2: Verify tsc clean**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
npx tsc --noEmit 2>&1 | head -10
```

Expected: clean.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/layout.ts
git commit -m "chore(plan-10): remove unused jumpToPage helper"
```

---

## Task 22: E2E — `repos-search-filter.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-search-filter.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-search-filter.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — repos panel search/filter", () => {
  it("typing in the search box filters visible rows; clearing restores", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-alpha-"));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-beta-"));
    try {
      for (const folder of [tmpA, tmpB]) {
        await browser.execute(async (p: string) => {
          // @ts-expect-error
          return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
        }, folder);
      }
      await refreshReposPanel();
      await wait(300);

      // Both rows visible.
      let rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(2);

      // Type "alpha" — only the alpha row remains visible.
      const searchInput = await $("#repos-search");
      await searchInput.setValue("alpha");
      await wait(200);
      rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1);
      const name = await rows[0].$(".row-name").getText();
      expect(name).to.match(/alpha/);

      // Clear — both visible again.
      await searchInput.setValue("");
      await wait(200);
      rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(2);
    } finally {
      fs.rmSync(tmpA, { recursive: true, force: true });
      fs.rmSync(tmpB, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
npx tsc --noEmit 2>&1 | head -5
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/repos-search-filter.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/repos-search-filter.e2e.ts
git commit -m "test(plan-10): e2e — repos panel search filters visible rows"
```

---

## Task 23: E2E — `repos-search-finds-subfolder.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-search-finds-subfolder.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-search-finds-subfolder.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — search matches sub-folder names; auto-expands matched parent", () => {
  it("typing a sub-folder name auto-expands the parent repo", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-search-sub-"));
    try {
      fs.mkdirSync(path.join(tmp, "uniqsub"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "other"), { recursive: true });

      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await refreshReposPanel();
      await wait(400);

      // Sanity: tree starts collapsed.
      const collapsedRows = await $$("#repos-tree .repo-row .dir-row");
      expect(collapsedRows.length).to.equal(0);

      // Type a string that matches the sub-folder name.
      const searchInput = await $("#repos-search");
      await searchInput.setValue("uniqsub");
      await wait(500);

      // Parent should auto-expand and reveal the matching sub-folder.
      const dirRows = await $$("#repos-tree .repo-row .dir-row");
      expect(dirRows.length).to.be.greaterThan(0);
      const matchedNames = [];
      for (const r of dirRows) {
        const t = await r.$(".row-name").getText();
        matchedNames.push(t);
      }
      expect(matchedNames).to.include("uniqsub");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
npx tsc --noEmit 2>&1 | head -5
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/repos-search-finds-subfolder.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/repos-search-finds-subfolder.e2e.ts
git commit -m "test(plan-10): e2e — search matches sub-folder names and auto-expands parent"
```

---

## Task 24: E2E — `repos-open-in-explorer.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-open-in-explorer.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-open-in-explorer.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — Open in File Explorer button", () => {
  it("missing path → toast + refresh; existing path → button visible (no actual Explorer in CI)", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-explorer-"));

    await browser.execute(async (p: string) => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
    }, tmp);
    await refreshReposPanel();
    await wait(300);

    // Sanity: button exists.
    const row = await $("#repos-tree .repo-row");
    await row.moveTo();
    const openBtn = await row.$(".open-explorer-btn");
    expect(await openBtn.isExisting()).to.equal(true);

    // Delete the folder, click the button → toast appears + row updates to .missing.
    fs.rmSync(tmp, { recursive: true, force: true });
    await openBtn.click();
    await wait(500);

    const toast = await $("#panes-wrap .repos-toast");
    expect(await toast.isExisting()).to.equal(true, "expected missing-path toast");

    // After refresh, the row gets the .missing class.
    const updatedRow = await $("#repos-tree .repo-row");
    const cls = (await updatedRow.getAttribute("class")) ?? "";
    expect(cls).to.include("missing");
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
npx tsc --noEmit 2>&1 | head -5
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/repos-open-in-explorer.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/repos-open-in-explorer.e2e.ts
git commit -m "test(plan-10): e2e — Open-in-Explorer button + missing-path toast"
```

---

## Task 25: E2E — `repos-kind-reevaluated.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-kind-reevaluated.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-kind-reevaluated.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — to_view re-evaluates kind on every list_repos", () => {
  it("git init after add_folder flips icon from folder to git on next refresh", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-kind-"));
    try {
      // Add as plain folder.
      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await refreshReposPanel();
      await wait(300);

      let icon = await $("#repos-tree .repo-row .row-icon");
      expect((await icon.getAttribute("class")) ?? "").to.include("folder");

      // Out-of-band: create .git directory.
      fs.mkdirSync(path.join(tmp, ".git"), { recursive: true });

      // Refresh and confirm icon flipped.
      await refreshReposPanel();
      await wait(300);
      icon = await $("#repos-tree .repo-row .row-icon");
      expect((await icon.getAttribute("class")) ?? "").to.include("git");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/repos-kind-reevaluated.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/repos-kind-reevaluated.e2e.ts
git commit -m "test(plan-10): e2e — kind re-evaluated on every list_repos render"
```

---

## Task 26: E2E — `repos-subfolder-spawn-validates.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-subfolder-spawn-validates.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-subfolder-spawn-validates.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — sub-folder click-time exists validation", () => {
  it("deleting an expanded sub-folder externally blocks spawn + shows toast", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-sub-validate-"));
    try {
      const subDir = path.join(tmp, "removeMe");
      fs.mkdirSync(subDir, { recursive: true });

      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);
      await refreshReposPanel();
      await wait(300);

      // Expand the row.
      const chevron = await $("#repos-tree .repo-row .row-chevron");
      await chevron.click();
      await wait(400);

      // Select the sub-folder.
      const dirRows = await $$("#repos-tree .repo-row .dir-row");
      expect(dirRows.length).to.be.greaterThan(0);
      const dirHeader = await dirRows[0].$(".dir-row-header");
      await dirHeader.click();
      await wait(200);

      // Delete the sub-folder externally.
      fs.rmSync(subDir, { recursive: true, force: true });

      // Click + New Session — should be blocked, toast appears, no pane.
      const btn = await $("#repos-new-session");
      expect(await btn.isEnabled()).to.equal(true);
      await btn.click();
      await wait(800);

      const toast = await $("#panes-wrap .repos-toast");
      expect(await toast.isExisting()).to.equal(true, "expected missing-path toast");

      const panes = await $$("#panes .pane");
      expect(panes.length).to.equal(0, "expected no spawn for missing sub-folder");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/repos-subfolder-spawn-validates.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/repos-subfolder-spawn-validates.e2e.ts
git commit -m "test(plan-10): e2e — sub-folder click-time validation blocks spawn"
```

---

## Task 27: E2E — `repos-prefix-migration.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/repos-prefix-migration.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/repos-prefix-migration.e2e.ts`:

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, reposPath } from "../helpers/spawn";

void browser;

describe("Plan 10 — \\\\?\\ prefix migration on load", () => {
  it("a repos.json with extended-length paths is rewritten clean on app load", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    // Seed a repos.json BEFORE the app launches with a \\?\ path.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-mig-"));
    const dirty = {
      entries: [
        {
          id: "test-id",
          path: `\\\\?\\${tmp}`,
          name: path.basename(tmp),
          kind: "folder",
          addedAtMs: 1700000000000,
          source: { type: "manual" },
        },
      ],
    };
    fs.mkdirSync(path.dirname(reposPath()), { recursive: true });
    fs.writeFileSync(reposPath(), JSON.stringify(dirty));

    try {
      await waitForAppReady();
      await wait(800);

      const onDisk = JSON.parse(fs.readFileSync(reposPath(), "utf8"));
      expect(onDisk.entries[0].path).to.not.include(`\\\\?\\`);
      expect(onDisk.entries[0].path).to.equal(tmp);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/repos-prefix-migration.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/repos-prefix-migration.e2e.ts
git commit -m "test(plan-10): e2e — \\\\?\\ prefix migration rewrites repos.json on load"
```

---

## Task 28: E2E — `hidden-sessions-persist.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/hidden-sessions-persist.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/hidden-sessions-persist.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

describe("Plan 10 — hidden sessions stay hidden across app reload", () => {
  it("hide via −, refresh, sidebar dimmed + no pane in grid", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();
    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    let panes = await $$("#panes .pane");
    expect(panes.length).to.equal(2);

    // Hide the first via the hover − button.
    const firstPane = panes[0];
    const sessionId = (await firstPane.getAttribute("data-session-id")) ?? "";
    await firstPane.moveTo();
    const removeBtn = await firstPane.$(".remove-btn");
    await removeBtn.click();
    await wait(400);

    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(1);

    // Refresh — hidden session should remain hidden, not auto-restore.
    await browser.refresh();
    await waitForAppReady();
    await wait(800);

    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(1, "expected hidden session to stay out of grid after reload");

    const dimmedRow = await $(`.session-row[data-session-id="${sessionId}"]`);
    const cls = (await dimmedRow.getAttribute("class")) ?? "";
    expect(cls).to.include("hidden-from-grid");
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/hidden-sessions-persist.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/hidden-sessions-persist.e2e.ts
git commit -m "test(plan-10): e2e — hidden sessions persist across reload"
```

---

## Task 29: E2E — `notifications-respects-mode-setting.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/notifications-respects-mode-setting.e2e.ts`

We can't assert OS-toast appearance from CI, so this test verifies the mode-setting's gating logic by intercepting `sendNotification` at the JS layer.

- [ ] **Step 1: Add a JS-side recorder hook in test_api.ts**

In `claude-multiplex/src/test_api.ts`, extend the `CmxTest` interface and `installTestApi`:

```ts
export interface CmxTest {
  refreshRepos: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshLayout: () => Promise<void>;
  getSettings: () => Promise<unknown>;
  // Plan 10: notification recorder for e2e verification.
  notificationsLog: { title: string; body: string }[];
  resetNotifications: () => void;
}

declare global {
  interface Window {
    __cmxTest?: CmxTest;
  }
}

export async function installTestApi(): Promise<void> {
  const log: { title: string; body: string }[] = [];
  window.__cmxTest = {
    refreshRepos: async () => { await reposPanel.refresh(); },
    refreshSessions: async () => { hydrateSidebar(); },
    refreshLayout: async () => {},
    getSettings: async () => await invoke("get_settings"),
    notificationsLog: log,
    resetNotifications: () => { log.length = 0; },
  };
  console.info("[plan-10] __cmxTest installed");
}
```

In `notifications.ts`, replace the direct `sendNotification(...)` call with one that ALSO appends to `window.__cmxTest?.notificationsLog`:

```ts
import { sendNotification as sendNotificationRaw } from "@tauri-apps/plugin-notification";

function sendNotification(args: { title: string; body: string }): void {
  if (window.__cmxTest?.notificationsLog) {
    window.__cmxTest.notificationsLog.push({ title: args.title, body: args.body });
  }
  try {
    sendNotificationRaw(args);
  } catch (e) {
    console.warn("sendNotification failed:", e);
  }
}
```

(Replace `sendNotification(...)` calls in `onSessionStateChanged` to use the local wrapper.)

- [ ] **Step 2: Write the spec**

Create `claude-multiplex/e2e/specs/notifications-respects-mode-setting.e2e.ts`:

```ts
import { browser } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, settingsPath } from "../helpers/spawn";

void browser;

interface RuntimeJson { port: number; token: string; }
function readRuntimeJson(): RuntimeJson {
  const p = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "runtime.json",
  );
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

describe("Plan 10 — notifications respect notify_mode", () => {
  it("notify_mode=always fires notification regardless of focus", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });
    // Override notify_mode in the seeded settings.
    const seeded = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    seeded.notify_mode = "always";
    fs.writeFileSync(settingsPath(), JSON.stringify(seeded));

    await waitForAppReady();
    await wait(500);

    // Reset the recorder.
    await browser.execute(() => {
      // @ts-expect-error
      window.__cmxTest?.resetNotifications();
    });

    // Spawn a session, then drive an Attention transition via the hook server.
    await browser.execute(async () => {
      // @ts-expect-error
      return window.__TAURI_INTERNALS__.invoke("spawn_pty", {
        cmd: "",
        args: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
        cwd: "C:\\Windows",
        env: [],
        cols: 80,
        rows: 24,
      });
    });
    await wait(800);

    // Find the session_id of the spawned row.
    const sessionId = await browser.execute(() => {
      const row = document.querySelector(".session-row");
      return row?.getAttribute("data-session-id") ?? "";
    });
    expect(sessionId).to.match(/[0-9a-f-]{36}/i);

    const rt = readRuntimeJson();
    await fetch(`http://127.0.0.1:${rt.port}/hook`, {
      method: "POST",
      headers: { authorization: `Bearer ${rt.token}`, "content-type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, event: "Notification" }),
    });
    await wait(800);

    // Expect at least one notification recorded.
    const log = await browser.execute(() => {
      // @ts-expect-error
      return window.__cmxTest?.notificationsLog ?? [];
    });
    expect(log.length).to.be.greaterThan(0);
    expect(log[0].title).to.equal("Claude needs your input");
  });
});
```

- [ ] **Step 3: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/notifications-respects-mode-setting.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 4: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src/notifications.ts claude-multiplex/src/test_api.ts claude-multiplex/e2e/specs/notifications-respects-mode-setting.e2e.ts
git commit -m "test(plan-10): e2e — notify_mode=always fires notification regardless of focus"
```

---

## Task 30: E2E — `tray-badge-updates-on-attention.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/tray-badge-updates-on-attention.e2e.ts`

The tray icon swap can't be observed from the WebView. Instead we verify the Rust-side `set_attention_count` was called with the right number, by recording the count through a test-only override in `tray.rs`.

- [ ] **Step 1: Add a recorder in tray.rs (test-utils gated)**

In `claude-multiplex/src-tauri/src/tray.rs`, append (above `#[cfg(test)] mod tests`):

```rust
#[cfg(feature = "test-utils")]
use std::sync::Mutex;
#[cfg(feature = "test-utils")]
static LAST_COUNT: Mutex<Option<u32>> = Mutex::new(None);

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_attention_count_for_test() -> Option<u32> {
    LAST_COUNT.lock().ok().and_then(|g| *g)
}
```

Modify the existing `update_count` to record:

```rust
pub fn update_count(app: &AppHandle, count: u32) -> tauri::Result<()> {
    #[cfg(feature = "test-utils")]
    {
        if let Ok(mut g) = LAST_COUNT.lock() { *g = Some(count); }
    }
    let tray = app.tray_by_id(TRAY_ID).ok_or_else(|| tauri::Error::AssetNotFound(TRAY_ID.to_string()))?;
    if let Some(icon) = load_icon(app, icon_basename(count)) {
        let _ = tray.set_icon(Some(icon));
    }
    let _ = tray.set_tooltip(Some(tooltip_text(count)));
    Ok(())
}
```

Register the test-only command in `lib.rs`'s `test-utils` `generate_handler!` block:

```rust
            #[cfg(feature = "test-utils")]
            crate::tray::_last_attention_count_for_test,
```

- [ ] **Step 2: Write the spec**

Create `claude-multiplex/e2e/specs/tray-badge-updates-on-attention.e2e.ts`:

```ts
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

void browser;

interface RuntimeJson { port: number; token: string; }
function readRuntimeJson(): RuntimeJson {
  const p = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "runtime.json",
  );
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

describe("Plan 10 — tray badge updates as sessions enter attention", () => {
  it("two sessions in attention → set_attention_count called with 2", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    await spawnSession("C:\\Windows");
    await wait(400);
    await spawnSession("C:\\Windows\\System32");
    await wait(400);

    const sessionIds = await browser.execute(() => {
      return Array.from(document.querySelectorAll(".session-row")).map(r =>
        (r as HTMLElement).dataset.sessionId,
      );
    });

    const rt = readRuntimeJson();
    for (const id of sessionIds) {
      await fetch(`http://127.0.0.1:${rt.port}/hook`, {
        method: "POST",
        headers: { authorization: `Bearer ${rt.token}`, "content-type": "application/json" },
        body: JSON.stringify({ session_id: id, event: "Notification" }),
      });
    }
    await wait(800);

    const last = await browser.execute(async () => {
      // @ts-expect-error
      return await window.__TAURI_INTERNALS__.invoke("_last_attention_count_for_test");
    });
    expect(last).to.equal(2);
  });
});
```

- [ ] **Step 3: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/tray-badge-updates-on-attention.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 4: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/src-tauri/src/tray.rs claude-multiplex/src-tauri/src/lib.rs claude-multiplex/e2e/specs/tray-badge-updates-on-attention.e2e.ts
git commit -m "test(plan-10): e2e — set_attention_count called as sessions enter attention"
```

---

## Task 31: E2E — `test-api-refresh-repos.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/test-api-refresh-repos.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/test-api-refresh-repos.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, refreshReposPanel } from "../helpers/spawn";

void browser;

describe("Plan 10 — __cmxTest.refreshRepos refreshes the panel without a full reload", () => {
  it("calling refreshRepos after add_folder shows the new row without browser.refresh", async () => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe", defaultArgs: ["/c", "echo", "hi"] });

    await waitForAppReady();

    // Sanity: __cmxTest is installed.
    const installed = await browser.execute(() => {
      // @ts-expect-error
      return typeof window.__cmxTest?.refreshRepos === "function";
    });
    expect(installed).to.equal(true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmx-test-api-"));
    try {
      await browser.execute(async (p: string) => {
        // @ts-expect-error
        return window.__TAURI_INTERNALS__.invoke("add_folder", { path: p });
      }, tmp);

      // No browser.refresh. Just refreshReposPanel (which calls __cmxTest.refreshRepos).
      await refreshReposPanel();
      await wait(200);

      const rows = await $$("#repos-tree .repo-row");
      expect(rows.length).to.equal(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Verify + run**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npx wdio run wdio.conf.ts --spec specs/test-api-refresh-repos.e2e.ts 2>&1 | grep -E "PASSED in|FAILED in|Spec Files"
```

Expected: PASSED.

- [ ] **Step 3: Commit**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/test-api-refresh-repos.e2e.ts
git commit -m "test(plan-10): e2e — __cmxTest.refreshRepos refreshes without reload"
```

---

## Task 32: Existing e2e drift check

**Files:**
- Possibly modify: any existing e2e spec that broke from refactor side-effects.

- [ ] **Step 1: Run the full suite**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex/e2e
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npm run e2e 2>&1 | tee /tmp/p10-drift.log | grep -E "PASSED in|FAILED in|Spec Files" | tail -50
```

- [ ] **Step 2: Triage failures**

For each failure:
1. Run that one spec in isolation (`npx wdio run wdio.conf.ts --spec specs/<name>`).
2. If it passes → it's the about:blank flake; ignore.
3. If it fails consistently → investigate. Likely culprit: the architectural refactor (Tasks 19/20) changed event ordering. Check test expectations against actual DOM state via diagnostic `browser.execute` blocks.

- [ ] **Step 3: Commit any fixes**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace
git add claude-multiplex/e2e/specs/
git commit -m "test(plan-10): drift fixes from refactor"
```

(Skip if no drift.)

---

## Task 33: Full pre-flight verification

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
cargo test --workspace --manifest-path src-tauri/Cargo.toml 2>&1 | grep -E "test result|FAILED" | tail -20
```

Expected: ≥ 95 tests pass; 0 failures.

- [ ] **Step 2: tsc + e2e tsc clean**

```bash
npx tsc --noEmit 2>&1 | head -10
cd e2e && npx tsc --noEmit 2>&1 | head -10 && cd ..
```

- [ ] **Step 3: tauri build**

```bash
npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

- [ ] **Step 4: Full e2e suite**

```bash
cd e2e && npm run e2e 2>&1 | tee /tmp/p10-final-e2e.log | grep -E "Spec Files"
```

Expected: ≥ 50 specs pass first attempt (Plan 9's 39 + 11 new from Plan 10). Pass rate target: comparable to Plan 9 (account for about:blank flake).

- [ ] **Step 5: eprintln check**

```bash
cd ..
grep -rn "eprintln!" claude-multiplex/src-tauri/src/
```

Expected: only the intentional `lib.rs` tracing-init fallback.

- [ ] **Step 6: Commit any pre-flight fixes**

```bash
git add -A
git commit -m "chore(plan-10): pre-flight test fixes"
```

(Skip if no fixes.)

---

## Task 34: Manual smoke + spike-results doc + merge

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-07-plan-10-smoke.md`

- [ ] **Step 1: Launch dev binary + walk smoke checklist**

```bash
cd /c/Users/jeastaugh/source/repos/Experiments/WorkSpace/claude-multiplex
export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false
npm run tauri dev
```

Walk these:
1. **Search/filter** — type in the search input; rows narrow; auto-expand reveals matched sub-folders; clear restores.
2. **Open in Explorer** — hover any repo row → `↗` button appears left of `−`. Click → File Explorer opens at that path.
3. **Live `kind`** — `git init` an existing folder externally. Trigger panel refresh (e.g., reopen Settings → Refresh all). Icon flips.
4. **Sub-folder validation** — expand a tree, delete a sub-folder externally, click `+ New Session` on it. Toast appears; no spawn.
5. **Prefix migration** — manually edit `repos.json` to insert `\\?\C:\foo` for an existing entry, restart app, confirm `repos.json` is rewritten.
6. **Hidden persistence** — hide a session, restart, sidebar still dimmed, no pane.
7. **Notifications + tray** — drive a session into Attention while window is unfocused (alt-tab to another app). Tray icon + system toast appear.
8. **Settings → notify_mode** — change to "Always", drive Attention while window IS focused. Notification still fires.
9. **__cmxTest** — open dev tools console, type `window.__cmxTest`. Should show the namespace object (in dev/test builds).

If any regress, fix before continuing.

- [ ] **Step 2: Write spike-results doc**

Create `docs/superpowers/spike-results/2026-05-07-plan-10-smoke.md`:

```markdown
# Plan 10 Smoke Verification — 2026-05-07

**Spec:** `docs/superpowers/specs/2026-05-07-claude-multiplex-plan-10-polish-notifications-debt-design.md`
**Plan:** `docs/superpowers/plans/2026-05-07-claude-multiplex-plan-10-polish-notifications-debt.md`
**Tester:** jeastaugh
**Branch / HEAD:** `feat/plan-10-polish-notifications-debt` / <commit>

## Summary

PASS | PARTIAL | FAIL — fill in.

## Pre-flight (T33)

- [ ] cargo test --workspace — <X> passed
- [ ] tsc clean (src + e2e)
- [ ] tauri build with --features test-utils clean
- [ ] Full e2e suite — <X> / <Y> spec files pass
- [ ] zero unintentional eprintln!

## Smoke checklist

### 1. Search/filter
[fill in]

### 2. Open in Explorer
[fill in]

### 3. Live kind
[fill in]

### 4. Sub-folder validation
[fill in]

### 5. Prefix migration
[fill in]

### 6. Hidden persistence
[fill in]

### 7. Notifications + tray
[fill in]

### 8. Settings → notify_mode
[fill in]

### 9. __cmxTest namespace
[fill in]

## Plan 11 follow-ups

- About:blank flake real fix.
- Tray menu (Show window / Quit) and click-to-select-attention-source.
- Pretty hand-pixel-art tray icon variants (replacing the placeholder app-icon copies).
- macOS / Linux tray-icon variants.
- FsWatcher auto-refresh of the repo panel.
- Drag-and-drop reorder of repos.
- Renaming entries.
- `.gitignore`-aware traversal.
- Keyboard shortcuts for page nav (re-introduce jumpToPage).

## Residual debt

[fill in]
```

Fill in actual values from your run.

- [ ] **Step 3: Commit smoke doc**

```bash
git add docs/superpowers/spike-results/2026-05-07-plan-10-smoke.md
git commit -m "docs(plan-10): smoke-results"
```

- [ ] **Step 4: Merge to master**

```bash
git checkout master
git merge --no-ff feat/plan-10-polish-notifications-debt -m "$(cat <<'EOF'
Merge plan 10: polish + hidden-sessions + notifications + test API + arch debt

Adds repo panel polish (search/filter, Open-in-Explorer, live kind,
sub-folder validation, \\?\ migration), hidden-sessions persistence
across restart, OS notification + tray-icon attention badge,
window.__cmxTest namespace for e2e tests, and the sessions↔layout
dependency inversion. See docs/superpowers/spike-results/2026-05-07-plan-10-smoke.md.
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
