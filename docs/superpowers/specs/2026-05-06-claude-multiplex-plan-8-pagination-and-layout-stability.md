# Claude Multiplex Plan 8 — Pagination and Layout Stability Design

**Date:** 2026-05-06
**Branch (target):** `feat/plan-8-pagination`
**Predecessor:** Plan 7 merge `312b5c0` on master

## 1. Goal

Plan 6 introduced multi-pane layouts but two UX problems surfaced during use:

- Auto mode panes shift on session activity (`lastEventAtMs` sort feeds `getAllSessions` into the layout reconciler), so a hook event on session B can rearrange every pane.
- The only way to take a session out of a pane is `✕` close, which terminates the underlying process. There's no way to declutter the grid without ending the session.

Plan 8 closes both problems with a single coherent design: **panes are stable on activity, sessions can be removed from the grid without closing them, and the grid paginates** when the per-page cap is hit. Pagination eliminates "grid full" as a hard error — additional sessions just land on the next page.

## 2. Scope

### In scope

1. **Activity stability** — the layout module no longer sorts by `lastEventAtMs`. Panes never move because of hook activity or state changes. The sidebar keeps its existing recent-first sort independently.
2. **Pagination** — `state.assignments` becomes a flat array indexed by global slot. Page = `floor(slotIdx / slotsPerPage)`. Pages auto-grow / auto-collapse.
3. **Auto mode per-page cap** — Auto's slots/page = `settings.default_auto_grid` (new field, default `"3x3"` → 9). Within a page, the grid scales using the existing `gridClassForCount` logic; once the cap is hit, the next session starts a new page.
4. **Remove from grid** affordance — hover-only `−` button in the top-right of each pane. Removing transitions the session to "hidden" state (alive but not assigned to a slot). Auto compacts the page; Fixed leaves the slot empty with the existing picker.
5. **Sidebar dimming** for hidden sessions — rows for hidden sessions render at ~50% opacity. Dot color/state still reflects state, just dimmed.
6. **Page chevrons** in the left/right gutter of the panes container, only rendered when `pages > 1`. Disabled style at first/last page. Manual chevron click changes page but does NOT change focus.
7. **Page indicator overlay** — large "N / M" text centered in the panes container. Fade in (~150ms) → hold (~400ms) → fade out (~600ms). `pointer-events: none`. Fires on every page change (chevron, auto-jump, settings-driven re-page).
8. **Auto-jump to page on sidebar interactions** — clicking a sidebar row jumps the page to where the session lives (or where it lands, if it was hidden). New session spawn jumps to the page containing the new slot. After auto-jump, focus follows (`focusPane` runs once the page is visible).
9. **Empty-page collapse** — after any removal, fully-empty pages are dropped and later sessions shift up. Trailing nulls on the final page are trimmed. If `currentPage` is now beyond the new page count, it's clamped and the indicator flashes.
10. **`settings.default_auto_grid`** — new Settings field, surfaced in the Settings modal as a dropdown (`1×2` / `2×2` / `3×3`). Persists in `settings.json`. Saving while in Auto mode re-pages the layout.
11. **`state.currentPage`** — added to `LayoutState`; persisted in `layout.json` so reopen restores the last viewed page.

### Out of scope

- **Persisting "explicitly hidden" state across app restart.** "Hidden" is computed (`sessionId ∉ assignments`). On cold-start hydrate, every persisted session goes into `assignments` (auto: spawn-order append; fixed: stored slot). To keep a session hidden across restarts in v1, the user must hide it again after relaunch. Plan 9 candidate: persist a `hidden_sessions: string[]` array in `layout.json`.
- **Drag-and-drop reordering of panes.** The hover `−` button + sidebar click is sufficient for v1. DnD is a nice-to-have for a future plan.
- **Keyboard shortcuts for page nav** (e.g., Ctrl+PgDn/PgUp). Plan 9 candidate.
- **Sidebar pagination.** Sidebar remains a scrolling list regardless of session count.
- **Right-click context menus on panes** (a Plan 7 deferral; still deferred).

### Scope check

This is one cohesive UX change touching layout state shape, the layout module's render logic, the modal stack (settings adds one field), and the sidebar's per-row styling. About Plan 6-sized — bigger than Plan 7 but smaller than Plan 6 since there's no new backend module.

## 3. Architecture

No new files. The work concentrates in:

- `claude-multiplex/src-tauri/src/settings.rs` — add `default_auto_grid: String` field with serde default.
- `claude-multiplex/src-tauri/src/layout_state.rs` — add `current_page: u32` field with serde default.
- `claude-multiplex/src/layout.ts` — substantial: paginate `assignments`, add page-derivation helpers, page-change function with indicator overlay, hover `−` button on panes, empty-page collapse on remove.
- `claude-multiplex/src/sidebar.ts` — apply `.hidden-from-grid` class to rows whose session isn't in any slot. Recompute on layout state changes.
- `claude-multiplex/src/styles.css` — `.row-hidden-from-grid { opacity: 0.5 }`, page chevron + indicator styles, `.pane .remove-btn` hover styles.
- `claude-multiplex/src/modals/settings.ts` — add Default Auto grid dropdown field.
- `claude-multiplex/index.html` — add page chevron containers in the panes layout area (or layout.ts injects them on demand; either works — pick one).

## 4. Per-task design

### 4.1 Settings: `default_auto_grid`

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
    pub default_auto_grid: String,  // "1x2" | "2x2" | "3x3"
}

fn default_auto_grid_value() -> String { "3x3".to_string() }
```

Settings modal adds a new field after `default_args`:

```html
<div class="field">
  <label>Default Auto grid (max per page)</label>
  <select data-field="auto-grid">
    <option value="1x2">1×2 (2 panes/page)</option>
    <option value="2x2">2×2 (4 panes/page)</option>
    <option value="3x3" selected>3×3 (9 panes/page)</option>
  </select>
  <div class="helper">Auto mode caps each page at this size; further sessions paginate.</div>
</div>
```

On Save: persist; if currently in Auto mode, layout module rebuilds page calculations and triggers a re-render. Page indicator flashes.

### 4.2 LayoutState: `current_page`

```rust
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct LayoutState {
    pub mode: LayoutMode,
    #[serde(default)]
    pub assignments: Vec<Option<String>>,
    #[serde(default)]
    pub current_page: u32,
}
```

Default = 0. Round-trip tested in `layout_pipeline.rs` integration test.

### 4.3 Layout module: state & helpers

```ts
export interface LayoutState {
  mode: LayoutMode;
  assignments: (string | null)[];
  currentPage: number;
}

let state: LayoutState = { mode: "auto", assignments: [], currentPage: 0 };

function autoSlotsPerPageCap(): number {
  // Read from settings; default 9. Cached at hydrate, re-read on settings change.
  // For brevity, store in a module-level let updated by hydrateAutoGridFromSettings().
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
  const start = page * slotsPerPage();
  return state.assignments.slice(start, start + slotsPerPage());
}
```

`autoGridCap` is loaded from settings during `hydrateLayoutState` (a new step that calls `invoke("get_settings")` and parses the `default_auto_grid` field) and refreshed when the Settings modal saves.

### 4.4 Auto mode: per-page grid class

```ts
function autoGridClassForPage(page: number): string {
  // For non-last pages, the page is full → grid class = the cap.
  // For the last page, scale based on session count using the existing logic, capped at the cap.
  const isLastPage = page === pageCount() - 1;
  const cap = autoSlotsPerPageCap();
  if (!isLastPage) return capToGridClass(cap);
  const sessionCount = slotsOnPage(page).filter(s => s !== null).length;
  const naturalClass = gridClassForCount(sessionCount);
  // gridClassForCount returns one of grid-1x1 ... grid-4x4. Cap means we don't exceed cap class.
  return capGridClass(naturalClass, cap);
}

function capToGridClass(cap: number): string {
  if (cap <= 2) return "grid-1x2";
  if (cap <= 4) return "grid-2x2";
  return "grid-3x3";
}

function capGridClass(natural: string, cap: number): string {
  // Order: grid-1x1 < grid-1x2 < grid-2x2 < grid-3x2 < grid-3x3 < grid-4x4
  const order = ["grid-1x1", "grid-1x2", "grid-2x2", "grid-3x2", "grid-3x3", "grid-4x4"];
  const naturalIdx = order.indexOf(natural);
  const capStr = capToGridClass(cap);
  const capIdx = order.indexOf(capStr);
  return naturalIdx > capIdx ? capStr : natural;
}
```

### 4.5 `renderAuto` & `renderFixed` updated for paging

```ts
function renderAuto(): void {
  if (!panesContainer) return;
  const page = state.currentPage;
  const cls = autoGridClassForPage(page);
  panesContainer.className = `panes ${cls}`;
  const slots = slotsOnPage(page);
  reconcilePanes(slots.filter((s): s is string => s !== null));
  renderPageNav();
}

function renderFixed(): void {
  if (!panesContainer) return;
  const page = state.currentPage;
  panesContainer.className = `panes ${gridClassForMode(state.mode)}`;
  reconcileSlots(slotsOnPage(page), page * slotsPerPage());
  renderPageNav();
}
```

`reconcileSlots` now takes a slice of the assignments and a base offset (so click handlers know the global slot index, not the page-local one).

### 4.6 Hover `−` button on panes

```ts
function attachRemoveButton(pane: HTMLElement, sessionId: string): void {
  if (pane.querySelector(".remove-btn")) return;  // dedup
  const btn = document.createElement("button");
  btn.className = "remove-btn";
  btn.textContent = "−";
  btn.title = "Remove from grid (session stays alive)";
  btn.addEventListener("click", e => {
    e.stopPropagation();
    removeSessionFromGrid(sessionId);
  });
  pane.appendChild(btn);
}
```

CSS:

```css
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
  font-size: 12px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: system-ui, sans-serif;
  padding: 0;
}
.pane:hover .remove-btn { opacity: 1; }
.pane .remove-btn:hover { color: #fff; background: #444; }
```

Attached in `reconcilePanes` and the live-pane branch of `reconcileSlots`. Empty/Resumable placeholders don't get the button.

### 4.7 Remove session from grid

```ts
export function removeSessionFromGrid(sessionId: string): void {
  const idx = state.assignments.indexOf(sessionId);
  if (idx < 0) return;
  state.assignments[idx] = null;
  if (state.mode === "auto") {
    compactAuto();  // dense — drop the null + shift later sessions back
  }
  collapseEmptyPages();
  if (state.currentPage >= pageCount()) {
    state.currentPage = pageCount() - 1;
    flashPageIndicator();
  }
  // Detach the pane from DOM (it's no longer assigned to a slot). Keep entry.paneEl
  // referenced so the xterm survives — we'll re-attach on next assignment.
  const entry = findSession(sessionId);
  if (entry?.paneEl?.parentNode) entry.paneEl.parentNode.removeChild(entry.paneEl);
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}

function compactAuto(): void {
  state.assignments = state.assignments.filter(s => s !== null);
}

function collapseEmptyPages(): void {
  const sp = slotsPerPage();
  const result: (string | null)[] = [];
  const total = pageCount();
  for (let p = 0; p < total; p++) {
    const slots = state.assignments.slice(p * sp, (p + 1) * sp);
    if (slots.some(s => s !== null)) result.push(...slots);
  }
  // Trim trailing nulls
  while (result.length > 0 && result[result.length - 1] === null) result.pop();
  state.assignments = result;
}
```

### 4.8 Show hidden session

Triggered by sidebar row click on a hidden session, or new session spawn (Auto mode adds it as if it were never on the grid).

```ts
export function showSessionInGrid(sessionId: string): void {
  if (state.assignments.includes(sessionId)) {
    // Already on grid — just jump to its page and focus.
    jumpToPage(pageOfSlot(state.assignments.indexOf(sessionId)));
    focusPane(sessionId);
    return;
  }
  // Find first empty slot, or append new slot at end.
  let idx = state.assignments.findIndex(s => s === null);
  if (idx < 0) {
    state.assignments.push(sessionId);
    idx = state.assignments.length - 1;
  } else {
    state.assignments[idx] = sessionId;
  }
  jumpToPage(pageOfSlot(idx));
  rerender();
  focusPane(sessionId);
  refreshSidebarHiddenState();
  persistLayout();
}

function jumpToPage(page: number): void {
  if (state.currentPage === page) return;
  state.currentPage = page;
  flashPageIndicator();
}
```

### 4.9 Page chevrons + indicator

`renderPageNav()` is called by `renderAuto`/`renderFixed`. It re-renders the chevron and indicator state.

```ts
function renderPageNav(): void {
  if (!panesContainer) return;
  const pages = pageCount();
  // Find or create the chevrons (siblings of the panes grid, in a wrapper)
  const wrap = panesContainer.parentElement!;
  let prev = wrap.querySelector<HTMLElement>(".page-chevron.prev");
  let next = wrap.querySelector<HTMLElement>(".page-chevron.next");
  if (!prev) {
    prev = document.createElement("button");
    prev.className = "page-chevron prev";
    prev.textContent = "‹";
    prev.addEventListener("click", () => {
      if (state.currentPage > 0) jumpToPage(state.currentPage - 1);
      rerender();
    });
    wrap.insertBefore(prev, panesContainer);
  }
  if (!next) {
    next = document.createElement("button");
    next.className = "page-chevron next";
    next.textContent = "›";
    next.addEventListener("click", () => {
      if (state.currentPage < pageCount() - 1) jumpToPage(state.currentPage + 1);
      rerender();
    });
    wrap.appendChild(next);
  }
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

For the wrapper to exist, `index.html` needs a small markup change:

```html
<div id="panes-wrap">
  <div id="panes"></div>
</div>
```

CSS for chevrons:

```css
#panes-wrap {
  position: relative;
  display: flex;
  align-items: stretch;
  width: 100%;
  height: 100%;
}
#panes-wrap .page-chevron {
  flex: 0 0 auto;
  width: 24px;
  background: #1e1e1e;
  border: none;
  color: #aaa;
  font-size: 24px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: system-ui, sans-serif;
}
#panes-wrap .page-chevron:hover { color: #fff; background: #2a2a2a; }
#panes-wrap .page-chevron.disabled { color: #444; cursor: default; }
#panes-wrap .page-chevron.disabled:hover { color: #444; background: #1e1e1e; }
#panes-wrap .page-chevron.hidden { display: none; }
#panes-wrap #panes { flex: 1 1 auto; }
```

### 4.10 Page indicator overlay

```ts
function flashPageIndicator(): void {
  if (!panesContainer) return;
  // Remove any existing indicator (spam-click safety)
  panesContainer.querySelectorAll(".page-indicator").forEach(el => el.remove());
  const ind = document.createElement("div");
  ind.className = "page-indicator";
  ind.textContent = `${state.currentPage + 1} / ${pageCount()}`;
  panesContainer.appendChild(ind);
  // Auto-remove after the animation.
  setTimeout(() => ind.remove(), 1300);
}
```

CSS:

```css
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
  animation: page-indicator-fade 1.2s ease-out forwards;
  letter-spacing: 0.05em;
  user-select: none;
}
@keyframes page-indicator-fade {
  0%   { opacity: 0; transform: translate(-50%, -50%) scale(1.1); }
  15%  { opacity: 1; transform: translate(-50%, -50%) scale(1); }
  60%  { opacity: 1; }
  100% { opacity: 0; }
}
```

`#panes` needs `position: relative` for the absolute indicator to anchor to it. Already true in Plan 6's CSS.

### 4.11 Sidebar dimming

```ts
export function refreshSidebarHiddenState(): void {
  const inGrid = new Set(layout.currentAssignments().filter((s): s is string => s !== null));
  document.querySelectorAll<HTMLElement>(".session-row").forEach(row => {
    const id = row.dataset.sessionId ?? "";
    row.classList.toggle("hidden-from-grid", !inGrid.has(id));
  });
}
```

`layout.ts` exports a thin `currentAssignments(): (string | null)[]` accessor. `refreshSidebarHiddenState` is called from `layout.rerender()` and from `addSessionRow` / `updateSessionRow` (so newly-added rows pick up the right state).

CSS:

```css
.session-row.hidden-from-grid { opacity: 0.5; }
.session-row.hidden-from-grid:hover { opacity: 0.85; }
```

### 4.12 Sidebar click → show on grid + auto-jump

```ts
// In sidebar.ts buildRow click handler:
row.addEventListener("click", () => {
  if (session.lastState === "resumable") {
    window.dispatchEvent(new CustomEvent("cmx:resume-row-clicked", { detail: { sessionId: session.sessionId } }));
  } else {
    layout.showSessionInGrid(session.sessionId);  // unified entry point
  }
});
```

`showSessionInGrid` handles both cases (already on grid → jump to page + focus; hidden → assign + jump + focus).

### 4.13 New session spawn → auto-jump

In `sessions.ts::mountLiveSession`, after the session is registered and `layout.onSessionAdded(sessionId)` is called: layout's `onSessionAdded` should call `jumpToPage(pageOfSlot(idx))` + `focusPane(sessionId)` + `flashPageIndicator()` once the slot is assigned.

```ts
// In layout.ts:
export function onSessionAdded(sessionId: string): void {
  // Spawn → assign to first empty slot, or append at the end.
  let idx = state.assignments.findIndex(s => s === null);
  if (idx < 0) {
    state.assignments.push(sessionId);
    idx = state.assignments.length - 1;
  } else {
    state.assignments[idx] = sessionId;
  }
  jumpToPage(pageOfSlot(idx));
  rerender();
  refreshSidebarHiddenState();
  persistLayout();
}
```

Note this replaces the Plan 6 / Plan 7 `onSessionAdded` which only did Fixed-mode auto-fill. Now it handles BOTH modes uniformly via the flat `assignments` model.

`onSessionRemoved` (sessionId terminated entirely via `✕`) similarly removes the assignment if present, compacts (Auto) / leaves null (Fixed), collapses empty pages.

## 5. Backwards-compat: `layout.json` migration

Existing `layout.json` files have:
```json
{ "mode": "auto", "assignments": [] }
```
or for Fixed mode:
```json
{ "mode": "fixed_2x2", "assignments": [null, "id-a", null, "id-b"] }
```

Plan 8 shape adds `current_page`:
```json
{ "mode": "auto", "assignments": [], "current_page": 0 }
```

Serde's `#[serde(default)]` on `current_page` handles the upgrade — old JSON files load with `current_page = 0`. No explicit migration code needed.

For existing Auto mode users with multiple sessions: their `assignments` is currently empty (Plan 6 ignored it for Auto). On first hydrate post-Plan-8:
1. `assignments` is empty
2. `hydrateFromBackend` adds each session via `addSession` → `layout.onSessionAdded` → fills assignments in spawn order
3. Sessions land at indices 0, 1, 2, ... in spawn order. First page fills, then second.
4. `currentPage` defaults to 0; user sees page 1.

This is correct cold-start behavior; no special migration needed.

## 6. Testing strategy

**Cargo (Rust)**

- `settings.rs::tests`: extend `save_then_load_round_trips` to include `default_auto_grid: "2x2"` and verify it round-trips. Add `default_when_missing` assertion that default is `"3x3"`.
- `layout_state.rs::tests`: extend `save_then_load_round_trips_fixed_with_assignments` to set `current_page: 2` and verify. Add `default_when_missing` assertion that `current_page` defaults to 0.
- `tests/settings_pipeline.rs`: round-trip including new field.
- `tests/layout_pipeline.rs`: round-trip including current_page.

**E2e specs (new)**

- `pagination-auto.e2e.ts` — Auto mode with default 3×3 cap. Spawn 10 sessions: asserts pages = 2, page 1 has 9 panes, page 2 has 1, currentPage = 1 after the 10th spawn (auto-jump). Click `‹` → page 0; assert page indicator overlay appears (asserts `.page-indicator` element appears + disappears).
- `pagination-fixed.e2e.ts` — Fixed 2×2. Spawn 6 sessions: asserts pages = 2, page 1 = 4 sessions, page 2 = 2 sessions. Remove (`−`) the only session on page 2 → asserts pages = 1 after empty-page collapse.
- `remove-from-grid.e2e.ts` — Spawn 2 sessions. Hover a pane, click `−`. Pane disappears from grid. Sidebar row dims. Click sidebar row → pane reappears. Verify session never went to "closed" state (still alive, PTY still running).
- `pane-stability.e2e.ts` — Spawn 2 sessions in a deterministic order. Drive a hook event on session B (changes `lastEventAtMs`). Assert pane positions did NOT swap (the layout module does not sort by activity). `session-row` order in sidebar may swap (sidebar still uses recent-first sort) — this is intentional and asserted as the difference.
- `auto-grid-cap-setting.e2e.ts` — Open Settings, change Default Auto grid to `2x2`. Save. Spawn 6 sessions. Assert pages = 2 (4 + 2) instead of 1 (which would have been the case with the 3×3 default).

Existing e2e specs that touch the layout (`layout-auto`, `layout-fixed`, `pane-focus`, `spawn-multi`) need re-verification: assertions about pane class progression must stay consistent. `layout-auto.e2e.ts` specifically asserts `1 → grid-1x1, 2 → grid-1x2, 3 → grid-2x2, 4 → grid-2x2` — these still hold post-Plan-8 since 4 sessions all fit page 1 and the page's grid class follows existing logic.

## 7. Risks

- **Pane DOM detachment churn.** When user removes a session from the grid in Auto mode, the pane is detached but `entry.paneEl` is kept. xterm canvases continue to render to a detached element if state changes flow in. Re-attaching on `showSessionInGrid` runs `fit.fit()` to restore correct dimensions — same code path as Plan 6 reconcile already uses. Risk: xterm's WebGL renderer may behave oddly while detached. Mitigation: covered by `pane-stability.e2e.ts` asserting xterm content survives a remove + re-show round trip.
- **Settings change while in Auto mode.** Re-paging mid-use shifts sessions across pages. UX-wise this might surprise a user who hadn't realized the cap was about to change. Mitigation: page indicator flashes, Settings modal's helper text spells out the effect.
- **`refreshSidebarHiddenState` runs on every layout change.** O(rows) per rerender. With ≤50 sessions this is fine. If a future plan introduces hundreds of sessions, batch the class updates. Not a concern for v1.
- **Page chevron click steals focus from xterm.** The chevron is a `<button>` so a click would focus it, taking input away from the active xterm. Mitigation: add `mousedown` handler with `e.preventDefault()` to suppress the focus change, OR wrap the button click with a `focusPane(focusedSession())` re-focus call after the page change.

## 8. Deliverables

| Pass | Tasks | Estimated time |
|---|---|---|
| Backend additions | Settings field + LayoutState field + serde defaults + cargo tests | ~2 hr |
| Layout module core | Pagination state model + slotsPerPage / pageCount / pageOfSlot helpers + assignments-as-flat-array refactor | ~3 hr |
| Auto / Fixed render | renderAuto / renderFixed per-page, autoGridClassForPage with cap, reconcile changes | ~3 hr |
| Add / remove / show | onSessionAdded / removeSessionFromGrid / showSessionInGrid + collapseEmptyPages | ~2 hr |
| Page nav UI | Chevrons + indicator overlay + index.html wrapper + CSS | ~2 hr |
| Sidebar dimming | refreshSidebarHiddenState wired through layout.rerender + sidebar.ts integration + CSS | ~1 hr |
| Hover `−` button | attachRemoveButton + CSS + wired into reconcile paths | ~1 hr |
| Settings modal | Default Auto grid dropdown + save handler updates | ~1 hr |
| E2e specs | 5 new specs (pagination-auto / pagination-fixed / remove-from-grid / pane-stability / auto-grid-cap-setting) | ~3 hr |
| Pre-flight + smoke + merge | cargo test, tsc, tauri build, full e2e, manual smoke, merge | ~2 hr |

**Total: ~20 hr ≈ 2.5 days.** Comparable to Plan 6 in scope.

**Branch:** `feat/plan-8-pagination` → no-ff merge into master per the established Plan 4-7 pattern.

## 9. Success criteria

- `getAllSessions()` returns sessions in stable order (no `lastEventAtMs` sort affecting layout).
- Hover any pane → `−` button appears top-right; click removes session from grid; session row dims in sidebar.
- Click dimmed sidebar row → session reappears in grid; page auto-jumps if it landed on another page; indicator overlay flashes.
- Auto mode with default `3x3` cap: 10th session spawns on page 2; chevrons appear; navigation works.
- Settings modal lets user pick `1x2` / `2x2` / `3x3` for Default Auto grid; setting persists; saving while in Auto mode re-pages immediately.
- Empty pages collapse on remove; trailing nulls trim; `currentPage` clamps if its page disappeared.
- `layout.json` round-trips `current_page` correctly.
- `cargo test --workspace` passes (53 → ~57 with the new tests).
- E2e suite: 20 → 25 specs, all pass.
- `tsc --noEmit` clean. `tauri build --debug --no-bundle --features test-utils` clean.
- Manual smoke (re-using Plan 6's checklist + the new pagination/remove behaviors) — all PASS.
