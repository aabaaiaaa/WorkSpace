# Plan 10 — Repo Panel Polish + Hidden-Sessions Persistence + Notifications + Test API + Architectural Debt

**Date:** 2026-05-07
**Status:** Spec, awaiting plan
**Author:** jeastaugh (with claude)

## Goal

An omnibus plan covering five themes the user wants in a single ship:

1. **Repo panel polish.** Search/filter, "Open in File Explorer" affordance, re-evaluate `kind` on every render, sub-folder click-time exists validation, one-pass `\\?\`-prefix migration on load.
2. **Hidden-sessions persistence.** Sessions hidden via the Plan 8 `−` button stay hidden across app restart.
3. **Notifications subsystem.** OS attention-toast + Windows tray icon with attention-count badge.
4. **Test-API namespace.** A `window.__cmxTest` surface that lets e2e specs trigger panel refreshes without `browser.refresh()` (and the about:blank cold-start path).
5. **Architectural debt.** Invert the `sessions.ts` ↔ `layout.ts` dependency direction so layout subscribes to session events rather than being called by `addSession`. Remove the unused `jumpToPage` helper.

## Out of scope (deferred to Plan 11+)

- A real fix for the WebView2 about:blank cold-start flake.
- Tray menu, tray-icon click-through to the originating attention session, macOS/Linux tray-icon variants.
- FsWatcher-driven auto-refresh of the repo panel.
- Drag-and-drop reordering of repo entries.
- Renaming entries.
- `.gitignore`-aware traversal.
- Multi-select in the repo tree.
- Keyboard shortcuts for page nav (since `jumpToPage` is being removed).
- Sort modes for the repo tree.
- Per-session "mute notifications" toggle.

---

## 1. Repo panel polish

### 1.1 Search / filter

- Add a `<input type="search">` in the Repo panel header, between the title row and the `Scan / Add` row.
- Filter is case-insensitive substring match against:
  - `entry.name` and `entry.path` (top-level repos)
  - immediate sub-folder name and path (one level deep) where children have been pre-loaded.
- Empty input → tree shows everything in its prior expansion state.
- During filter:
  - Repos that don't match (and have no matching pre-loaded children) are hidden entirely.
  - Repos with matching pre-loaded children auto-expand.
  - Pre-filter expansion state is captured and restored when the filter is cleared.

#### Pre-load strategy

- A new module-private `subdirCache: Map<repoPath, DirEntryView[]>` (extends the existing one used for tree expansion).
- Pre-load runs:
  - Once at app boot, immediately after `hydrateReposPanel`.
  - After every successful `scan_for_repos` and `add_folder`.
  - When the search input receives focus.
  - On every `panel.refresh()` call.
- Each run does one `list_subdirs(entry.path)` per repo. Cost: N repos × one IPC. For typical N ≤ 50 that's negligible.

### 1.2 Open in File Explorer

- New hover-only button on each repo row, immediately to the LEFT of the existing `−` remove button. Icon: `↗` (or `📁`).
- Click handler:
  1. Run `path_exists(entry.path)` (the same IPC § 1.4 introduces). One source of truth across both validators.
  2. If false: call `notifyMissingPath(entry.path)` (toast + `panel.refresh()`); abort.
  3. Otherwise: invoke a new Tauri command `open_in_file_explorer(path)`.
- New Tauri command (in `repos.rs`): `pub fn open_in_file_explorer(path: String) -> Result<(), String>`. Validates path exists; calls `std::process::Command::new("explorer.exe").arg(&path).spawn()` on Windows; returns `Err` if path missing.

### 1.3 Re-evaluate `kind` on every `list_repos`

- `to_view(entry)` already runs `Path::exists`. Extend it: also run `Path::join(".git").exists()` and override `view.kind` based on the live result. Persisted `kind` becomes a hint, not authoritative.
- The persisted entry on disk isn't rewritten — it's small enough not to matter.
- A folder you `git init` later flips to `git` automatically on next panel render.

### 1.4 Sub-folder click-time validation

- Wrap the existing panel `+ New Session` click handler:
  1. Read `selectedFolder().path`.
  2. Run `Path::exists` via a new Tauri command `path_exists(path: String) -> bool` (cheap; could also use `list_subdirs` of the parent and check, but the dedicated command is clearer).
  3. If missing: `notifyMissingPath(path)` + `panel.refresh()`. Abort.
  4. Otherwise: proceed with `spawn_pty` as today.
- Same wrapping applies to the Open-in-Explorer click handler (per 1.2).

### 1.5 `\\?\`-prefix migration on load

- `repos_state::load()` and `scan_roots_state::load()`: after deserialize, iterate entries; for any `path` that starts with `\\?\` and does NOT start with `\\?\UNC\`, strip the four-character prefix.
- Track `dirty: bool` across the iteration. If `dirty`, call `save(&state)` (atomic-rename) before returning.
- Idempotent: subsequent loads see no `\\?\` paths and skip the rewrite.
- Preserves all other fields (`id`, `name`, `kind`, `source`, etc.).
- Defensive: the `strip_extended_prefix` helper from Plan 9's smoke fix is reused.

### 1.6 Toast helper

- New helper in `panels/repos.ts`: `notifyMissingPath(path: string): void`.
- Renders a transient toast in the bottom-right of `#panes-wrap` (similar to Plan 8's `flashPageIndicator`), with the message `Folder no longer exists — refreshing` and the path. Auto-dismisses after 2 s.
- Calls `panel.refresh()` after firing.

---

## 2. Hidden-sessions persistence

### 2.1 Storage

- Extend `LayoutState` (Rust):
  ```rust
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
- Pre-Plan-10 `layout.json` files don't have the field → serde default → empty `Vec`. Backwards-compat handled.

### 2.2 Lifecycle

- `removeSessionFromGrid(sessionId)`: existing flow + add `sessionId` to `state.hidden_sessions` (de-duplicated). `persistLayout()` (debounced 250 ms) writes it.
- `showSessionInGrid(sessionId)`: existing flow + remove `sessionId` from `state.hidden_sessions` if present. Persist.
- `onSessionRemoved(sessionId)` (the existing close-fully handler): remove `sessionId` from `state.hidden_sessions` if present. Prevents orphan IDs.

### 2.3 Hydrate

- In `hydrateLayoutState`'s "merge known-but-missing sessions into assignments" block (the Plan 8 fix), skip any session whose ID is in `hidden_sessions`. They appear in the sidebar as dimmed rows; their pane never enters the grid.
- After loading, validate `hidden_sessions` against the live sessions map: drop any IDs that aren't present (e.g., the user closed it externally between runs).

---

## 3. Notifications subsystem

### 3.1 Plugins

- `Cargo.toml`: add `tauri-plugin-notification = "2"`.
- `package.json`: add `@tauri-apps/plugin-notification`.
- System tray uses Tauri 2's built-in `tauri::tray::TrayIcon`.

### 3.2 Settings

- Add `notify_mode: String` to the `Settings` struct (default `"unfocused"`).
- Allowed values: `"always"` | `"unfocused"`.
- `#[serde(rename = "notifyMode", default = "default_notify_mode")]`.
- New section "Notifications" in the Settings modal (after Hooks, before Scan roots). One field: a `<select class="select">` matching the existing Auto-grid styling.
  - Options:
    - `Only when app is unfocused` (`unfocused`, default)
    - `Always` (`always`)

### 3.3 New module: `src/notifications.ts`

```ts
export async function hydrateNotifications(): Promise<void>
function onSessionStateChanged(detail: SessionStateTransition): void
function fireAttentionToast(session: SessionEntry): void
function refreshTrayBadge(): void
```

`hydrateNotifications`:
- Calls `requestPermission()` from `@tauri-apps/plugin-notification`.
- Subscribes to the new `cmx:session-state-transition` window event (which `sessions.ts` will fire).
- Initial tray badge update.

`onSessionStateChanged`:
- If `newState === "attention"` AND `prevState !== "attention"`:
  - Read latest settings via `invoke("get_settings")`.
  - If `notify_mode === "always"` OR (`notify_mode === "unfocused"` AND `!document.hasFocus()`) → `fireAttentionToast(session)`.
  - Unknown mode values fall back to `unfocused` (defensive).
- Always re-compute tray badge: count sessions with `lastState === "attention"` and call `invoke("set_attention_count", { count })`.

`fireAttentionToast`:
- Title: `Claude needs your input`.
- Body: session `name` (cwd basename, same as sidebar shows).
- No throttle — every transition fires.

### 3.4 Tray icon

- Always present (per Q9a-C). Closing X still quits the app — tray is purely a notification surface.
- 11 pre-baked PNG variants packed into `tauri.conf.json` resources:
  - `tray-empty.png`, `tray-1.png` ... `tray-9.png`, `tray-9plus.png`.
  - 16×16 + 32×32 retina pairs. Hand-made pixel art committed to `claude-multiplex/icons/tray/`.
- New Rust function `update_tray_icon(count: u32)` (in a new `src-tauri/src/tray.rs`):
  - Picks the right PNG based on count.
  - Calls `tray.set_icon(Some(image))`.
  - Updates tooltip: `"N session(s) need attention"` (or `"No sessions need attention"` when count = 0).
- New Tauri command `set_attention_count(count: u32)` exposes this to the frontend.
- Tray click handler: `set_show_menu_on_left_click(false)` + a click handler that calls `app.get_webview_window("main").set_focus()`. No menu in v1.
- Tray init in `lib.rs::run()` setup hook, after the existing `hook_server` spawn.

### 3.5 Sessions module changes

- `sessions.ts` already receives `session:state` events from the backend. The existing handler (in `mountLiveSession`) updates `entry.lastState` and calls `updateSessionRow` + `layout.onSessionStateChanged`.
- Add: dispatch `cmx:session-state-transition` with `{ sessionId, prevState, newState }` BEFORE updating `entry.lastState`. Notifications.ts listens.

### 3.6 Settings update event

- Settings modal already dispatches `cmx:settings-changed` on save (added in Plan 8). `notifications.ts` listens to this and re-reads `notify_mode` so the new setting takes effect immediately.

---

## 4. Test-API namespace

### 4.1 Surface

- New module: `src/test_api.ts`. Module-private export shape:
  ```ts
  export interface CmxTest {
    refreshRepos: () => Promise<void>;
    refreshSessions: () => Promise<void>;
    refreshLayout: () => Promise<void>;
    getSettings: () => Promise<Settings>;
  }
  export async function installTestApi(): Promise<void>;
  ```
- `installTestApi()` populates `window.__cmxTest` with the four methods.

### 4.2 Build-time gating

- The test API ships only in test builds, not production.
- Vite environment variable `VITE_CMX_TEST_API` ("1" → ship; absent / any other value → don't).
- `main.ts` does:
  ```ts
  if (import.meta.env.VITE_CMX_TEST_API === "1") {
    const { installTestApi } = await import("./test_api");
    await installTestApi();
  }
  ```
- The dynamic import means production bundles tree-shake `test_api.ts` away entirely.

### 4.3 E2E launcher

- `e2e/wdio.conf.ts`'s `onPrepare` hook (which runs `tauri build --debug --no-bundle --features test-utils`) is updated to also pass `VITE_CMX_TEST_API=1` to the build env.
- The Tauri `--features test-utils` flag stays unchanged (it gates Rust-side test commands like `reset_session_state_for_test`).

### 4.4 E2E migration

- Five Plan 9 specs use `browser.refresh() + waitForAppReady() + wait(500)` after a Tauri-bridge invoke:
  - `repos-add-folder.e2e.ts`
  - `repos-scan-discovers-repos.e2e.ts`
  - `repos-tree-expand.e2e.ts`
  - `repos-spawn-from-selection.e2e.ts`
  - `panel-button-disabled-without-selection.e2e.ts`
- Each migrates to `await refreshReposPanel()` (a new helper in `e2e/helpers/spawn.ts` that calls `browser.execute(() => window.__cmxTest.refreshRepos())`).
- Removes ~3 s per spec and avoids exercising the about:blank cold-start path.

---

## 5. Architectural debt

### 5.1 Invert `sessions.ts` ↔ `layout.ts` dependency

#### Today

- `sessions.ts::addSession()` calls `layout.onSessionAdded(id)` directly.
- `layout.ts::hydrateLayoutState()` reads `getAllSessions()` from `sessions.ts`.
- `layout.ts` also imports `findSession`, `setActiveSession`, `mountAndResumeSession` from `sessions.ts`.
- `sidebar.ts` bridges the two via `cmx:resume-row-clicked`.

#### After

- `sessions.ts` is the source of truth and the publisher. It dispatches:
  - `cmx:session-added` (detail: `{ sessionId, payload }`)
  - `cmx:session-removed` (detail: `{ sessionId }`)
  - `cmx:session-state-transition` (detail: `{ sessionId, prevState, newState }`) — also feeds notifications.ts
- `layout.ts` is a subscriber. It registers listeners for these three events inside `hydrateLayoutState` (after `panesContainer` is set).
- `addSession` no longer calls `layout.onSessionAdded`. The dispatched event handles it.
- `layout.ts` retains read-only imports: `findSession` and `getAllSessions` (for the hydrate-time merge).
- The Plan 9 `if (!panesContainer) return;` early-return in `onSessionAdded` is gone — instead, the listener is only registered AFTER `panesContainer` is set, so pre-hydrate session adds are caught by the merge step at the end of `hydrateLayoutState`.

#### Step-by-step in the plan

1. Add the three event dispatches to `sessions.ts` (without removing the direct `layout.onSessionAdded` calls).
2. Add the three listeners to `layout.ts::hydrateLayoutState`.
3. Verify suite passes (events fire AND direct calls happen — duplicate work but no behavior change).
4. Remove the direct calls from `sessions.ts`.
5. Remove the early-return guard from `onSessionAdded`.
6. Verify suite again.

This staged rollout lets us catch listener-misregistration bugs without breaking everything in one step.

### 5.2 Remove `jumpToPage`

- Drop the function and the `void jumpToPage` suppression from `layout.ts`.
- No call sites exist to update.

---

## 6. File structure

### Rust — new

- `src-tauri/src/tray.rs` — tray icon module (icon-by-count + tooltip + click handler).

### Rust — modified

- `src-tauri/src/repos.rs` — `to_view` re-evaluates `kind`; new commands `open_in_file_explorer`, `path_exists`, `set_attention_count`.
- `src-tauri/src/repos_state.rs` — `load()` strips `\\?\` and writes back if dirty.
- `src-tauri/src/scan_roots_state.rs` — same migration.
- `src-tauri/src/layout_state.rs` — add `hidden_sessions`.
- `src-tauri/src/settings.rs` — add `notify_mode`.
- `src-tauri/src/lib.rs` — register tray-init in setup; register new commands.
- `src-tauri/Cargo.toml` — add `tauri-plugin-notification`.

### TypeScript — new

- `src/notifications.ts` — attention-toast + tray badge orchestration.
- `src/test_api.ts` — `__cmxTest` namespace (build-gated).

### TypeScript — modified

- `src/main.ts` — wire `hydrateNotifications`, conditional `installTestApi`.
- `src/panels/repos.ts` — search input + filter logic, pre-load on focus/refresh, click-time exists validation, Open-in-Explorer button + handler, `notifyMissingPath` helper.
- `src/sessions.ts` — dispatch `cmx:session-added` / `cmx:session-removed` / `cmx:session-state-transition`; remove direct `layout.onSessionAdded` calls.
- `src/layout.ts` — subscribe to the three events; hydrate-time merge respects `hidden_sessions`; `removeSessionFromGrid` / `showSessionInGrid` mutate `hidden_sessions`; remove `jumpToPage`.
- `src/sidebar.ts` — no logic change; the existing event-bridge for resume already fits the new pattern.
- `src/modals/settings.ts` — Notifications section.
- `src/styles.css` and `src/modals/modals.css` — search-input styling, Open-in-Explorer button styling, Notifications section styling, toast styling.
- `index.html` — add the `<input type="search">` in the Repo panel header.

### Resources — new

- `claude-multiplex/icons/tray/tray-empty.png`, `tray-1.png` ... `tray-9.png`, `tray-9plus.png` — 16×16 + 32×32 retina pairs.

### E2E — new specs

- `repos-search-filter.e2e.ts`
- `repos-search-finds-subfolder.e2e.ts`
- `repos-open-in-explorer.e2e.ts`
- `repos-kind-reevaluated.e2e.ts`
- `repos-subfolder-spawn-validates.e2e.ts`
- `repos-prefix-migration.e2e.ts`
- `hidden-sessions-persist.e2e.ts`
- `notifications-fires-on-attention-when-unfocused.e2e.ts`
- `notifications-respects-mode-setting.e2e.ts`
- `tray-badge-updates-on-attention.e2e.ts`
- `test-api-refresh-repos.e2e.ts`

### E2E — modified

- `e2e/helpers/spawn.ts` — add `refreshReposPanel()` helper.
- The five Plan 9 specs migrate to the helper (see § 4.4).
- `e2e/wdio.conf.ts` — pass `VITE_CMX_TEST_API=1` to the build.

---

## 7. Testing strategy

### Rust unit tests
- `\\?\` migration on load: write a `repos.json` with prefixed paths, call `load`, assert paths stripped AND file rewritten on disk. Same for `scan_roots.json`.
- `to_view` returns live `kind`: write entry with `kind: Folder`, create a `.git` child after save, call `list_repos`, assert `view.kind == Git`.
- `open_in_file_explorer` returns `Err` on missing path.
- `path_exists` happy path + missing path.

### Rust integration tests
- `set_attention_count` updates the tray icon and tooltip (via test-utils mock — pre-bake a `Tray` test double that records calls).

### E2E specs
Listed in § 6 — eleven new specs covering each new behavior. Each is a single-`it` isolated file.

### Migration / regression coverage
- The five existing Plan 9 specs that migrate to `__cmxTest.refreshRepos()` continue to assert the same DOM state — they're a regression check for both the test API AND the underlying behavior.

### Notification testing approach
- We can't assert that a Windows toast actually appeared in CI. Instead:
  - Mock `@tauri-apps/plugin-notification`'s `sendNotification` at the JS layer via the test API: `window.__cmxTest.lastNotification` records the most recent attempted notification.
  - E2E specs assert against `lastNotification` rather than the OS.
  - Tray badge: assert the JS-side `set_attention_count` invocation count matches expectations (the actual tray-icon swap is best-effort verified manually).

---

## 8. Risks and unknowns

- **Tray-icon variant assets.** Hand-making 22 PNGs (11 sizes × 2 dpi) is mildly tedious. If we can't get clean pixel art, fall back to a single tray icon + tooltip-only count.
- **Notification permission on Windows.** Some Windows configs (esp. enterprise) block toast notifications. The plugin's `requestPermission()` will return denied, and `fireAttentionToast` becomes a no-op silently. Acceptable — sidebar dot still pulses.
- **Dependency-inversion refactor (§ 5.1).** Touches the most-tested code path. Staged rollout in steps 1-6 mitigates, but the about:blank flake in the e2e suite makes some failure cases ambiguous. Plan task ordering puts this last.
- **Settings change → notification mode.** The settings modal saves and dispatches `cmx:settings-changed`. We rely on that already firing for the Auto-grid setting; for `notify_mode` we just add another listener. No new infrastructure.
- **Pre-load shallow children at boot for many repos.** For users with 100+ scanned repos, this adds 100+ `list_subdirs` IPCs on boot. Each is fast (~ms), but in aggregate could noticeably delay panel hydration. v1 ships sequential; if profiling shows an issue, a future plan can parallelize via `Promise.all`.

---

## 9. Acceptance

This plan is shippable when:

1. All rust tests pass (cargo test --workspace).
2. tsc clean (src + e2e).
3. tauri build with `--features test-utils` clean.
4. Full e2e suite — at least the 5/8 Plan 9 first-attempt rate is preserved (acknowledging the about:blank flake).
5. All 11 new e2e specs pass in isolation.
6. Manual smoke walk per a checklist in the eventual spike-results doc.
