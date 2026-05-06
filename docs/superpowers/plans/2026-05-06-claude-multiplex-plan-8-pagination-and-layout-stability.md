# Claude Multiplex Plan 8 — Pagination + Layout Stability + Remove-from-Grid Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add pagination to the layout grid, stabilize pane positions on activity, and let users remove a session from the grid without closing it.

**Architecture:** `state.assignments` becomes a flat array indexed by global slot (Auto = dense, Fixed = sparse). Page = `floor(slotIdx / slotsPerPage)`. Pages auto-grow / auto-collapse. Auto mode's per-page cap comes from a new `settings.default_auto_grid` field (default 3×3). Hover-only `−` button on each pane removes the session from the grid (still alive, sidebar dimmed). Page chevrons in left/right gutter, with a brief overlay indicator on every page change.

**Tech Stack:** Rust (workspace already has anyhow, serde, tracing, tempfile; no new deps), TypeScript with xterm.js, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-05-06-claude-multiplex-plan-8-pagination-and-layout-stability.md`

---

## Task 1: Feature branch

**Files:** none (git only)

- [ ] **Step 1: Create feature branch**

```bash
git -C C:/Users/jeastaugh/source/repos/Experiments/WorkSpace checkout -b feat/plan-8-pagination master
```

- [ ] **Step 2: Verify clean state**

```bash
cd claude-multiplex && export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false && cargo check --workspace && npx tsc --noEmit
```

Expected: clean.

---

## Task 2: Settings — `default_auto_grid` field

**Files:**
- Modify: `claude-multiplex/src-tauri/src/settings.rs`
- Modify: `claude-multiplex/src-tauri/tests/settings_pipeline.rs`

- [ ] **Step 1: Extend settings.rs Settings struct**

Edit `claude-multiplex/src-tauri/src/settings.rs`. Find the `Settings` struct and add the new field:

```rust
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct Settings {
    #[serde(default = "default_cmd_value")]
    pub default_cmd: String,
    #[serde(default)]
    pub default_model: String,
    #[serde(default)]
    pub default_args: Vec<String>,
    #[serde(default)]
    pub default_cwd: Option<String>,
    #[serde(default = "default_auto_grid_value")]
    pub default_auto_grid: String,
}

fn default_cmd_value() -> String { "claude".to_string() }
fn default_auto_grid_value() -> String { "3x3".to_string() }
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
        }
    }
}
```

- [ ] **Step 2: Add a unit test for the new default**

In the same file's `#[cfg(test)] mod tests` block, find `default_when_missing` and replace with:

```rust
    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert_eq!(s, Settings::default());
            assert_eq!(s.default_cmd, "claude");
            assert_eq!(s.default_auto_grid, "3x3");
        });
    }
```

Update `save_then_load_round_trips` to include the new field:

```rust
    #[test]
    fn save_then_load_round_trips() {
        with_tmp_local_appdata(|| {
            let s = Settings {
                default_cmd: "cmd.exe".to_string(),
                default_model: "opus".to_string(),
                default_args: vec!["--no-color".to_string()],
                default_cwd: Some("C:\\test".to_string()),
                default_auto_grid: "2x2".to_string(),
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }
```

- [ ] **Step 3: Update integration test settings_pipeline.rs**

Edit `claude-multiplex/src-tauri/tests/settings_pipeline.rs`. Find `round_trip_preserves_all_fields` and update:

```rust
#[test]
fn round_trip_preserves_all_fields() {
    with_tmp_local_appdata(|| {
        let s = Settings {
            default_cmd: "fake-claude.exe".to_string(),
            default_model: "sonnet".to_string(),
            default_args: vec!["--verbose".to_string(), "--no-color".to_string()],
            default_cwd: Some("C:\\Users\\test\\repos".to_string()),
            default_auto_grid: "2x2".to_string(),
        };
        settings::save(&s).expect("save");
        let loaded = settings::load().expect("load");
        assert_eq!(loaded, s);
    });
}
```

Also update `missing_default_cmd_falls_back_to_claude` to assert the new default:

```rust
#[test]
fn missing_default_cmd_falls_back_to_claude() {
    with_tmp_local_appdata(|| {
        let dir = std::env::var("LOCALAPPDATA").unwrap();
        let path = std::path::PathBuf::from(dir).join("ClaudeMultiplex").join("settings.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"default_model": "opus"}"#).unwrap();

        let loaded = settings::load().expect("load");
        assert_eq!(loaded.default_cmd, "claude");
        assert_eq!(loaded.default_model, "opus");
        assert_eq!(loaded.default_args, Vec::<String>::new());
        assert_eq!(loaded.default_cwd, None);
        assert_eq!(loaded.default_auto_grid, "3x3");
    });
}
```

- [ ] **Step 4: cargo test**

Run: `cd claude-multiplex && cargo test --workspace 2>&1 | grep "test result"`

Expected: all tests pass (no fewer, no failures).

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/settings.rs claude-multiplex/src-tauri/tests/settings_pipeline.rs
git commit -m "feat(plan-8): add Settings.default_auto_grid (default 3x3)"
```

---

## Task 3: LayoutState — `current_page` field

**Files:**
- Modify: `claude-multiplex/src-tauri/src/layout_state.rs`
- Modify: `claude-multiplex/src-tauri/tests/layout_pipeline.rs`

- [ ] **Step 1: Extend LayoutState struct**

Edit `claude-multiplex/src-tauri/src/layout_state.rs`. Update the `LayoutState` struct:

```rust
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct LayoutState {
    pub mode: LayoutMode,
    #[serde(default)]
    pub assignments: Vec<Option<String>>,
    #[serde(default)]
    pub current_page: u32,
}

impl Default for LayoutState {
    fn default() -> Self {
        Self { mode: LayoutMode::Auto, assignments: Vec::new(), current_page: 0 }
    }
}
```

- [ ] **Step 2: Update unit tests**

In the same file's `#[cfg(test)] mod tests` block, update tests:

```rust
    #[test]
    fn default_when_missing() {
        with_tmp_local_appdata(|| {
            let s = load().expect("load");
            assert_eq!(s.mode, LayoutMode::Auto);
            assert!(s.assignments.is_empty());
            assert_eq!(s.current_page, 0);
        });
    }

    #[test]
    fn save_then_load_round_trips_fixed_with_assignments() {
        with_tmp_local_appdata(|| {
            let s = LayoutState {
                mode: LayoutMode::Fixed2x2,
                assignments: vec![
                    Some("session-a".to_string()),
                    None,
                    Some("session-c".to_string()),
                    None,
                ],
                current_page: 2,
            };
            save(&s).expect("save");
            let loaded = load().expect("load");
            assert_eq!(loaded, s);
        });
    }
```

- [ ] **Step 3: Update integration test layout_pipeline.rs**

Edit `claude-multiplex/src-tauri/tests/layout_pipeline.rs`. Update `fixed_with_assignments_round_trips`:

```rust
#[test]
fn fixed_with_assignments_round_trips() {
    with_tmp_local_appdata(|| {
        let s = LayoutState {
            mode: LayoutMode::Fixed2x2,
            assignments: vec![
                Some("session-a".to_string()),
                Some("session-b".to_string()),
                None,
                Some("session-d".to_string()),
            ],
            current_page: 1,
        };
        layout_state::save(&s).expect("save");
        let loaded = layout_state::load().expect("load");
        assert_eq!(loaded, s);
    });
}
```

- [ ] **Step 4: cargo test**

Run: `cd claude-multiplex && cargo test --workspace 2>&1 | grep "test result\|FAILED"`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/layout_state.rs claude-multiplex/src-tauri/tests/layout_pipeline.rs
git commit -m "feat(plan-8): add LayoutState.current_page (default 0)"
```

---

## Task 4: Settings modal — Default Auto grid dropdown

**Files:**
- Modify: `claude-multiplex/src/modals/settings.ts`

- [ ] **Step 1: Extend the Settings interface in settings.ts**

Edit `claude-multiplex/src/modals/settings.ts`. Find the `Settings` interface and add the new field:

```ts
interface Settings {
  default_cmd: string;
  default_model: string;
  default_args: string[];
  default_cwd: string | null;
  default_auto_grid: string;
}
```

- [ ] **Step 2: Update the get_settings fallback default**

In `openSettingsModal`, find the catch block:

```ts
  } catch (e) {
    console.warn("get_settings failed:", e);
    settings = { default_cmd: "claude", default_model: "", default_args: [], default_cwd: null };
  }
```

Replace with:

```ts
  } catch (e) {
    console.warn("get_settings failed:", e);
    settings = { default_cmd: "claude", default_model: "", default_args: [], default_cwd: null, default_auto_grid: "3x3" };
  }
```

- [ ] **Step 3: Add the Default Auto grid field to buildModal HTML**

In `buildModal`, find the `Default working directory` field block:

```ts
    <div class="field">
      <label>Default working directory</label>
      <div class="field-row">
        <input type="text" data-field="cwd" value="${escapeHtml(settings.default_cwd ?? "")}" />
        <button class="browse">Browse…</button>
      </div>
      <div class="helper">Pre-fills the New Session modal's cwd field.</div>
    </div>
```

Insert a new field after it (before `<div class="section-divider">`):

```ts
    <div class="field">
      <label>Default Auto grid (max per page)</label>
      <select data-field="auto-grid" class="select">
        <option value="1x2"${settings.default_auto_grid === "1x2" ? " selected" : ""}>1×2 (2 panes/page)</option>
        <option value="2x2"${settings.default_auto_grid === "2x2" ? " selected" : ""}>2×2 (4 panes/page)</option>
        <option value="3x3"${settings.default_auto_grid === "3x3" ? " selected" : ""}>3×3 (9 panes/page)</option>
      </select>
      <div class="helper">Auto mode caps each page at this size; further sessions paginate.</div>
    </div>
```

- [ ] **Step 4: Read auto-grid in the Save handler**

In `openSettingsModal`'s `saveBtn.addEventListener("click", ...)`, find the `updated` Settings construction:

```ts
      const updated: Settings = {
        default_cmd: cmdInput.value.trim() || "claude",
        default_model: modelInput.value.trim(),
        default_args: parseWhitespaceArgs(argsInput.value),
        default_cwd: cwdInput.value.trim() || null,
      };
```

Replace with:

```ts
      const autoGridSelect = modal.querySelector("[data-field='auto-grid']") as HTMLSelectElement;
      const updated: Settings = {
        default_cmd: cmdInput.value.trim() || "claude",
        default_model: modelInput.value.trim(),
        default_args: parseWhitespaceArgs(argsInput.value),
        default_cwd: cwdInput.value.trim() || null,
        default_auto_grid: autoGridSelect.value || "3x3",
      };
```

- [ ] **Step 5: Dispatch event after save**

In the same Save handler, after `await invoke("save_settings", { settings: updated });` and before `close();`, add:

```ts
      window.dispatchEvent(new CustomEvent("cmx:settings-changed"));
```

The full success path should look like:

```ts
      try {
        await invoke("save_settings", { settings: updated });
        window.dispatchEvent(new CustomEvent("cmx:settings-changed"));
        close();
      } catch (e) {
        console.warn("save_settings failed:", e);
        errorEl.textContent = `Save failed: ${e}`;
      }
```

- [ ] **Step 6: Add CSS for `select.select`**

Edit `claude-multiplex/src/modals/modals.css`. Append (or merge into the existing `.modal input[type="text"]` block style):

```css
.modal select.select {
  background: #1a1a1a;
  color: #d4d4d4;
  border: 1px solid #444;
  border-radius: 3px;
  padding: 5px 8px;
  font-size: 12px;
  font-family: system-ui, sans-serif;
}
.modal select.select:focus {
  outline: none;
  border-color: #5fa;
}
```

- [ ] **Step 7: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 8: Commit**

```bash
git add claude-multiplex/src/modals/settings.ts claude-multiplex/src/modals/modals.css
git commit -m "feat(plan-8): Settings modal — Default Auto grid dropdown + cmx:settings-changed event"
```

---

## Task 5: index.html — `#panes-wrap` wrapper + page chevron + indicator CSS

**Files:**
- Modify: `claude-multiplex/index.html`
- Modify: `claude-multiplex/src/styles.css`

- [ ] **Step 1: Wrap #panes in #panes-wrap in index.html**

Edit `claude-multiplex/index.html`. Find the existing `<div id="panes"></div>` element. Replace with:

```html
        <div id="panes-wrap">
          <button class="page-chevron prev hidden" type="button" tabindex="-1">‹</button>
          <div id="panes"></div>
          <button class="page-chevron next hidden" type="button" tabindex="-1">›</button>
        </div>
```

(`tabindex="-1"` keeps the chevrons out of tab order so they don't steal keyboard focus from xterm. They're still mouse-clickable.)

- [ ] **Step 2: Add styles for #panes-wrap, chevrons, indicator, hidden row dim, remove btn**

Edit `claude-multiplex/src/styles.css`. Append:

```css
/* Plan 8: panes wrapper holds the grid + page nav chevrons */
#panes-wrap {
  position: relative;
  display: flex;
  align-items: stretch;
  width: 100%;
  height: 100%;
  flex: 1 1 auto;
  min-height: 0;
}
#panes-wrap #panes {
  flex: 1 1 auto;
  min-width: 0;
}

/* Page chevrons */
.page-chevron {
  flex: 0 0 auto;
  width: 28px;
  background: #1a1a1a;
  border: none;
  border-right: 1px solid #2a2a2a;
  color: #aaa;
  font-size: 24px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: system-ui, sans-serif;
  user-select: none;
  padding: 0;
}
.page-chevron.next {
  border-right: none;
  border-left: 1px solid #2a2a2a;
}
.page-chevron:hover { color: #fff; background: #2a2a2a; }
.page-chevron.disabled { color: #444; cursor: default; }
.page-chevron.disabled:hover { color: #444; background: #1a1a1a; }
.page-chevron.hidden { display: none; }

/* Page indicator overlay (large flash on page change) */
.page-indicator {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  font-size: 96px;
  font-weight: 700;
  color: rgba(255, 255, 255, 0.92);
  text-shadow: 0 4px 24px rgba(0, 0, 0, 0.85);
  pointer-events: none;
  z-index: 1000;
  font-family: system-ui, sans-serif;
  letter-spacing: 0.05em;
  user-select: none;
  animation: cmx-page-indicator-fade 1.2s ease-out forwards;
}
@keyframes cmx-page-indicator-fade {
  0%   { opacity: 0; transform: translate(-50%, -50%) scale(1.1); }
  15%  { opacity: 1; transform: translate(-50%, -50%) scale(1); }
  60%  { opacity: 1; }
  100% { opacity: 0; }
}

/* Sidebar dim for sessions not in the grid */
.session-row.hidden-from-grid { opacity: 0.5; }
.session-row.hidden-from-grid:hover { opacity: 0.85; }

/* Hover-only "remove from grid" button on each pane */
.pane .remove-btn {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 18px;
  height: 18px;
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid #555;
  border-radius: 3px;
  color: #aaa;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: system-ui, sans-serif;
  padding: 0;
  z-index: 10;
}
.pane:hover .remove-btn { opacity: 1; }
.pane .remove-btn:hover { color: #fff; background: #444; }
```

The existing `.pane` rule already has `position: relative` (Plan 6 styles); the `.remove-btn` absolute positioning anchors to it.

- [ ] **Step 3: Verify the existing #panes rule still works**

The existing `.panes.grid-1x1`, `.panes.grid-1x2`, etc. rules in styles.css still apply because `#panes` is still the element with the `.panes` class. The wrapper just sits around it.

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/index.html claude-multiplex/src/styles.css
git commit -m "feat(plan-8): #panes-wrap + chevron/indicator/hidden-row/remove-btn CSS"
```

---

## Task 6: layout.ts — pagination state model + helpers

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

This is the foundational refactor. Subsequent tasks build on the helpers added here.

- [ ] **Step 1: Update LayoutState interface and module state**

Edit `claude-multiplex/src/layout.ts`. Find the `LayoutState` interface and update:

```ts
export interface LayoutState {
  mode: LayoutMode;
  assignments: (string | null)[];
  currentPage: number;
}

let state: LayoutState = { mode: "auto", assignments: [], currentPage: 0 };
let focusedSessionId: string | null = null;
let panesContainer: HTMLElement | null = null;
let saveTimer: number | null = null;
let hydrating = true;

// Plan 8: Auto-mode per-page cap, refreshed from settings on hydrate and on cmx:settings-changed.
let autoGridCap: number = 9;  // 3x3 default
```

- [ ] **Step 2: Add pagination helpers near the top of the file**

After the `gridClassForMode` function (around line 90 in Plan 7's layout.ts), append the following helpers:

```ts
function autoSlotsPerPageCap(): number {
  return autoGridCap;
}

function slotsPerPage(): number {
  if (state.mode === "auto") return autoSlotsPerPageCap();
  if (state.mode === "fixed_1x2") return 2;
  if (state.mode === "fixed_2x2") return 4;
  return 9; // fixed_3x3
}

function pageCount(): number {
  return Math.max(1, Math.ceil(state.assignments.length / slotsPerPage()));
}

function pageOfSlot(slotIdx: number): number {
  return Math.floor(slotIdx / slotsPerPage());
}

function slotsOnPage(page: number): (string | null)[] {
  const sp = slotsPerPage();
  const start = page * sp;
  const slice = state.assignments.slice(start, start + sp);
  // Pad to slotsPerPage with nulls so reconcileSlots in Fixed mode renders empty slots.
  while (slice.length < sp) slice.push(null);
  return slice;
}

function parseAutoGrid(value: string): number {
  if (value === "1x2") return 2;
  if (value === "2x2") return 4;
  return 9; // "3x3" or unknown → default
}
```

- [ ] **Step 3: Refresh autoGridCap from settings during hydrate**

Update `hydrateLayoutState`:

```ts
export async function hydrateLayoutState(container: HTMLElement): Promise<void> {
  panesContainer = container;
  // Plan 8: load Auto grid cap from settings
  try {
    const settings = await invoke<{ default_auto_grid: string }>("get_settings");
    autoGridCap = parseAutoGrid(settings.default_auto_grid);
  } catch (e) {
    console.warn("get_settings (for auto grid cap) failed; using 3x3:", e);
    autoGridCap = 9;
  }
  try {
    const loaded = await invoke<LayoutState>("get_layout_state");
    state = loaded;
  } catch (e) {
    console.warn("get_layout_state failed; using default:", e);
    state = { mode: "auto", assignments: [], currentPage: 0 };
  }
  if (!isValidLayoutMode(state.mode)) {
    console.warn("layout.json mode invalid; resetting to auto:", state.mode);
    state.mode = "auto";
  }
  // Validate assignments — drop any that reference unknown sessions.
  state.assignments = state.assignments.map(id => (id && findSession(id) ? id : null));
  // Clamp currentPage to valid range.
  if (state.currentPage < 0) state.currentPage = 0;
  if (state.currentPage >= pageCount()) state.currentPage = pageCount() - 1;
  rerender();
  hydrating = false;
}
```

- [ ] **Step 4: Add a settings-changed event listener**

At the bottom of `layout.ts` (or in a sensible spot near `hydrateLayoutState`), add a setup function:

```ts
window.addEventListener("cmx:settings-changed", () => {
  invoke<{ default_auto_grid: string }>("get_settings")
    .then(s => {
      const newCap = parseAutoGrid(s.default_auto_grid);
      if (newCap !== autoGridCap) {
        autoGridCap = newCap;
        // Re-page: clamp currentPage to new pageCount.
        if (state.currentPage >= pageCount()) state.currentPage = pageCount() - 1;
        if (state.currentPage < 0) state.currentPage = 0;
        rerender();
        flashPageIndicator();
      }
    })
    .catch(e => console.warn("settings-changed handler failed:", e));
});
```

(`flashPageIndicator` is added in a later task — for now, leave it as a stub to avoid breaking tsc.)

Add a stub at the bottom of layout.ts to keep tsc happy until Task 11 implements the real one:

```ts
function flashPageIndicator(): void {
  // Implemented in Task 11
}
```

- [ ] **Step 5: Add a `currentAssignments` accessor**

Add near `currentMode`:

```ts
export function currentAssignments(): (string | null)[] {
  return state.assignments;
}
```

(Sidebar will use this to compute hidden state in Task 14.)

- [ ] **Step 6: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean. (The `setLayoutMode`/`onSessionAdded`/`onSessionRemoved` etc. still reference `state.assignments` etc.; Plan 7's logic still compiles since the LayoutState added a new optional field.)

- [ ] **Step 7: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — paging helpers + currentPage + autoGridCap from settings"
```

---

## Task 7: layout.ts — `autoGridClassForPage` with cap

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Add cap helper and per-page grid class fn**

In `claude-multiplex/src/layout.ts`, after the existing `gridClassForCount` function, append:

```ts
// Returns the largest grid class allowed by the cap.
function capToGridClass(cap: number): string {
  if (cap <= 2) return "grid-1x2";
  if (cap <= 4) return "grid-2x2";
  return "grid-3x3";
}

// Limits a "natural" grid class (from gridClassForCount) to the cap.
function capGridClass(natural: string, cap: number): string {
  const order = ["grid-1x1", "grid-1x2", "grid-2x2", "grid-3x2", "grid-3x3", "grid-4x4"];
  const naturalIdx = order.indexOf(natural);
  const capStr = capToGridClass(cap);
  const capIdx = order.indexOf(capStr);
  if (naturalIdx < 0 || capIdx < 0) return capStr;
  return naturalIdx > capIdx ? capStr : natural;
}

// Auto-mode: returns the grid class for a specific page.
// Non-last pages are full → use the cap class. Last page scales using
// gridClassForCount on the count of sessions on that page, then capped.
function autoGridClassForPage(page: number): string {
  const cap = autoSlotsPerPageCap();
  const isLast = page === pageCount() - 1;
  if (!isLast) return capToGridClass(cap);
  const sessionsHere = slotsOnPage(page).filter(s => s !== null).length;
  const natural = gridClassForCount(sessionsHere);
  return capGridClass(natural, cap);
}
```

- [ ] **Step 2: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — autoGridClassForPage with per-page cap"
```

---

## Task 8: layout.ts — paginated `renderAuto` and `renderFixed`

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Replace `renderAuto`**

Find the existing `renderAuto`:

```ts
function renderAuto(): void {
  if (!panesContainer) return;
  const visible = visibleSessionsAuto();
  panesContainer.className = `panes ${gridClassForCount(visible.length)}`;
  reconcilePanes(visible.map(s => s.sessionId));
}
```

Replace with:

```ts
function renderAuto(): void {
  if (!panesContainer) return;
  const cls = autoGridClassForPage(state.currentPage);
  panesContainer.className = `panes ${cls}`;
  // Auto mode is dense (no nulls in valid state) but slotsOnPage pads to slotsPerPage —
  // filter to non-null sessionIds only for reconcilePanes (which doesn't render empty slots in Auto).
  const ids = slotsOnPage(state.currentPage).filter((s): s is string => s !== null);
  reconcilePanes(ids);
  renderPageNav();
}
```

The old helper `visibleSessionsAuto` is now unused; delete it (find the function and remove). Same for any leftover `void mountAndResumeSession;` suppressions referenced elsewhere.

- [ ] **Step 2: Update reconcileSlots to take a slot-slice + base offset**

Find the existing `reconcileSlots`:

```ts
function reconcileSlots(): void {
  if (!panesContainer) return;
  const slotCount = slotsForMode(state.mode);
  while (state.assignments.length < slotCount) state.assignments.push(null);
  state.assignments.length = slotCount;
  panesContainer.className = `panes ${gridClassForMode(state.mode)}`;
  // ... existing per-slot loop ...
}
```

Replace with the paginated version:

```ts
function reconcileSlots(slots: (string | null)[], baseOffset: number): void {
  if (!panesContainer) return;
  panesContainer.innerHTML = "";
  slots.forEach((sessionId, localIdx) => {
    const globalIdx = baseOffset + localIdx;
    if (sessionId) {
      const entry = findSession(sessionId);
      if (!entry) {
        // Stale assignment — clear and render an empty slot.
        state.assignments[globalIdx] = null;
        panesContainer!.appendChild(buildEmptySlot(globalIdx));
        persistLayout();
        return;
      }
      let pane: HTMLDivElement | null = entry.paneEl;
      if (!pane) {
        pane = createResumablePanePlaceholder(entry);
        entry.paneEl = pane;
      }
      pane.style.display = "";
      panesContainer!.appendChild(pane);
      attachRemoveButton(pane, sessionId);
      if (entry.termHandle) attachLiveClickHandler(pane, entry.sessionId);
      if (entry.termHandle) entry.termHandle.fit.fit();
    } else {
      panesContainer!.appendChild(buildEmptySlot(globalIdx));
    }
  });
  applyFocusBorder();
}
```

Note `attachRemoveButton` is added in Task 13 — leave it as a forward reference for now and stub it at the bottom of the file:

```ts
function attachRemoveButton(_pane: HTMLElement, _sessionId: string): void {
  // Implemented in Task 13
}
```

- [ ] **Step 3: Update `renderFixed` to use the paginated `reconcileSlots`**

Find `renderFixed`:

```ts
function renderFixed(): void {
  if (!panesContainer) return;
  const slotCount = slotsForMode(state.mode);
  while (state.assignments.length < slotCount) state.assignments.push(null);
  state.assignments.length = slotCount;
  panesContainer.className = `panes ${gridClassForMode(state.mode)}`;
  reconcileSlots();
}
```

Replace with:

```ts
function renderFixed(): void {
  if (!panesContainer) return;
  panesContainer.className = `panes ${gridClassForMode(state.mode)}`;
  const slots = slotsOnPage(state.currentPage);
  const baseOffset = state.currentPage * slotsPerPage();
  reconcileSlots(slots, baseOffset);
  renderPageNav();
}
```

- [ ] **Step 4: Update `reconcilePanes` to attach remove buttons too**

Find `reconcilePanes`:

```ts
function reconcilePanes(orderedSessionIds: string[]): void {
  if (!panesContainer) return;
  panesContainer.innerHTML = "";
  for (const sessionId of orderedSessionIds) {
    const entry = findSession(sessionId);
    if (!entry) continue;
    let pane: HTMLDivElement | null = entry.paneEl;
    if (!pane) {
      pane = createResumablePanePlaceholder(entry);
      entry.paneEl = pane;
    }
    pane.style.display = "";
    panesContainer.appendChild(pane);
    if (entry.termHandle) attachLiveClickHandler(pane, entry.sessionId);
    if (entry.termHandle) entry.termHandle.fit.fit();
  }
  applyFocusBorder();
}
```

Replace with:

```ts
function reconcilePanes(orderedSessionIds: string[]): void {
  if (!panesContainer) return;
  panesContainer.innerHTML = "";
  for (const sessionId of orderedSessionIds) {
    const entry = findSession(sessionId);
    if (!entry) continue;
    let pane: HTMLDivElement | null = entry.paneEl;
    if (!pane) {
      pane = createResumablePanePlaceholder(entry);
      entry.paneEl = pane;
    }
    pane.style.display = "";
    panesContainer.appendChild(pane);
    attachRemoveButton(pane, sessionId);
    if (entry.termHandle) attachLiveClickHandler(pane, entry.sessionId);
    if (entry.termHandle) entry.termHandle.fit.fit();
  }
  applyFocusBorder();
}
```

- [ ] **Step 5: Add a `renderPageNav` stub** (Task 12 implements it)

Append at the bottom of layout.ts:

```ts
function renderPageNav(): void {
  // Implemented in Task 12
}
```

- [ ] **Step 6: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean. If `slotsForMode` is now unused (it was only called by old `renderFixed`), tsc may warn — verify by reading the file. If unused, delete `slotsForMode`. If still used elsewhere, leave it.

- [ ] **Step 7: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — paginated renderAuto/renderFixed via slotsOnPage"
```

---

## Task 9: layout.ts — uniform `onSessionAdded`

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

The Plan 6 / Plan 7 `onSessionAdded` only handled Fixed mode (Auto mode ignored assignments). Plan 8 unifies: every mode appends to assignments.

- [ ] **Step 1: Replace `onSessionAdded`**

Find the existing `onSessionAdded`:

```ts
export function onSessionAdded(sessionId: string): void {
  let assignmentsChanged = false;
  if (state.mode !== "auto") {
    const idx = state.assignments.findIndex(s => s === null);
    if (idx >= 0) {
      state.assignments[idx] = sessionId;
      assignmentsChanged = true;
    }
  }
  rerender();
  // C4: Auto mode doesn't track assignments, so persist is wasted IPC + disk write.
  if (assignmentsChanged) persistLayout();
}
```

Replace with:

```ts
export function onSessionAdded(sessionId: string): void {
  // Plan 8: both modes use a flat assignments array. Find first empty slot,
  // or append at the end (auto-grow page count if needed).
  if (state.assignments.includes(sessionId)) {
    // Already assigned (e.g., reset_session_state_for_test re-emitted) — no-op.
    rerender();
    return;
  }
  let idx = state.assignments.findIndex(s => s === null);
  if (idx < 0) {
    state.assignments.push(sessionId);
    idx = state.assignments.length - 1;
  } else {
    state.assignments[idx] = sessionId;
  }
  // Auto-jump to the page containing the new slot.
  const targetPage = pageOfSlot(idx);
  if (state.currentPage !== targetPage) {
    state.currentPage = targetPage;
    flashPageIndicator();
  }
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}
```

- [ ] **Step 2: Replace `onSessionRemoved`**

Find:

```ts
export function onSessionRemoved(sessionId: string): void {
  let assignmentsChanged = false;
  if (state.mode !== "auto") {
    const idx = state.assignments.indexOf(sessionId);
    if (idx >= 0) {
      state.assignments[idx] = null;
      assignmentsChanged = true;
    }
  }
  if (focusedSessionId === sessionId) focusedSessionId = null;
  rerender();
  // C4: skip persist in Auto mode (assignments unused there).
  if (assignmentsChanged) persistLayout();
}
```

Replace with:

```ts
export function onSessionRemoved(sessionId: string): void {
  const idx = state.assignments.indexOf(sessionId);
  if (idx < 0) {
    // Wasn't in any slot (e.g., closed while hidden) — sidebar update only.
    if (focusedSessionId === sessionId) focusedSessionId = null;
    refreshSidebarHiddenState();
    return;
  }
  state.assignments[idx] = null;
  if (state.mode === "auto") {
    compactAuto();
  }
  collapseEmptyPages();
  if (focusedSessionId === sessionId) focusedSessionId = null;
  if (state.currentPage >= pageCount()) {
    state.currentPage = pageCount() - 1;
    flashPageIndicator();
  }
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}
```

- [ ] **Step 3: Add stubs for new helpers** (Tasks 10, 14)

If not already present, append at the bottom of `layout.ts`:

```ts
function compactAuto(): void {
  // Implemented in Task 10
}

function collapseEmptyPages(): void {
  // Implemented in Task 10
}

function refreshSidebarHiddenState(): void {
  // Implemented in Task 14 (sidebar.ts exports the function; this is a stub
  // until Task 14 imports/wires it through).
}
```

- [ ] **Step 4: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — uniform onSessionAdded/Removed via flat assignments + auto-jump"
```

---

## Task 10: layout.ts — `removeSessionFromGrid`, `compactAuto`, `collapseEmptyPages`

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Implement `compactAuto`**

In `claude-multiplex/src/layout.ts`, replace the `compactAuto` stub:

```ts
function compactAuto(): void {
  state.assignments = state.assignments.filter(s => s !== null);
}
```

- [ ] **Step 2: Implement `collapseEmptyPages`**

Replace the `collapseEmptyPages` stub:

```ts
function collapseEmptyPages(): void {
  const sp = slotsPerPage();
  if (state.assignments.length === 0) return;
  const totalPages = Math.ceil(state.assignments.length / sp);
  const result: (string | null)[] = [];
  for (let p = 0; p < totalPages; p++) {
    const slots = state.assignments.slice(p * sp, (p + 1) * sp);
    if (slots.some(s => s !== null)) {
      result.push(...slots);
    }
    // else: page is fully empty, drop it
  }
  // Trim trailing nulls from the final page so we don't keep zombie empty pages.
  while (result.length > 0 && result[result.length - 1] === null) {
    result.pop();
  }
  state.assignments = result;
}
```

- [ ] **Step 3: Implement `removeSessionFromGrid`**

Add a new exported function (sensibly near `onSessionAdded`):

```ts
export function removeSessionFromGrid(sessionId: string): void {
  const idx = state.assignments.indexOf(sessionId);
  if (idx < 0) return;
  state.assignments[idx] = null;
  if (state.mode === "auto") {
    compactAuto();
  }
  collapseEmptyPages();
  // Detach the pane from DOM (it's no longer assigned to a slot). Keep entry.paneEl
  // referenced so the xterm survives — we'll re-attach on next assignment.
  const entry = findSession(sessionId);
  if (entry?.paneEl?.parentNode) entry.paneEl.parentNode.removeChild(entry.paneEl);
  if (focusedSessionId === sessionId) focusedSessionId = null;
  if (state.currentPage >= pageCount()) {
    state.currentPage = pageCount() - 1;
    flashPageIndicator();
  }
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}
```

- [ ] **Step 4: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — removeSessionFromGrid + compactAuto + collapseEmptyPages"
```

---

## Task 11: layout.ts — `showSessionInGrid`, `jumpToPage`, `flashPageIndicator`

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Implement `flashPageIndicator`**

Replace the `flashPageIndicator` stub from Task 6:

```ts
function flashPageIndicator(): void {
  if (!panesContainer) return;
  // Spam-click safety: drop any existing indicator before adding a new one.
  panesContainer.querySelectorAll(".page-indicator").forEach(el => el.remove());
  const ind = document.createElement("div");
  ind.className = "page-indicator";
  ind.textContent = `${state.currentPage + 1} / ${pageCount()}`;
  panesContainer.appendChild(ind);
  // The CSS animation runs once and ends with opacity 0; remove from DOM after the duration.
  window.setTimeout(() => ind.remove(), 1300);
}
```

- [ ] **Step 2: Implement `jumpToPage`**

Add (sensibly near `setLayoutMode`):

```ts
function jumpToPage(page: number): void {
  if (page < 0 || page >= pageCount()) return;
  if (state.currentPage === page) return;
  state.currentPage = page;
  flashPageIndicator();
  persistLayout();
}
```

- [ ] **Step 3: Implement `showSessionInGrid`**

Add as a new exported function near `onSessionAdded`:

```ts
export function showSessionInGrid(sessionId: string): void {
  const entry = findSession(sessionId);
  if (!entry) return;
  // Already in the grid: jump to its page and focus.
  const existing = state.assignments.indexOf(sessionId);
  if (existing >= 0) {
    const targetPage = pageOfSlot(existing);
    if (state.currentPage !== targetPage) {
      state.currentPage = targetPage;
      flashPageIndicator();
      persistLayout();
    }
    rerender();
    focusPane(sessionId);
    return;
  }
  // Hidden — assign to first empty slot, or append at the end.
  let idx = state.assignments.findIndex(s => s === null);
  if (idx < 0) {
    state.assignments.push(sessionId);
    idx = state.assignments.length - 1;
  } else {
    state.assignments[idx] = sessionId;
  }
  const targetPage = pageOfSlot(idx);
  if (state.currentPage !== targetPage) {
    state.currentPage = targetPage;
    flashPageIndicator();
  }
  rerender();
  focusPane(sessionId);
  refreshSidebarHiddenState();
  persistLayout();
}
```

- [ ] **Step 4: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — showSessionInGrid + jumpToPage + flashPageIndicator"
```

---

## Task 12: layout.ts — `renderPageNav` (chevrons)

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Implement `renderPageNav`**

Replace the `renderPageNav` stub:

```ts
function renderPageNav(): void {
  if (!panesContainer) return;
  const wrap = panesContainer.parentElement;
  if (!wrap) return;
  const prev = wrap.querySelector<HTMLElement>(".page-chevron.prev");
  const next = wrap.querySelector<HTMLElement>(".page-chevron.next");
  if (!prev || !next) return;
  // Wire click handlers exactly once.
  if (!prev.dataset.pgWired) {
    prev.dataset.pgWired = "true";
    // Suppress focus on mousedown so clicking chevrons doesn't steal xterm focus.
    prev.addEventListener("mousedown", e => e.preventDefault());
    prev.addEventListener("click", () => {
      if (state.currentPage > 0) {
        state.currentPage -= 1;
        flashPageIndicator();
        rerender();
        persistLayout();
      }
    });
  }
  if (!next.dataset.pgWired) {
    next.dataset.pgWired = "true";
    next.addEventListener("mousedown", e => e.preventDefault());
    next.addEventListener("click", () => {
      if (state.currentPage < pageCount() - 1) {
        state.currentPage += 1;
        flashPageIndicator();
        rerender();
        persistLayout();
      }
    });
  }
  const pages = pageCount();
  if (pages <= 1) {
    prev.classList.add("hidden");
    next.classList.add("hidden");
  } else {
    prev.classList.remove("hidden");
    next.classList.remove("hidden");
    prev.classList.toggle("disabled", state.currentPage === 0);
    next.classList.toggle("disabled", state.currentPage === pages - 1);
  }
}
```

- [ ] **Step 2: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — renderPageNav wires chevrons + suppresses focus steal"
```

---

## Task 13: layout.ts — hover `−` button (`attachRemoveButton`)

**Files:**
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Implement `attachRemoveButton`**

Replace the `attachRemoveButton` stub:

```ts
function attachRemoveButton(pane: HTMLElement, sessionId: string): void {
  // Don't add to placeholders or empty slots.
  if (pane.classList.contains("resumable") || pane.classList.contains("empty")) return;
  // Dedup — element-scoped, since paneEls are re-attached across renders.
  if (pane.querySelector(":scope > .remove-btn")) return;
  const btn = document.createElement("button");
  btn.className = "remove-btn";
  btn.type = "button";
  btn.textContent = "−";
  btn.title = "Remove from grid (session stays alive)";
  btn.tabIndex = -1;
  btn.addEventListener("mousedown", e => e.preventDefault());
  btn.addEventListener("click", e => {
    e.stopPropagation();
    removeSessionFromGrid(sessionId);
  });
  pane.appendChild(btn);
}
```

- [ ] **Step 2: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): layout.ts — attachRemoveButton hover affordance on live panes"
```

---

## Task 14: sidebar.ts — `refreshSidebarHiddenState` + dim hidden rows

**Files:**
- Modify: `claude-multiplex/src/sidebar.ts`
- Modify: `claude-multiplex/src/layout.ts`

- [ ] **Step 1: Add `refreshSidebarHiddenState` to sidebar.ts**

Edit `claude-multiplex/src/sidebar.ts`. Find the import block for layout (added in Plan 6 T20):

```ts
import * as layout from "./layout";
```

If that import isn't present, add it.

Append a new exported function (sensibly near `addSessionRow` / `updateSessionRow`):

```ts
/**
 * Plan 8: dim sidebar rows for sessions that aren't currently in any layout slot.
 * Called by layout.ts after every state change that may affect grid membership.
 */
export function refreshSidebarHiddenState(): void {
  const assignments = layout.currentAssignments();
  const inGrid = new Set<string>();
  for (const a of assignments) {
    if (a) inGrid.add(a);
  }
  document.querySelectorAll<HTMLElement>(".session-row").forEach(row => {
    const id = row.dataset.sessionId ?? "";
    if (!id) return;
    row.classList.toggle("hidden-from-grid", !inGrid.has(id));
  });
}
```

Inside `addSessionRow` and `updateSessionRow` — at the end of each function, after the row's other classes are set, call:

```ts
  refreshSidebarHiddenState();
```

(So new and updated rows pick up the dim state without waiting for layout's next call.)

- [ ] **Step 2: Wire from layout.ts**

Edit `claude-multiplex/src/layout.ts`. At the top, find existing `import` lines and add:

```ts
import { refreshSidebarHiddenState as sidebarRefreshHidden } from "./sidebar";
```

Replace the `refreshSidebarHiddenState` stub at the bottom:

```ts
function refreshSidebarHiddenState(): void {
  sidebarRefreshHidden();
}
```

- [ ] **Step 3: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/sidebar.ts claude-multiplex/src/layout.ts
git commit -m "feat(plan-8): sidebar.ts — refreshSidebarHiddenState + dim hidden rows"
```

---

## Task 15: sidebar.ts — click handler routes via `layout.showSessionInGrid`

**Files:**
- Modify: `claude-multiplex/src/sidebar.ts`
- Modify: `claude-multiplex/src/layout.ts`

The Plan 7 sidebar click handler called `layout.handleSidebarClick`. That existing function focused panes if found and tried to assign to first-empty-slot in Fixed mode, otherwise no-op. Plan 8 replaces it with a uniform `showSessionInGrid` call.

- [ ] **Step 1: Replace the click handler in sidebar.ts buildRow**

Edit `claude-multiplex/src/sidebar.ts`. Find the existing click handler block:

```ts
  row.addEventListener("click", () => {
    if (session.lastState === "resumable") {
      window.dispatchEvent(
        new CustomEvent("cmx:resume-row-clicked", { detail: { sessionId: session.sessionId } })
      );
    } else {
      layout.handleSidebarClick(session.sessionId);
    }
  });
```

Replace with:

```ts
  row.addEventListener("click", () => {
    if (session.lastState === "resumable") {
      window.dispatchEvent(
        new CustomEvent("cmx:resume-row-clicked", { detail: { sessionId: session.sessionId } })
      );
    } else {
      // Plan 8: uniform path — show on grid (handles already-on-grid + hidden + auto-jump).
      layout.showSessionInGrid(session.sessionId);
    }
  });
```

- [ ] **Step 2: Remove the old `handleSidebarClick` from layout.ts**

`handleSidebarClick` is no longer called. Find it in `claude-multiplex/src/layout.ts` and delete it. Also delete its import-list entry from any places that reference it (run `grep -n "handleSidebarClick" claude-multiplex/src/`).

If anything still imports it, the callsite needs updating to `showSessionInGrid` first.

- [ ] **Step 3: Verify tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/sidebar.ts claude-multiplex/src/layout.ts
git commit -m "refactor(plan-8): sidebar click → layout.showSessionInGrid (drops handleSidebarClick)"
```

---

## Task 16: Pre-flight verification (mid-plan)

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace**

Run:
```bash
cd claude-multiplex && export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false && cargo test --workspace 2>&1 | grep "test result\|FAILED"
```

Expected: 53+ tests pass (50 baseline + 3 from Plan 7 + maybe more from updated round-trip tests in T2/T3).

- [ ] **Step 2: tsc clean**

Run: `cd claude-multiplex && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: tauri build**

Run:
```bash
cd claude-multiplex && export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false && npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

Expected: clean build.

- [ ] **Step 4: Manual smoke launch (optional but recommended)**

Run: `cd claude-multiplex && npm run tauri dev`

Verify:
- App launches with `+ New Session`, settings gear, Layout dropdown
- Open Settings — see the new "Default Auto grid" dropdown with `3×3` selected
- Spawn a session (configure cmd.exe via Settings if needed)
- Hover any pane — `−` button should appear top-right
- Click `−` — pane disappears, sidebar row dims
- Click sidebar row of dimmed session — pane reappears, brief page indicator may flash
- Spawn many sessions in Auto — page chevrons appear at boundary

If any of these don't work, fix before continuing.

- [ ] **Step 5: Commit any pre-flight fixes**

```bash
git add -A
git commit -m "fix(plan-8): pre-flight smoke fixes"
```

(Skip if no fixes needed.)

---

## Task 17: E2E — `pagination-auto.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/pagination-auto.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/pagination-auto.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Auto-mode pagination (default 3x3 cap)", () => {
  it("spawning 10 sessions creates a 2nd page; chevrons appear; nav works", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Spawn 10 sessions in Auto mode (default cap 3x3 = 9/page).
    for (let i = 0; i < 10; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    // After spawn 10, current page should be page 2 (1-indexed) — auto-jump.
    // Page 2 has 1 session; #panes class is grid-1x1 (last page scaling).
    const panes = await $("#panes");
    let cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-1x1");

    // 1 pane visible on the current page.
    let visible = await $$("#panes .pane");
    expect(visible.length).to.equal(1);

    // Sidebar has 10 rows.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(10);

    // Chevrons should be visible (pages > 1).
    const prev = await $("#panes-wrap .page-chevron.prev");
    const next = await $("#panes-wrap .page-chevron.next");
    expect((await prev.getAttribute("class")) ?? "").to.not.include("hidden");
    expect((await next.getAttribute("class")) ?? "").to.not.include("hidden");
    // Right chevron (next) should be disabled at last page.
    expect((await next.getAttribute("class")) ?? "").to.include("disabled");

    // Click prev → go back to page 1.
    await prev.click();
    await wait(400);

    // Page 1 has 9 sessions → grid-3x3.
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-3x3");
    visible = await $$("#panes .pane");
    expect(visible.length).to.equal(9);

    // Now prev should be disabled (page 0).
    expect((await prev.getAttribute("class")) ?? "").to.include("disabled");
  });
});
```

- [ ] **Step 2: tsc clean**

Run: `cd claude-multiplex/e2e && npx tsc --noEmit`

Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/pagination-auto.e2e.ts
git commit -m "test(plan-8): e2e — Auto-mode pagination at 3x3 default cap"
```

---

## Task 18: E2E — `pagination-fixed.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/pagination-fixed.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/pagination-fixed.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Fixed-mode pagination (2x2 = 4/page)", () => {
  it("6 sessions across 2 pages; removing only session on page 2 collapses to 1 page", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Switch to Fixed 2x2 first.
    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(300);

    // Spawn 6 sessions; 4 land on page 1, then auto-jump to page 2 with sessions 5+6.
    for (let i = 0; i < 6; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    // We're now on page 2 (per auto-jump). Page 2 has 2 sessions; pane count = 4
    // (Fixed mode always shows slotsPerPage panes; the remaining 2 are .pane.empty).
    const allPanes = await $$("#panes .pane");
    expect(allPanes.length).to.equal(4);
    let livePanes = 0;
    for (const p of allPanes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty")) livePanes += 1;
    }
    expect(livePanes).to.equal(2);

    // Sidebar has 6 rows.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(6);

    // Remove both live panes on page 2 via the hover − button.
    for (let i = 0; i < 2; i++) {
      const livePane = await $("#panes .pane:not(.empty)");
      // moveTo to trigger hover so the remove-btn becomes interactable.
      await livePane.moveTo();
      const btn = await livePane.$(".remove-btn");
      await btn.click();
      await wait(300);
    }

    // After removing both, page 2 was fully empty → collapse → currentPage clamps to 1.
    // We should now be back on page 1 with 4 live panes.
    const afterPanes = await $$("#panes .pane");
    expect(afterPanes.length).to.equal(4);
    let liveAfter = 0;
    for (const p of afterPanes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty")) liveAfter += 1;
    }
    expect(liveAfter).to.equal(4);

    // Chevrons should now be hidden (only 1 page).
    const prev = await $("#panes-wrap .page-chevron.prev");
    expect((await prev.getAttribute("class")) ?? "").to.include("hidden");
  });
});
```

- [ ] **Step 2: Commit**

```bash
git add claude-multiplex/e2e/specs/pagination-fixed.e2e.ts
git commit -m "test(plan-8): e2e — Fixed-mode pagination + empty-page collapse on remove"
```

---

## Task 19: E2E — `remove-from-grid.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/remove-from-grid.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/remove-from-grid.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Remove from grid via hover − button", () => {
  it("removes pane, dims sidebar row, sidebar click brings it back", async () => {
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

    // Remove the first pane via its hover − button.
    const firstPane = panes[0];
    const sessionId = (await firstPane.getAttribute("data-session-id")) ?? "";
    expect(sessionId).to.match(/[0-9a-f-]{36}/i);

    await firstPane.moveTo();
    const removeBtn = await firstPane.$(".remove-btn");
    await removeBtn.click();
    await wait(400);

    // 1 pane left in the grid.
    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(1);

    // Sidebar still has 2 rows; the removed one is dimmed.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(2);
    const removedRow = await $(`.session-row[data-session-id="${sessionId}"]`);
    const removedCls = (await removedRow.getAttribute("class")) ?? "";
    expect(removedCls).to.include("hidden-from-grid");

    // Click the dimmed row → session re-enters grid.
    await removedRow.click();
    await wait(400);

    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(2);
    const restoredRow = await $(`.session-row[data-session-id="${sessionId}"]`);
    const restoredCls = (await restoredRow.getAttribute("class")) ?? "";
    expect(restoredCls).to.not.include("hidden-from-grid");
  });
});
```

- [ ] **Step 2: Commit**

```bash
git add claude-multiplex/e2e/specs/remove-from-grid.e2e.ts
git commit -m "test(plan-8): e2e — remove-from-grid affordance + sidebar restore"
```

---

## Task 20: E2E — `pane-stability.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/pane-stability.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/pane-stability.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

interface RuntimeJson { port: number; token: string; }

function readRuntimeJson(): RuntimeJson {
  const p = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    "ClaudeMultiplex",
    "runtime.json",
  );
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

describe("Pane positions stable on activity", () => {
  it("hook event on session B does not reorder panes (positions stay locked to spawn order)", async () => {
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

    // Capture pane order BEFORE driving an event.
    const panesBefore = await $$("#panes .pane");
    const idABefore = (await panesBefore[0].getAttribute("data-session-id")) ?? "";
    const idBBefore = (await panesBefore[1].getAttribute("data-session-id")) ?? "";

    // Fire a hook event on session B (UserPromptSubmit) — moves its lastEventAtMs.
    const rt = readRuntimeJson();
    const url = `http://127.0.0.1:${rt.port}/hook`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rt.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ session_id: idBBefore, event: "UserPromptSubmit" }),
    });
    expect(res.status).to.equal(200);
    await wait(500);

    // Pane order should be UNCHANGED (positions stable on activity).
    const panesAfter = await $$("#panes .pane");
    const idAAfter = (await panesAfter[0].getAttribute("data-session-id")) ?? "";
    const idBAfter = (await panesAfter[1].getAttribute("data-session-id")) ?? "";
    expect(idAAfter).to.equal(idABefore);
    expect(idBAfter).to.equal(idBBefore);
  });
});
```

- [ ] **Step 2: Commit**

```bash
git add claude-multiplex/e2e/specs/pane-stability.e2e.ts
git commit -m "test(plan-8): e2e — pane positions stable on hook activity"
```

---

## Task 21: E2E — `auto-grid-cap-setting.e2e.ts`

**Files:**
- Create: `claude-multiplex/e2e/specs/auto-grid-cap-setting.e2e.ts`

- [ ] **Step 1: Write the spec**

Create `claude-multiplex/e2e/specs/auto-grid-cap-setting.e2e.ts`:

```ts
import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Auto grid cap setting", () => {
  it("changing default_auto_grid to 2x2 causes 6 sessions to span 2 pages", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "300", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Open Settings, change Default Auto grid to 2x2, save.
    await $("#settings").click();
    const modal = await $(".modal.settings-modal");
    await modal.waitForExist({ timeout: 5000 });
    await modal.$("[data-field='auto-grid']").selectByAttribute("value", "2x2");
    await modal.$("button.primary").click();
    await browser.waitUntil(
      async () => !(await $(".modal.settings-modal").isExisting()),
      { timeout: 3000, timeoutMsg: "modal should close on Save" },
    );
    await wait(400);

    // Spawn 6 sessions in Auto mode.
    for (let i = 0; i < 6; i++) {
      await spawnSession("C:\\Windows");
      await wait(300);
    }

    // With cap 2x2 (4/page), 6 sessions = page 1 (4) + page 2 (2). Auto-jump put us on page 2.
    const panesContainer = await $("#panes");
    const cls = (await panesContainer.getAttribute("class")) ?? "";
    // Page 2 has 2 sessions → grid-1x2 (last page scaling under cap 2x2).
    expect(cls).to.include("grid-1x2");

    const visible = await $$("#panes .pane");
    expect(visible.length).to.equal(2);

    // Chevrons visible (pages > 1).
    const prev = await $("#panes-wrap .page-chevron.prev");
    expect((await prev.getAttribute("class")) ?? "").to.not.include("hidden");

    // Sidebar has all 6 sessions.
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(6);
  });
});
```

- [ ] **Step 2: Commit**

```bash
git add claude-multiplex/e2e/specs/auto-grid-cap-setting.e2e.ts
git commit -m "test(plan-8): e2e — Settings.default_auto_grid changes per-page cap"
```

---

## Task 22: Verify existing e2e specs still pass (drift check)

**Files:**
- Possibly modify: `claude-multiplex/e2e/specs/layout-auto.e2e.ts`
- Possibly modify: `claude-multiplex/e2e/specs/layout-fixed.e2e.ts`
- Possibly modify: `claude-multiplex/e2e/specs/spawn-multi.e2e.ts`
- Possibly modify: `claude-multiplex/e2e/specs/pane-focus.e2e.ts`

The Plan 8 layout changes shouldn't break Plan 6/7 e2e assertions, but verify by running each individually.

- [ ] **Step 1: Run `layout-auto.e2e.ts`**

Run: `cd claude-multiplex/e2e && npx wdio run wdio.conf.ts --spec specs/layout-auto.e2e.ts`

Expected: PASS. The spec asserts `1 → grid-1x1, 2 → grid-1x2, 3 → grid-2x2, 4 → grid-2x2`. With Plan 8 cap=3×3, all 4 sessions fit on page 1; the existing assertion still holds.

If the spec fails, the most likely cause is a sidebar-row index off-by-one or layout class change. Adjust the spec to query `#panes .pane` (in-grid) rather than `.pane` globally if needed.

- [ ] **Step 2: Run `layout-fixed.e2e.ts`**

Run: `cd claude-multiplex/e2e && npx wdio run wdio.conf.ts --spec specs/layout-fixed.e2e.ts`

Expected: This spec spawns 5 sessions in Fixed 2×2 and asserts the 5th doesn't fit (4 panes shown, 5 rows in sidebar). Plan 8 changes this — the 5th session NOW lands on page 2.

Update the spec assertions in `claude-multiplex/e2e/specs/layout-fixed.e2e.ts`. Find:

```ts
    // 5th spawn: not visible (sidebar has 5 rows but #panes still has 4).
    await spawnSession("C:\\Windows");
    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4);
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(5);
```

Replace with:

```ts
    // 5th spawn: now lands on page 2 (Plan 8 pagination). Auto-jump puts us there.
    // Sidebar has 5 rows; current #panes shows 1 live + 3 empty (Fixed 2x2 = 4 slots/page).
    await spawnSession("C:\\Windows");
    await wait(400);
    panes = await $$("#panes .pane");
    expect(panes.length).to.equal(4);
    let liveCount = 0;
    for (const p of panes) {
      const cls = (await p.getAttribute("class")) ?? "";
      if (!cls.includes("empty")) liveCount += 1;
    }
    expect(liveCount).to.equal(1);  // page 2 has just the 5th session
    const rows = await $$(".session-row");
    expect(rows.length).to.equal(5);
```

- [ ] **Step 3: Run `spawn-multi.e2e.ts`**

Run: `cd claude-multiplex/e2e && npx wdio run wdio.conf.ts --spec specs/spawn-multi.e2e.ts`

Expected: PASS — spawns 2 sessions and clicks rows. Plan 8 keeps the focus-tracking behavior (sidebar row click → focusPane).

If failing, check that `layout.showSessionInGrid` correctly focuses the pane when called for an already-on-grid session (it does, per Task 11).

- [ ] **Step 4: Run `pane-focus.e2e.ts`**

Run: `cd claude-multiplex/e2e && npx wdio run wdio.conf.ts --spec specs/pane-focus.e2e.ts`

Expected: PASS.

- [ ] **Step 5: Commit any spec adjustments**

```bash
git add claude-multiplex/e2e/specs/
git commit -m "test(plan-8): adjust layout-fixed.e2e.ts for paginated 5th spawn behavior"
```

(Skip if no spec needed adjusting.)

---

## Task 23: Full pre-flight verification

**Files:** none (verification only)

- [ ] **Step 1: cargo test --workspace**

Run:
```bash
cd claude-multiplex && export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false && cargo test --workspace 2>&1 | grep "test result\|FAILED"
```

Expected: 53+ tests pass, 0 failures.

- [ ] **Step 2: tsc --noEmit**

Run:
```bash
cd claude-multiplex && npx tsc --noEmit && cd e2e && npx tsc --noEmit
```

Expected: clean.

- [ ] **Step 3: tauri build with feature**

Run:
```bash
cd claude-multiplex && export PATH="$HOME/.cargo/bin:$PATH" && export CARGO_HTTP_CHECK_REVOKE=false && npm run tauri build -- --debug --no-bundle --features test-utils 2>&1 | tail -3
```

Expected: clean build.

- [ ] **Step 4: Full e2e suite**

Run:
```bash
cd claude-multiplex/e2e && npm run e2e 2>&1 | tee /tmp/p8-final-e2e.log | grep "Spec Files"
```

Expected: ≥25 specs pass (Plan 7's 20 + 5 new from Plan 8). Pass rate target: 100%.

If specs fail, debug and fix before proceeding to merge. Common failure modes:
- Existing spec breaks because of an assertion that no longer holds (see T22).
- New spec has a timing issue — adjust waits.
- Pagination fails because of the panes-wrap markup change — verify index.html has the wrapper.

- [ ] **Step 5: eprintln check**

Run: `grep -rn "eprintln!" claude-multiplex/src-tauri/src/`

Expected: only the intentional `lib.rs:77` tracing-init fallback.

- [ ] **Step 6: Commit any pre-flight fixes**

```bash
git add -A
git commit -m "chore(plan-8): pre-flight test fixes"
```

(Skip if no fixes.)

---

## Task 24: Manual smoke + spike-results doc + merge

**Files:**
- Create: `docs/superpowers/spike-results/2026-05-06-plan-8-smoke.md`

- [ ] **Step 1: Launch dev binary + walk smoke checklist**

Run: `cd claude-multiplex && npm run tauri dev`

Walk these:

1. **Activity stability** — Spawn 2 sessions. Type something in session B's xterm (or wait for ping output). Pane positions don't shuffle.
2. **Hover − removes pane** — Hover any pane → `−` button appears top-right. Click → pane disappears, sidebar row dims. Click sidebar row → pane reappears.
3. **Auto pagination** — Spawn 10 sessions in Auto. Page indicator flashes on the 10th spawn. Chevrons appear in the panes gutter. Click ‹ → page 1 (3×3 with 9 panes); click › → page 2 (1×1 with 1 pane).
4. **Fixed pagination** — Switch to Fixed 2×2. Spawn 5 sessions. 5th lands on page 2; chevrons appear; previous page has 4 panes.
5. **Settings — Auto grid cap** — Open Settings, switch Default Auto grid to 2×2, Save. With 6 sessions still alive (in Auto), they re-page. Page indicator flashes.
6. **Empty page collapse** — In Fixed 2×2 with 5 sessions, remove the 5th via `−`. Page 2 was the only-occupied page → collapses; you're back on page 1.

If anything regresses or doesn't behave as designed, fix before continuing.

- [ ] **Step 2: Write spike-results doc**

Create `docs/superpowers/spike-results/2026-05-06-plan-8-smoke.md`:

```markdown
# Plan 8 Smoke Verification — 2026-05-06

**Spec:** `docs/superpowers/specs/2026-05-06-claude-multiplex-plan-8-pagination-and-layout-stability.md`
**Plan:** `docs/superpowers/plans/2026-05-06-claude-multiplex-plan-8-pagination-and-layout-stability.md`
**Tester:** jeastaugh
**Branch / HEAD:** `feat/plan-8-pagination` / <commit>

## Summary

PASS | PARTIAL | FAIL — fill in.

## Pre-flight (T23)

- [ ] cargo test --workspace — <X> passed
- [ ] tsc clean (src + e2e)
- [ ] tauri build with --features test-utils clean
- [ ] Full e2e suite — <X> / <Y> spec files pass
- [ ] zero unintentional eprintln!

## Smoke checklist (T24 step 1)

### 1. Activity stability
[fill in observations]

### 2. Hover − remove + sidebar dim + restore
[fill in observations]

### 3. Auto pagination at 3×3 default
[fill in observations]

### 4. Fixed pagination
[fill in observations]

### 5. Settings auto-grid cap re-page
[fill in observations]

### 6. Empty-page collapse on remove
[fill in observations]

## Plan 9 follow-ups

- Persist "explicitly hidden" sessions across app restart (`hidden_sessions: string[]` in `layout.json`)
- Drag-and-drop reorder of panes
- Keyboard shortcuts for page nav (Ctrl+PgDn/PgUp)
- Drop the layout-pre-Plan-8 carry-forward items still open in the smoke-doc Plan 8 follow-ups list

## Residual debt
[fill in]
```

Fill in actual values from your run.

- [ ] **Step 3: Commit smoke doc**

```bash
git add docs/superpowers/spike-results/2026-05-06-plan-8-smoke.md
git commit -m "docs(plan-8): smoke verification — <PASS|PARTIAL|FAIL>"
```

- [ ] **Step 4: Merge into master**

```bash
git checkout master
git merge --no-ff feat/plan-8-pagination -m "Merge plan 8: pagination + layout stability + remove-from-grid

Layout overhaul:
- assignments is now a flat array indexed by global slot. Page =
  floor(slotIdx / slotsPerPage). Pages auto-grow/auto-collapse.
- Activity (hooks, state events) NEVER reorders panes. Sidebar keeps
  its existing recent-first sort independently.
- Auto mode per-page cap = settings.default_auto_grid (new field,
  default 3x3). Sessions beyond the cap paginate.
- Fixed mode unchanged in cap (mode-driven 1x2/2x2/3x3) but now
  paginates: 5th session in Fixed 2x2 lands on page 2.

Remove-from-grid affordance:
- Hover top-right − button on every live pane (CSS opacity 0 → 1 on
  pane:hover; pointer-event-only, doesn't steal focus).
- Click → session goes hidden (alive but not in any slot).
- Sidebar dims hidden rows (.hidden-from-grid; opacity 0.5).
- Click dimmed row → session re-enters grid (first empty slot or
  appended), auto-jumps to its page, focuses.

Pagination UI:
- < > chevrons in the left/right gutter of the panes container,
  only rendered when pages > 1. Disabled at first/last page.
- Large 'N / M' indicator overlay (centered, fade-in/hold/fade-out
  ~1.2s, pointer-events: none).
- Auto-jump on: spawn (page containing new slot), sidebar row click
  (page of that session), Settings save (re-paged with flash),
  empty-page collapse (clamp + flash).

Backwards-compat:
- layout.json + settings.json both gain new fields with serde
  defaults. Pre-Plan-8 files load cleanly.

5 new e2e specs cover pagination-auto / pagination-fixed /
remove-from-grid / pane-stability / auto-grid-cap-setting. layout-fixed
spec adjusted for the 5th-session-paginates new behavior."
```

---

## Plan complete

24 tasks ship Plan 8's full scope:

- Backend: 2 new persisted fields (`Settings.default_auto_grid`, `LayoutState.current_page`) with serde defaults + extended round-trip tests
- Frontend layout: pagination state model, per-page Auto cap, hover `−` button, page chevrons + indicator overlay, sidebar dim, auto-jump on spawn / sidebar / settings
- 5 new e2e specs + 1 existing spec adjusted

Plan 9 candidates: persist explicit hidden state, drag-and-drop reorder, keyboard page nav.
