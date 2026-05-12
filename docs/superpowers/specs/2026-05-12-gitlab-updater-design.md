# GitLab Updater — Design Spec

**Date:** 2026-05-12
**Status:** Draft, awaiting user review
**Scope:** Add a self-update feature that checks a private GitLab project for a newer release and replaces the portable Windows binaries in place.

---

## 1. Goals & non-goals

**Goals**

- Detect when a newer release is published in the GitLab project at
  `https://gitlab.com/appliedsystems/experimental/europe/claude-multiplex`
  and offer the user a one-click update.
- Apply the update in place — no second installer, no admin elevation, no
  helper binary.
- Be safe to use mid-day: never corrupt files, never trigger while Claude
  is mid-tool-call (hook child process could be locked).
- Be cross-platform-ready: Windows-only behavior must be isolated to a
  single module so the eventual macOS port is a drop-in.

**Non-goals**

- No code-signing, no signature verification (B-level: SHA-256 only).
- No background download — user explicitly clicks "Update now".
- No silent / auto-applied updates.
- No multi-channel (stable vs. beta) selection.
- No macOS implementation (stub only, returns `Unsupported`).
- No Tauri-plugin-updater integration (its manifest format and signing
  expectations don't fit GitLab Releases).

---

## 2. User-facing flow

1. App starts; ~5 s after boot, a background check hits the GitLab
   Releases API.
2. If a newer `tag_name` is available, a non-modal banner pins to the
   top of the window:
   `claude-multiplex v0.2.0 is available — [What's new ▾] [Update now] [Later]`
3. "What's new" expands the release `description` (markdown rendered if
   the codebase already has a renderer; plain text otherwise).
4. "Later" dismisses the banner for this session only — it returns next
   launch.
5. "Update now" downloads the asset to `%TEMP%`, verifies the SHA-256
   (if present in the release description), and stages the extracted
   files in a temp directory.
6. Before applying, every live session must be in a user-turn state
   (`idle`, `waiting`, or `attention`, or the session is `resumable`).
   If any session is still working, the banner becomes
   `Update paused — these sessions are still working: <names+states>`
   and the apply button re-enables automatically when all sessions
   reach a safe state.
7. Apply: the running app renames its own locked `.exe` files to
   `<name>.old.<tag>`, copies the new files in, spawns the new instance,
   and exits gracefully.
8. The new instance, on startup, deletes any `*.old.*` siblings of its
   own exe path.

Manual "Check for updates now" button lives in Settings → Advanced.

---

## 3. Architecture

A new Rust module owns the lifecycle. The frontend is presentational —
listens to a single event stream, calls a small set of commands.

```
                  ┌─────────── frontend ───────────┐
                  │  <UpdateBanner>                │
                  │   ↑ listens "updater://state"  │
                  │   ↓ invoke updater_*           │
                  └─────────────┬──────────────────┘
                                │ Tauri IPC
                  ┌─────────────▼──────────────────┐
                  │  src-tauri/src/updater/mod.rs  │
                  │  (portable state machine,      │
                  │   GitLab API, SHA verify,      │
                  │   session-busy gate)           │
                  └─────────┬──────────────┬───────┘
                            │              │
                  ┌─────────▼──────┐   ┌───▼──────────────────┐
                  │ GitLab API     │   │ platform::Impl       │
                  │ /releases?     │   │  ├ platform_windows  │
                  │ per_page=1     │   │  └ platform_macos    │
                  └────────────────┘   │     (stub)           │
                                       └──────────────────────┘
```

Portable state machine:

```
Idle → Checking → UpToDate
              └→ Available(release) → Downloading → Verifying → Staged
                                                              └→ Failed(reason)
                                    Staged → (busy gate) → Applying → Applied → (relaunch)
                                                        └→ SessionsBusy(...) → (back to Staged when safe)
              └→ Failed(reason)
```

State transitions emit a single Tauri event `"updater://state"`. The
banner re-renders on every emit; there is no polling.

---

## 4. Module layout

```
src-tauri/src/updater/
   mod.rs              ── 100% portable: state machine, GitLab API,
                          SHA verify, settings glue, command handlers,
                          session-busy guard.
   platform.rs         ── trait UpdaterPlatform { ... }
   platform_windows.rs ── #[cfg(target_os = "windows")]
   platform_macos.rs   ── #[cfg(target_os = "macos")]    (stub)
```

### The platform trait

```rust
pub trait UpdaterPlatform {
    /// Glob/regex matching the asset to download from the release.
    /// Windows: "claude-multiplex-v*-windows-x64.zip"
    fn asset_pattern() -> &'static str;

    /// Files we expect to find in the extracted archive and replace
    /// in place.
    fn expected_payload() -> &'static [&'static str];

    /// Apply the staged update to install_dir. Owns ALL platform-specific
    /// file-replacement semantics (rename-while-running on Windows;
    /// .app-bundle swap on macOS).
    fn apply(staged_dir: &Path, install_dir: &Path) -> Result<()>;

    /// Best-effort cleanup of leftover files from a prior apply.
    fn cleanup_residue(install_dir: &Path) -> Result<()>;

    /// Spawn the freshly-installed app and request graceful exit of self.
    fn relaunch(install_dir: &Path) -> Result<()>;
}
```

`updater::mod` calls these through `type P = platform::Impl;` resolved
at compile time. Nothing in `mod.rs` references `MoveFileExW`, `.exe`,
`.app`, `MOVEFILE_REPLACE_EXISTING`, or any OS-specific path quirk.

### platform_windows.rs header (documented quirks)

```rust
//! Windows-specific updater behaviour.
//!
//! ## Why this file exists
//! Windows locks a running .exe against overwrite but ALLOWS it to be
//! renamed (MoveFileExW). We exploit that to update in place from inside
//! the running process — no helper binary, no script.
//!
//! ## Quirks captured here (and ONLY here)
//! 1. Rename-while-running:
//!      claude-multiplex.exe       → claude-multiplex.exe.old.<tag>
//!      claude-multiplex-hook.exe  → claude-multiplex-hook.exe.old.<tag>
//! 2. MOVEFILE_REPLACE_EXISTING semantics on the destination.
//! 3. *.old.* cleanup pass on startup.
//! 4. Sentinel file ".update-in-progress" for interrupted-swap recovery.
//! 5. Hook child .exe lock-during-tool-call is GUARDED in portable code
//!    (updater::mod) via the session-busy gate, so this file never sees
//!    a locked hook.exe under normal operation.
//!
//! ## macOS counterpart
//! See platform_macos.rs. macOS does NOT need any of this — Unix
//! unlink-while-open semantics let `fs::rename` of the .app bundle work
//! atomically.
```

### platform_macos.rs (stub)

Implements the trait but returns `Err(UpdateError::Unsupported)` from
every method except `cleanup_residue` (no-op). Header documents the
intended approach (replace `Claude Multiplex.app` wholesale, or adopt
Sparkle later) so the port doesn't redesign from scratch.

---

## 5. The swap (Windows)

Inside `platform_windows::apply`:

```
1. Build a manifest: every file in the staged dir, relative path preserved.
2. Write sentinel: install_dir/.update-in-progress
3. For each target file in install_dir we're about to replace:
     a. If file is locked-while-running (the 2 .exes), rename in place:
            MoveFileExW(name, name+".old."+tag, MOVEFILE_REPLACE_EXISTING)
     b. Non-locked files (README, LICENSE) skip the rename — they'll
        be overwritten in step 4.
4. Copy every staged file into install_dir.
5. Delete sentinel.
6. Return Ok to the portable layer, which then calls relaunch().
```

`platform_windows::relaunch`:

```
1. Command::new(install_dir.join("claude-multiplex.exe"))
       .current_dir(install_dir).spawn()?
2. Caller (updater::mod) emits Applied and calls lifecycle::request_clean_exit().
```

`platform_windows::cleanup_residue` (called on startup from `lifecycle.rs`):

```
For every entry in install_dir matching glob "*.old.*":
    fs::remove_file(entry).ok();   // failures: try again next launch
If sentinel exists AND *.old.* files exist → rollback path:
    rename "<name>.old.<tag>" back to "<name>", best-effort.
```

### Failure handling

| Failure point | Behaviour |
|---|---|
| Rename step fails | Roll back any renames already done; emit `Failed(FileLock)`. Don't proceed to copy. |
| Copy mid-way fails | Same rollback. Emit `Failed(FileLock)`. |
| Spawn of new exe fails | Swap is already committed to disk (new files in place, old files renamed); no rollback. Banner: "Update applied but couldn't relaunch — close and reopen manually". Sentinel was already deleted in step 5, so next startup proceeds normally and cleans the `.old.<tag>` siblings. |
| Download truncated / SHA mismatch | Abort before any swap. Temp files cleaned. |
| Network / 401 / 403 | Banner shows actual reason ("GitLab returned 401 — check your PAT"). |

---

## 6. Components

### Rust (`src-tauri/src/updater/mod.rs`)

| Item | Responsibility |
|---|---|
| `ReleaseInfo` struct | Deserialised GitLab release: `tag_name`, `name`, `description`, `assets.links[]` |
| `parsed_sha256(description) -> Option<String>` | Scans description for `sha256:\s*([0-9a-f]{64})` |
| `pick_zip_asset(release) -> Result<AssetLink>` | Finds zip asset matching `platform::Impl::asset_pattern()` |
| `check() -> Result<CheckOutcome>` | `GET {releases_url}?per_page=1`, compare tag to `app_info::version()` |
| `download(release) -> Result<PathBuf>` | Stream to `%TEMP%`, verify SHA-256 if present (warn-only if absent) |
| `stage(zip_path) -> Result<PathBuf>` | Extract, validate `platform::Impl::expected_payload()` present |
| `apply_and_relaunch(staged)` | Calls busy-gate, then `platform::Impl::apply`, then `relaunch` |
| `cleanup_old_files()` | Wraps `platform::Impl::cleanup_residue`; called from `lifecycle.rs::init` |
| `assert_all_sessions_safe()` | Portable busy-gate — see §7 |

Constants:

```rust
// Mirrors USER_TURN_STATES in src/notifications.ts. If you add a state
// to one list, add it to the other. (Future refactor: hoist the
// canonical state list into Rust and expose via Tauri command.)
const SAFE_TO_UPDATE_STATES: &[&str] = &["idle", "waiting", "attention"];
```

### Tauri commands (`commands.rs`)

| Command | Calls |
|---|---|
| `updater_check()` | `updater::check()` — invoked on startup (debounced ~5s) and by the manual button |
| `updater_apply()` | `download → stage → apply_and_relaunch` |
| `updater_dismiss()` | Sets in-memory "dismissed this session" flag |
| `updater_test_connection()` | Settings page: `GET /user` to validate PAT |
| `_inject_update_state_for_test(state, release_json)` | `#[cfg(any(test, feature = "test-utils"))]` — drives banner deterministically in e2e |

### Settings (`settings.rs`) — new fields

```rust
#[serde(default = "default_gitlab_pat_env_var")]
pub gitlab_pat_env_var: String,       // default: "GITLABMCP_PAT"

#[serde(default = "default_gitlab_releases_url")]
pub gitlab_releases_url: String,      // default: prod URL below

fn default_gitlab_pat_env_var() -> String { "GITLABMCP_PAT".to_string() }
fn default_gitlab_releases_url() -> String {
    "https://gitlab.com/api/v4/projects/\
     appliedsystems%2Fexperimental%2Feurope%2Fclaude-multiplex\
     /releases".to_string()
}
```

Old `settings.json` files load these via `serde(default = ...)` — no
schema-version dance, no migration code. Matches the existing pattern
established by `default_cmd`, `default_notify_mode`, etc.

### Frontend

- `src/updater_banner.ts` (or `.tsx` if React in use) — slim component
  pinned to top of window. Subscribes to `"updater://state"`.
- "What's new" expand renders the release description.
- Settings → Advanced gains a **Updates** section (see §8).
- Wizard gets one new step: "GitLab updates" — see §9.

---

## 7. The session-busy gate

A hard precondition, run twice — when the user clicks "Update now", and
again immediately before `platform::Impl::apply`. The second check
catches the race where a session transitions out of user-turn while the
user is reading the banner.

```rust
fn is_safe_to_update_past(state: &str) -> bool {
    SAFE_TO_UPDATE_STATES.contains(&state) || state == "resumable"
}

fn assert_all_sessions_safe() -> Result<(), UpdateError> {
    let busy: Vec<_> = state_store::sessions()
        .iter()
        .filter(|s| !is_safe_to_update_past(&s.state))
        .map(|s| (s.name.clone(), s.state.clone()))
        .collect();
    if !busy.is_empty() {
        return Err(UpdateError::SessionsBusy(busy));
    }
    Ok(())
}
```

This lives in portable code so the macOS port inherits it. macOS doesn't
need it for file-lock reasons but DOES need it: a hook child mid-flight
when the parent vanishes for the swap is bad on any OS.

**Download is NOT gated.** Users can download while sessions are
working; only the swap is gated. Less waiting, same safety.

The banner auto-re-enables the apply button when the last busy session
transitions to a safe state — it subscribes to the same session-state
event stream that drives the tray attention count.

---

## 8. Error UX (banner state table)

| State | Banner content |
|---|---|
| `UpToDate` | hidden |
| `Available(v)` | `claude-multiplex v0.2.0 is available — [What's new ▾] [Update now] [Later]` |
| `Downloading(pct)` | `Downloading v0.2.0… 45%  [Cancel]` |
| `Verifying` | `Verifying download…` |
| `Staged` | `Update ready — [Restart now] [Restart later]` |
| `Applying` | `Updating files… do not close the app` |
| `Failed(NetworkError)` | `Couldn't reach GitLab. Check your connection. [Retry]` |
| `Failed(AuthError)` | `GitLab rejected your token. Open Settings → Advanced to fix your PAT. [Open Settings] [Retry]` |
| `Failed(NotConfigured)` | `Update check is off — no GitLab PAT found in env var GITLABMCP_PAT. [Open Settings] [Dismiss]` |
| `Failed(ChecksumMismatch)` | `Download was corrupted or tampered with. [Retry]` |
| `Failed(SessionsBusy([(name,state)]))` | `Update paused — these sessions are still working: api-refactor (processing), infra-poc (processing). [Try again now]` |
| `Failed(FileLock)` | `Couldn't replace files — antivirus may be holding them. [Retry] [Show details]` |
| `Failed(LaunchFailed)` | `Update applied, but couldn't relaunch. Close the app and double-click claude-multiplex.exe again.` |

### Settings → Advanced → Updates

```
┌─ Updates ─────────────────────────────────────────────┐
│ GitLab PAT env var:    [GITLABMCP_PAT________________]│
│                        ✓ Detected (token …a3f2)       │
│                        ✗ Not set in your environment  │
│                                                       │
│ Releases URL:          [https://gitlab.com/api/v4/…  ]│
│                                                       │
│ [ Test connection ]    [ Check for updates now ]      │
│                                                       │
│ Last check: 2026-05-12 09:14   ✓ You're on the latest │
└───────────────────────────────────────────────────────┘
```

The "Detected" indicator reads `std::env::var(&pat_env_var)` live and
shows only the last 4 chars of the token. The PAT itself is never
logged; only its presence/absence and last-4 fingerprint.

---

## 9. Wizard step

Adds a new step "GitLab updates" between the existing steps. The step:

- Explains the env-var approach in one short paragraph.
- Pre-fills the env-var name field with `GITLABMCP_PAT`.
- Shows live detection: "✓ found in your environment" or
  "✗ not set — you can fix this later in Settings → Advanced".
- Pre-fills the Releases URL field with the default.
- Offers a `[Skip — set up later]` link as well as `[Next]`.

The smoke test asserts the wizard at 6 steps and walks each
(`.wizard-step-num` = "1"…"6"). Adding this step bumps to 7. The
implementation plan must update wizard model, frontend component, AND
the smoke spec in the same atomic task — see §11.

---

## 10. Testing strategy

### Portable unit tests (`updater/mod.rs`, against `MockPlatform`)

| Test | Asserts |
|---|---|
| `check_returns_up_to_date_when_tag_matches_current` | No banner; `UpToDate` |
| `check_returns_available_when_tag_newer` | Banner; SHA parsed from description |
| `check_handles_missing_sha_with_warn_not_fail` | Download proceeds, warning logged |
| `check_surfaces_401_as_auth_error` | `Failed(AuthError)` |
| `check_surfaces_network_error` | `Failed(NetworkError)`; retry restores `Idle` |
| `download_verifies_sha256` | Tampered byte → `Failed(ChecksumMismatch)` |
| `apply_blocked_when_any_session_not_in_safe_state` | Table-driven over every non-safe state |
| `apply_proceeds_when_all_sessions_safe` | Reaches platform call |
| `banner_auto_enables_when_last_busy_session_reaches_safe_state` | Transition from `SessionsBusy` back to `Staged` |
| `settings_default_for_pat_env_var_when_field_absent` | Old settings.json deserialises with `"GITLABMCP_PAT"` |
| `settings_default_for_releases_url_when_field_absent` | Same |
| `state_emits_event_on_every_transition` | No polling needed |
| `dismiss_during_session_suppresses_banner_until_restart` | In-memory flag |

### Platform-Windows integration tests (`platform_windows.rs`)

| Test | Asserts |
|---|---|
| `rename_running_exe_succeeds` | Smoke test of the Windows trick: spawn a tiny child, hold open, rename |
| `apply_replaces_locked_and_unlocked_files` | Mix of .exe + README.md swap |
| `apply_rolls_back_on_copy_failure` | Inject failure mid-copy; original names restored |
| `cleanup_residue_removes_old_files` | Pre-seed `*.old.*`, run cleanup |
| `sentinel_file_recovery` | Pre-seed sentinel + `.old.*`, assert rollback on next start |

### E2E (Playwright / WDIO)

One new spec, using `_inject_update_state_for_test` to drive the banner
deterministically — no stub HTTP server.

| Test | Asserts |
|---|---|
| `updater_banner_appears_when_available_state_injected` | Inject `Available(v0.2.0)` → banner appears with "Update now" |
| `updater_banner_shows_busy_sessions_clearly` | Inject `SessionsBusy([("api-refactor","processing")])` → names + states visible |
| `updater_dismiss_hides_banner_for_session` | Click Later → banner gone; reload → returns (configurable in test) |

We deliberately do **not** E2E the actual swap+relaunch — too brittle
on a tauri-driver test session, and the integration tests cover the
swap mechanics. The real swap is exercised manually by the developer
cutting each release.

### What's not tested

- macOS path: covered only by the `Unsupported` error case.
- Real GitLab end-to-end: manual smoke before each release.

---

## 11. Impact on the master test infrastructure

Master merged two e2e changes today (commits `25b8f78`, `63d87f2`,
`5242c6d`) that touch the surfaces this plan modifies:

1. **`app-smoke.e2e.ts` hard-asserts wizard at 6 steps** (lines 86, 91,
   101, 113, 131, 136-137). Adding the GitLab-updates wizard step bumps
   to 7. The wizard model, frontend, AND smoke spec must all update in
   the same atomic task in the implementation plan.

2. **`writeTestSettings` (`e2e/helpers/spawn.ts:42-71`)** writes a
   deterministic settings.json for every spec. Without changes, a fresh
   test run with the updater enabled would fire a startup check 5 s in
   and — if `GITLABMCP_PAT` is set on the dev machine — could render a
   banner over the test's first assertions.

   **Required:** extend `writeTestSettings` to set
   `gitlab_pat_env_var: "CMX_TEST_NO_UPDATER_PAT"` (a name that will
   never exist in the environment) so the check resolves to
   `NotConfigured` and stays silent. Add an `enableUpdater?: boolean`
   option for the single spec that exercises the banner.

3. **Establish `_for_test` command pattern.** Plan-12 introduced
   `reset_session_state_for_test` and `_last_attention_count_for_test`.
   `_inject_update_state_for_test` follows the same pattern, gated by
   `#[cfg(any(test, feature = "test-utils"))]`.

4. **No impact on Rust unit tests or platform-Windows integration
   tests** — they live in `src-tauri/` and don't touch e2e.

---

## 12. Settings migration

None. The two new fields use `#[serde(default = ...)]` so old
`settings.json` files load with the defaults automatically. This is
the same pattern as every other settings addition in the codebase
(see `default_cmd`, `default_notify_mode`, `default_terminal_cmd`,
etc.).

---

## 13. Open questions / follow-ups

- **Canonical session-state list duplication.** `SAFE_TO_UPDATE_STATES`
  (Rust) and `USER_TURN_STATES` (TS) are duplicated. Today both are
  small constants in idiomatic locations; they will drift. Follow-up
  (NOT in this plan): hoist the canonical list into Rust and expose it
  via a Tauri command so the frontend imports rather than re-declares.

- **Markdown renderer for "What's new".** If the frontend already has a
  renderer (for hover tooltips / repo READMEs?), reuse it; otherwise
  render plain text and add a markdown renderer in a follow-up.

- **Background download.** Out of scope for v1, but worth flagging:
  with explicit click-to-update, users on slow links wait visibly. If
  download UX becomes a complaint, kick off the download speculatively
  on banner appearance, gated by a setting.

- **Code-signing the .exe.** Out of scope but will eventually
  supersede the SHA-256 verification.

---

## 15. Release pipeline changes

The client-side updater hits the GitLab Releases API; therefore each
shipped version must exist as a GitLab Release object (currently
releases are just zips in `dist-release/` on `main` with no Release
object cut). We add ONE new script and leave the existing
`build-release.ps1` untouched.

### Per-release workflow (after this plan lands)

1. Run `claude-multiplex/scripts/build-release.ps1` — produces
   `dist-release/claude-multiplex-v<ver>-windows-x64.zip` (unchanged).
2. Commit + push the zip + any version bump in `tauri.conf.json`.
3. Run `claude-multiplex/scripts/publish-release.ps1` (NEW). This
   script:
   - Reads version from `src-tauri/tauri.conf.json`.
   - Computes SHA-256 of the zip in `dist-release/`.
   - Verifies the commit is pushed (`git rev-parse HEAD` matches
     `git rev-parse origin/main`) — refuses to publish a release for
     an unpushed commit.
   - Creates the git tag `v<ver>` via the GitLab API
     (`POST /projects/:id/repository/tags`).
   - Creates the GitLab Release
     (`POST /projects/:id/releases`) with:
     - `tag_name = "v<ver>"`
     - `name = "v<ver>"`
     - `description` containing `sha256: <hex>` on its own line,
       plus any human-readable notes from the operator (passed via
       `-Notes` arg or read from `dist-release/notes-v<ver>.md`
       if present).
     - asset link pointing at the zip's raw URL in the repo
       (`https://gitlab.com/.../-/raw/main/dist-release/<zipname>`).
   - The script does NOT build binaries; that's `build-release.ps1`'s
     job.
4. Done — within ~5 s of the next user launching the app, the banner
   appears.

### Auth for `publish-release.ps1`

Reads an env var `GITLAB_RELEASE_TOKEN` (separate from the client
read tokens). The token needs `api` scope (write to releases).
Maintainers set this once; users never see it.

### Script self-checks

Before any API call, the script verifies:

- Zip exists at the expected path.
- Tag `v<ver>` does not already exist (idempotency: refuse rather
  than overwrite, force user to bump version).
- `GITLAB_RELEASE_TOKEN` is set; otherwise prints the env-var name
  and exits 1.

---

## 14. Out-of-scope reminders

- No silent / auto-applied updates.
- No multi-channel (stable vs. beta).
- No rollback UI ("downgrade to v0.1.0"). The `.old.<tag>` file is left
  on disk for one launch as a recovery aid for interrupted swaps, but
  it's not exposed to the user.
- No telemetry; no "phone home" beyond the GitLab API call the user
  authenticated.
