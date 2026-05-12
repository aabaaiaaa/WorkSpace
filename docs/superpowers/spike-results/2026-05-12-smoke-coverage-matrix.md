# Smoke Coverage Matrix — replacing 64 specs with 2 coordinated smokes

Date: 2026-05-12

## Scope

This matrix audits whether the two coordinated smoke specs cover every assertion that the 64 individual specs currently assert.

- **smoke-1** = `claude-multiplex/e2e/specs/app-smoke.e2e.ts` — happy path (13 phases)
- **smoke-2** = `claude-multiplex/e2e/specs/app-smoke-edge.e2e.ts` — edge/error paths (9 phases)

Coverage values:
- `FULL` — every assertion the spec makes is matched by an assertion in the cited smoke phase
- `PARTIAL` — some assertions are matched, others aren't (Notes column lists the gap)
- `NONE` — no smoke phase asserts the behavior

## Matrix

| # | Spec | Core assertions | Smoke phase(s) | Coverage | Notes |
|---|------|-----------------|----------------|----------|-------|
| 1 | auto-grid-cap-setting | After saving Settings auto-grid=2x2 + spawning 6 sessions: #panes class contains grid-1x2 (page 2 has 2 sessions, last-page scaling); 2 visible panes; prev chevron not hidden; sidebar has 6 rows | smoke-2 P7 | PARTIAL | smoke-2 P7 asserts at-least-one chevron visible with 5 sessions but never checks the last-page scaling grid class (grid-1x2), never confirms current-page pane count matches the last-page session count, and uses 5 not 6 sessions so doesn't exercise the page-1/page-2 split + auto-jump |
| 2 | close-session | Spawning 2 sessions, clicking ✕ on row A removes row A from DOM (waitUntil), row B still exists | smoke-1 P13 | PARTIAL | smoke-1 P13 asserts row count decreases by clicking ✕ on the first row, but only checks the overall count — does not assert the *specific* clicked row was removed while another row survived (close-session's whole point is per-row targeting) |
| 3 | effort-spawn-arg | Two `it`s: (a) default_effort='high' → spawn args include --effort high; (b) default_effort='' → spawn args do not include --effort | None | NONE | smoke-1 P5 asserts --model is in args but never asserts presence/absence of --effort. Both the present-when-set and absent-when-empty branches are uncovered |
| 4 | hidden-resumable-row-distinct | Resumable row opacity vs. hidden-from-grid+resumable row opacity differs by at least 0.2 (visual distinguishability) | None | NONE | Neither smoke measures CSS opacity values on rows. smoke-2 P5 and smoke-1 P8/P12 cover state transitions but not the opacity-delta visual regression |
| 5 | hidden-sessions-persist | Hide via −, refresh, after reload: pane count remains 1 (hidden session stays out of grid), row has hidden-from-grid class | smoke-1 P8 | PARTIAL | smoke-1 P8 covers the hide + class assertion in a single session (no reload). Persistence across refresh — the actual regression this guards — is not exercised; smoke-1 P12 reloads but only to test resumable, not hidden-from-grid persistence |
| 6 | hook-state-change | POST SessionStart + UserPromptSubmit + Notification (status 200 each) → row dot becomes state-attention; log file exists under %LOCALAPPDATA%\ClaudeMultiplex\logs | smoke-2 P5 | PARTIAL | smoke-2 P5 covers status 200, state-attention dot, tray badge, notification recorder. The tracing-log-file-on-disk check is not in smoke-2 (it asserts the recorder log instead) |
| 7 | hooks-conditional-label | Settings Install → label has .hidden; Uninstall → label loses .hidden; Re-install → label has .hidden again | smoke-2 P8 | FULL |  |
| 8 | hydrate-renders-panes | Spawn 2 sessions, browser.refresh, after reload: 2 panes present in #panes | smoke-1 P12 | FULL | smoke-1 P12 reloads after reset_session_state_for_test and asserts 2 rows + resumable pane exists; the "panes render at all after reload" guarantee is covered |
| 9 | layout-auto | Auto mode grid class progression: 1 session → grid-1x1, 2 → grid-1x2, 3 → grid-2x2, 4 → grid-2x2 | None | NONE | smoke-1 P5/P6 spawn 2 sessions but never assert the #panes grid class. smoke-1 P7 switches mode to fixed_2x2 but uses Auto only as a starting state, not asserting progressive grid class growth |
| 10 | layout-fixed | Fixed 2x2 mode + 4 sessions: 4 panes, 0 empty; 5th spawn auto-jumps to page 2 → 4 panes, 1 live + 3 empty, 5 sidebar rows | None | NONE | smoke-1 P7 sets fixed_2x2 and checks the class but doesn't spawn 4+ sessions in fixed mode; smoke-2 P7 uses auto mode for pagination. The Fixed mode empty-slot fill + page-2 behavior is uncovered |
| 11 | layout-mode-switch-keeps-panes | Spawn 3 sessions in Auto, switch to Fixed 2x2: total 4 panes, 3 live (no resumable, no empty) | smoke-1 P7 | PARTIAL | smoke-1 P7 confirms grid-2x2 class appears after Auto→fixed_2x2, but doesn't check live-pane count post-switch (the regression this test prevents was a switch that emptied the grid) |
| 12 | layout-mode-validator | Pre-write bogus mode "fixed_5x5" to layout.json → after reload #layout-mode value is "auto" | smoke-2 P9 | FULL |  |
| 13 | layout-persistence | Set fixed_2x2 → layout.json mode=fixed_2x2 on disk; reload → #layout-mode value still fixed_2x2 | None | NONE | smoke-1 P7 switches to fixed_2x2 and back to auto in-session but never reloads to verify persistence; smoke-2 P9 reloads but only with a bogus value, not a valid persisted one |
| 14 | lifecycle | Spawn → row exists; click ✕ → within ~1s row has .fading class; within ~3s more row is removed from DOM; orphan tasklist check confirms no orphan cmd.exe with "ping 60" matching | smoke-1 P13 | PARTIAL | smoke-1 P13 verifies count decreases after ✕ with a 3.5s wait but doesn't assert the intermediate .fading class state, and doesn't verify process tree was killed (no tasklist check) |
| 15 | list-sessions-rehydrate | Spawn 2 sessions, browser.refresh: 2 rows present, ids match before/after, row name text matches /^(Windows|System32)$/ (cwd basename) | smoke-1 P12 | PARTIAL | smoke-1 P12 confirms 2 rows hydrate after cold-start (with resumable assertion). But: (a) ids before/after match assertion missing, (b) row name == cwd basename assertion missing — the latter guards SessionRecord.name returning basename instead of session_id slice |
| 16 | new-session-modal | Open #sessions-new-session, fill cwd, expand Advanced, fill extra-args, click Cancel → modal closes via waitUntil | smoke-1 P6 | PARTIAL | smoke-1 P6 opens the modal, fills cwd, clicks Primary (spawn). It never tests the Advanced extra-args field, the advanced-toggle, or the Cancel close path |
| 17 | notifications-respects-mode-setting | notify_mode=always: drive SessionStart→UserPromptSubmit→Notification → notificationsLog has entry with title "Claude needs your input"; .repos-toast exists with text matching that string; toast class lacks .toast-error | smoke-2 P5 | PARTIAL | smoke-2 P5 asserts notificationsLog non-empty and tray count, but doesn't assert title equals "Claude needs your input", and doesn't assert the info-toast fallback (.repos-toast without .toast-error) appears alongside the OS notification |
| 18 | page-indicator-flash | Spawn 10 sessions in Auto, click prev chevron: #panes-wrap > .page-indicator exists (indicator is a child of #panes-wrap, not #panes, so it survives #panes rerender) | None | NONE | smoke-2 P7 confirms a chevron is visible with 5 sessions but never clicks one and never asserts the .page-indicator element exists as a child of #panes-wrap |
| 19 | pagination-auto | Spawn 10 in Auto: page 2 has grid-1x1; 1 visible pane; 10 sidebar rows; both chevrons visible; next chevron has .disabled at last page; click prev → grid-3x3, 9 visible panes, prev now disabled | smoke-2 P7 | PARTIAL | smoke-2 P7 only spawns 5 sessions, only asserts at-least-one chevron visible. Does NOT assert: (a) chevron disabled state at boundary pages, (b) clicking prev navigates and changes grid class, (c) page-1 vs page-2 pane counts under Auto mode's cap |
| 20 | pagination-fixed | fixed_2x2 + 6 sessions: 4 panes (2 live + 2 empty on page 2); 6 sidebar rows; remove both live panes via −; page collapses → back on page 1 with 4 live; prev chevron now .hidden | None | NONE | smoke-2 P7 uses auto mode with 5 sessions, not fixed_2x2 with 6. The empty-slot count, removal-collapses-page, and chevron-hides-when-1-page assertions are not made anywhere |
| 21 | pane-focus | Spawn 2; click row[0] → pane[0] has .focused, pane[1] doesn't; row[0] has .active; click row[1] → focus and active flip | None | NONE | smoke-1 P8 clicks a hidden row to restore it but never asserts .focused/.active toggling on the pane/row pair from row clicks. The focus-follows-row-click behavior (Plan 6 C1 fix) is not asserted in either smoke |
| 22 | pane-stability | Spawn 2; record pane order; POST UserPromptSubmit to session B → pane order unchanged | None | NONE | Neither smoke asserts pane positions stay stable across hook events. The "lastEventAtMs reordering bug" regression guard is uncovered |
| 23 | panel-button-disabled-when-missing | Add tmp folder, rmSync, refresh → row has .missing; click row → #repos-new-session remains disabled | smoke-2 P4 | FULL |  |
| 24 | panel-button-disabled-without-selection | Boot: btn disabled; add folder + refresh: still disabled until selection; click header: enabled; remove via −: disabled again | smoke-1 P5, smoke-2 P3 | PARTIAL | smoke-1 P5 asserts btn enabled-after-selection; smoke-2 P3 asserts btn disabled when no selection (after remove). But: the "disabled at fresh boot before any folder added" assertion and the explicit "disabled-after-add but-before-selection" sub-assertion are both missing |
| 25 | persistence-delete-on-close | After spawn, session_id.json exists; click row ✕ → file removed within 8s | None | NONE | smoke-1 P13 closes a row but never checks the persistence directory for file deletion. The disk-cleanup-on-close contract is uncovered |
| 26 | persistence-write | After spawn, session_id.json exists with fields {session_id, cwd="C:\\Windows", cmd="cmd.exe", args=[...]} | None | NONE | smoke-1 P5 records the in-memory _last_spawn_args but never reads the per-session JSON file from disk. The "we actually wrote what we said we'd write" assertion is missing |
| 27 | process-tree-kill | Spawn `cmd /c start /b cmd /c ping... & ping...` (grandchild via start /b); baseline-then-spawn shows cmd count rose; close row → cmd count back at baseline within 3s (Job Object kill) | None | NONE | smoke-1 P13 just verifies row count drops; never spawns a grandchild process tree, never enumerates tasklist, never asserts process tree teardown |
| 28 | refresh-all-shows-feedback | After scan_for_repos seeds a root and Refresh all clicked: .scan-roots-status element exists with non-empty text | None | NONE | Settings Advanced is exercised in smoke-1 P10/P11 and smoke-2 P8 but neither clicks the Refresh-all button or asserts the status banner |
| 29 | remove-btn-on-resumable | After cold-start sim + reload: #panes .pane.resumable exists; pane has .remove-btn child | smoke-1 P12 | PARTIAL | smoke-1 P12 asserts the resumable pane exists and clicks the row (not the −) to restore. It doesn't assert that the resumable pane carries a .remove-btn (this was a regression where attachRemoveButton skipped resumable panes) |
| 30 | remove-from-grid | Spawn 2; click − on pane[0] → 1 pane left, sidebar has 2 rows, removed row has hidden-from-grid; click dimmed row → 2 panes, row no longer dimmed | smoke-1 P8 | FULL | smoke-1 P8 fully mirrors this: hides via − on first pane, asserts 1 pane + hidden-from-grid on row, clicks row, asserts 2 panes + class removed |
| 31 | repos-add-folder | add_folder via Tauri + refreshRepos → 1 repo row, row name equals path.basename(tmp) | smoke-1 P4 | PARTIAL | smoke-1 P4 confirms a repo-row exists and the search filter narrows it, but it doesn't assert the row-name text equals the basename of the added folder (smoke uses C:\Windows seeded by wizard; never checks the row's name text matches "Windows") |
| 32 | repos-kind-reevaluated | add_folder, refresh → .row-icon has class "folder"; mkdirSync .git; refresh → .row-icon has class "git" | None | NONE | Neither smoke creates a folder + checks its icon class, then adds .git + checks the icon flips. The kind-reevaluation on every list_repos is uncovered |
| 33 | repos-missing-on-disk | add_folder tmp, rmSync, refresh → repo-row has .missing class | smoke-2 P4 | FULL | smoke-2 P4 covers the .missing class assertion (and also asserts button-disabled) |
| 34 | repos-open-in-explorer | Click open-explorer-btn on missing-path row → toast appears with .repos-toast, row updates to .missing | None | NONE | smoke-1 P4 asserts the ↗ button exists but never clicks it; smoke-2 has no Explorer-button click path. The "click → toast + refresh-to-missing" feedback is uncovered |
| 35 | repos-open-terminal | Click open-terminal-btn → _last_terminal_spawn_for_test records cmd="cmd.exe", args=[], cwd=tmp | None | NONE | smoke-1 P4 asserts the ⌨ button exists but never clicks it; no smoke asserts the terminal-spawn recorder. The OS-terminal-launch contract is uncovered |
| 36 | repos-prefix-migration | Pre-write repos.json with extended-length \\?\... path, invoke list_repos → on-disk path is rewritten without the \\?\ prefix | None | NONE | Neither smoke pre-writes a dirty repos.json and asserts the migration rewrites it clean. Backwards-compat migration is uncovered |
| 37 | repos-resize-persist | save_panel_state {sidebarWidthPx:320, repoPanelRatio:0.45}, refresh → --cmx-sidebar-width is "320px", --cmx-repos-height matches /^45/ | None | NONE | smoke-1 P9 toggles sidebar collapse but never resizes width or asserts the CSS vars. The panel-state-persist contract is uncovered |
| 38 | repos-scan-discovers-repos | scan_for_repos returns ScanResult.added.length==2 (two .git dirs + ignored node_modules); panel shows 2 rows | None | NONE | Neither smoke calls scan_for_repos and asserts the added-count + node_modules pruning. The scanner's behavior is uncovered |
| 39 | repos-search-filter | Add two folders (alpha, beta), 2 rows; type "alpha" → 1 row; clear → 2 rows | smoke-1 P4 | PARTIAL | smoke-1 P4 types "Windows" and asserts >0 rows, then clears. It doesn't assert the filter NARROWS (i.e. 2→1 with the filter active); the "filter is actually filtering, not just leaving everything" check is missing |
| 40 | repos-search-finds-subfolder | Add folder with sub-dir "uniqsub"; tree starts collapsed (no .dir-row); type "uniqsub" → tree auto-expands, dir-row with name "uniqsub" appears | None | NONE | smoke-1 P4 expands via chevron click, never via search. Auto-expand-on-search-match is uncovered |
| 41 | repos-spawn-from-selection | Add tmp folder, refresh, click row-header to select, click btn → 1 pane, 1 sidebar row | smoke-1 P5 | FULL | smoke-1 P5 covers select+click+spawn → 1 pane + 1 row (and additionally checks spawn args) |
| 42 | repos-subfolder-hover-affordances | Expand parent, two dir-rows; first dir-row has .open-explorer-btn, .open-terminal-btn, no .remove-btn | smoke-1 P4 | FULL | smoke-1 P4 expands sub-folders and asserts ↗ on dir-row, ⌨ on dir-row, no − on dir-row |
| 43 | repos-subfolder-spawn-validates | Expand, click dir-header to select sub-folder, rmSync the sub-dir, click + New Session → toast appears, panes count remains 0 | smoke-2 P4 | PARTIAL | smoke-2 P4 covers missing-on-disk for top-level repo rows (deleting tmp, asserting .missing + button disabled). It does NOT cover the click-time validation path for a sub-folder that was selected before being deleted externally — that path is a separate code branch that triggers a runtime toast rather than the static .missing class |
| 44 | repos-tree-expand | Expand parent: 2 dir-rows (src, tests; README.md ignored); click first dir-header → .selected on dir-row; #repos-new-session enabled | smoke-1 P4 | PARTIAL | smoke-1 P4 expands and asserts >0 dir-rows + hover buttons. It does NOT assert the count is exactly 2 (i.e. files like README.md are filtered), does NOT click a dir-row to select it, and does NOT verify sub-folder selection enables the spawn button |
| 45 | resumable-pane | After cold-start sim + reload: first pane has .resumable class; click pane → pane has .live and not .resumable | smoke-1 P12 | PARTIAL | smoke-1 P12 clicks the resumable ROW (not the pane) to restore and asserts row class no longer "resumable". It does NOT click the resumable PANE itself and does NOT assert the pane class transition resumable → live (which is a separate code path) |
| 46 | row-identity | Spawn 2; capture row[1].data-uniq; click row[0]; row[1].data-uniq is unchanged (proves in-place row update, not full repaint) | None | NONE | Neither smoke checks data-uniq values across state changes. The in-place-update-not-repaint contract for sidebar rows is uncovered |
| 47 | scrollback-rehydrate | Spawn with echo HYDRATE_MARKER + ping; marker appears in live pane; reset_session_state_for_test; refresh → .pane.resumable; click pane to upgrade → marker still in live pane buffer (via get_scrollback) | smoke-2 P6 | PARTIAL | smoke-2 P6 covers EDGE_MARKER appears pre-reset, then reset+refresh, then clicks the sidebar ROW (not the pane) to resume, then verifies marker still in xterm. It does NOT click the resumable PANE for resume (different code path) — both clicking the row vs. pane were independently asserted in the source spec's intent |
| 48 | sessions-button-opens-modal | #sessions-new-session is enabled; clicking it → .modal.new-session-modal exists | smoke-1 P6 | FULL |  |
| 49 | settings-modal | Open #settings; set model="opus"; expand Advanced; set args="--no-color"; Save → modal closes; settings.json contains default_model=opus, default_args=["--no-color"] | smoke-1 P3, smoke-1 P10/P11 | PARTIAL | smoke-1 P3 opens Settings and checks the version footer; smoke-1 P10/P11 expand Advanced for Run-tutorial / Run-wizard. But: NO smoke saves an edited field and verifies it persisted to settings.json (the round-trip via Save → disk). This is the core contract of the Settings modal |
| 50 | sidebar-click-restores-resumable | Resumable pane via cold-start; click − to hide; sanity: pane gone, row .hidden-from-grid; click row → pane returns as .live (not .resumable); row class no longer .hidden-from-grid | smoke-1 P12, smoke-1 P8 | PARTIAL | smoke-1 P12 clicks a resumable ROW and asserts row no longer resumable; smoke-1 P8 hides a LIVE pane and restores via row click. Neither smoke combines hide-resumable-pane + click-row-to-restore-as-live in one flow. Bug 6 (resume + showSessionInGrid) is not directly guarded |
| 51 | sidebar-collapse-persists | Sidebar starts not collapsed; click toggle → collapsed; refresh → still collapsed | smoke-1 P9 | PARTIAL | smoke-1 P9 covers the in-session collapse-and-restore (toggle twice). It does NOT reload between toggle and restore, so the persistence-across-reload contract is not asserted |
| 52 | spawn-error-toast | bogus default_cmd; click + New Session from repo panel → .repos-toast.toast-error exists with text matching /Spawn failed/i | smoke-2 P2 | FULL | smoke-2 P2 fully mirrors this (bogus cmd → toast with Spawn-failed text + .toast-error class) |
| 53 | spawn-multi | Two `it`s: (a) Spawn 2 sessions → 2 rows, #panes class includes grid-1x2, 2 panes; (b) Click inactive row → .active on row, .focused on corresponding pane | smoke-1 P6, smoke-1 P8 | PARTIAL | smoke-1 P6 covers 2 rows + 2 panes (but NOT the grid-1x2 class assertion). The "click inactive row → .active + .focused" check is not in any smoke; smoke-1 P8's row-click is for restore-from-hidden, not active-state tracking |
| 54 | test-api-refresh-repos | window.__cmxTest.refreshRepos function is installed; add_folder + refreshRepos → 1 row appears without browser.refresh | smoke-1 P4 | PARTIAL | smoke-1 P4 uses refreshReposPanel implicitly but doesn't assert the existence of window.__cmxTest.refreshRepos. The test-only API installation contract is uncovered |
| 55 | transition-arms | Spawn; POST SessionStart → UserPromptSubmit → Stop (drives to Waiting); POST Notification → dot becomes .state-attention | smoke-2 P5 | PARTIAL | smoke-2 P5 drives SessionStart → UserPromptSubmit → Notification (Processing path, not Waiting path). The (Waiting, Notification) → Attention specific transition arm is a separate state-machine edge and is NOT covered |
| 56 | tray-badge-updates-on-attention | Spawn 2; POST SessionStart+UserPromptSubmit+Notification on each → _last_attention_count_for_test returns 2 | smoke-2 P5 | PARTIAL | smoke-2 P5 asserts tray count == 1 for ONE session in attention. The COUNT (multiple sessions → count rises to 2) — the actual aggregation behavior the tray-badge spec guards — is not asserted |
| 57 | tutorial-flow | wizard_completed=true, tutorial_completed=false: tutorial auto-opens; walk 5 steps with viewport bounds (left/top≥0, right/bottom≤vw/vh at each); after Finish: tooltip gone, tutorial_completed=true | smoke-1 P2 | FULL | smoke-1 P2 covers all 5 steps with viewport bounds + tutorial_completed flag |
| 58 | wizard-applies-settings | Walk to step 4, set notify mode to "always", get_settings → notify_mode=="always" | smoke-1 P1 | FULL | smoke-1 P1 step 4 sets model + auto-grid + notify_mode and reads settings.json directly to confirm all three persisted |
| 59 | wizard-blocks-without-claude | Force not-found, step 1 → 2, status shows ❌, Next has disabled attribute, .wizard-recheck displayed | smoke-2 P1 | FULL |  |
| 60 | wizard-completion-persists | Force-found, walk 6 steps to Finish; wizard closes; wizard_completed=true; refresh → wizard does not reopen | smoke-1 P1, smoke-2 P1 | PARTIAL | smoke-1 P1 completes wizard and asserts wizard_completed=true + modal closes. The "after Finish, refresh and verify wizard does NOT reopen" assertion (the actual "completion persists across launches" contract) is not asserted in either smoke |
| 61 | wizard-detects-claude-cli | Step 1 → 2 (auto-detect, not forced); status shows ✅ or ❌; Next disabled state matches the detection result | smoke-1 P1, smoke-2 P1 | PARTIAL | smoke-1 P1 forces found=true and asserts ✅; smoke-2 P1 forces found=false and asserts ❌. The natural/auto detection (with no force override) path is not exercised — only the forced-override branches |
| 62 | wizard-first-launch-shows | Fresh state with wizard_completed=false → .wizard-modal exists | smoke-1 P1, smoke-2 P1 | FULL | Both smokes start with wizard_completed=false and call waitForWizardOpen; modal-exists is implicit in subsequent step-counter assertions |
| 63 | wizard-from-settings | Complete wizard; open Settings → expand Advanced → click #run-wizard-btn → .wizard-modal exists again | smoke-1 P11 | FULL |  |
| 64 | wizard-installs-hooks | Force-found, step 1 → 2; .wizard-install-hooks isSelected (default true); click Next; hooks_health returns not "missing" (healthy or drifted accepted) | smoke-1 P1 | PARTIAL | smoke-1 P1 asserts checkbox default is true and clicks Next (which runs install_hooks via onAdvance). It does NOT assert hooks_health after the install runs — only that the wizard advanced. The "install actually wrote hook files to disk" contract is verified separately in smoke-2 P8 (install/uninstall round-trip), but not as a direct post-wizard-step-2 assertion |

## Gap Summary

### Layout gaps (4 specs)

- **layout-auto** (NONE) — Auto-mode grid class progression 1→2→3→4 (grid-1x1, grid-1x2, grid-2x2, grid-2x2) is uncovered. Neither smoke spawns multiple sessions and asserts the #panes class flips at each count.
- **layout-fixed** (NONE) — Fixed mode empty-slot fill + page-2 jump after 5th spawn is uncovered. smoke-1 P7 sets fixed_2x2 but with only 2 sessions.
- **layout-persistence** (NONE) — fixed_2x2 → reload → fixed_2x2 round-trip not asserted. smoke-2 P9 reloads only with a bogus value.
- **layout-mode-switch-keeps-panes** (PARTIAL) — smoke-1 P7 asserts grid class flips, but not live-pane count post-switch (the regression was an empty grid after switch).

### Pagination gaps (3 specs)

- **pagination-auto** (PARTIAL) — chevron disabled-at-boundary, click-prev-changes-class, exact pane counts under cap are not asserted in smoke-2 P7 (which only checks at-least-one chevron visible).
- **pagination-fixed** (NONE) — fixed_2x2 + 6 sessions + remove-collapses-page + chevron-hides-when-1-page is entirely uncovered.
- **page-indicator-flash** (NONE) — page-indicator-as-child-of-#panes-wrap (so it survives #panes rerender) is not asserted.
- **auto-grid-cap-setting** (PARTIAL) — last-page scaling grid class (grid-1x2) and exact current-page pane count under 2x2 cap not asserted in smoke-2 P7.

### Persistence / process gaps (4 specs)

- **persistence-write** (NONE) — session_id.json contents on disk (cwd, cmd, args fields) not asserted.
- **persistence-delete-on-close** (NONE) — session_id.json removal after row ✕ not asserted.
- **process-tree-kill** (NONE) — Job Object termination of child cmd.exe processes via tasklist baseline-comparison not asserted.
- **lifecycle** (PARTIAL) — intermediate .fading class state during the 3s removal window not asserted; orphan-process tasklist check missing.

### Hook lifecycle gaps (4 specs)

- **hook-state-change** (PARTIAL) — tracing log file existence under %LOCALAPPDATA% not asserted in smoke-2 P5.
- **transition-arms** (PARTIAL) — (Waiting, Notification) → Attention specific edge: smoke-2 P5 drives through Processing, not through Waiting.
- **tray-badge-updates-on-attention** (PARTIAL) — multi-session attention COUNT aggregation (count==2 with 2 sessions in attention) — smoke-2 P5 only verifies count==1.
- **notifications-respects-mode-setting** (PARTIAL) — notification TITLE text "Claude needs your input" not asserted; in-app .repos-toast fallback (without .toast-error) not asserted.

### Repos panel gaps (10 specs)

- **repos-kind-reevaluated** (NONE) — icon class flips folder → git after .git mkdir + refresh, not asserted.
- **repos-open-in-explorer** (NONE) — click ↗ on missing path → toast + row-becomes-missing flow not exercised (smoke-1 P4 only confirms button exists).
- **repos-open-terminal** (NONE) — click ⌨ → terminal-spawn recorder asserted (cmd, args=[], cwd) not exercised.
- **repos-prefix-migration** (NONE) — \\?\-prefix in repos.json rewritten clean on load, not asserted.
- **repos-resize-persist** (NONE) — sidebarWidthPx + repoPanelRatio CSS vars after save_panel_state + reload, not asserted.
- **repos-scan-discovers-repos** (NONE) — scan_for_repos discovers 2 .git, prunes node_modules, not asserted.
- **repos-search-finds-subfolder** (NONE) — search auto-expands matched parent and reveals sub-folder, not asserted.
- **repos-search-filter** (PARTIAL) — smoke-1 P4 asserts >0 rows on filter; doesn't assert the filter actually narrows 2→1.
- **repos-add-folder** (PARTIAL) — row-name == path.basename(folder) not asserted in smoke-1 P4.
- **repos-tree-expand** (PARTIAL) — exact dir-row count (files filtered out) not asserted; click-dir-to-select doesn't enable button is asserted weakly.
- **repos-subfolder-spawn-validates** (PARTIAL) — click-time exists validation for selected sub-folder that vanishes between select and spawn (different code path from static .missing class checked in smoke-2 P4).

### Sidebar / row gaps (6 specs)

- **row-identity** (NONE) — data-uniq stability across state changes (in-place update vs. full repaint) not asserted.
- **pane-focus** (NONE) — row-click → .active on row + .focused on pane toggle pair not asserted.
- **pane-stability** (NONE) — pane positions unchanged after hook event on a different session not asserted.
- **close-session** (PARTIAL) — per-row targeting (only the clicked row removed, others survive) not asserted; smoke-1 P13 only checks aggregate count drops.
- **list-sessions-rehydrate** (PARTIAL) — ids before/after reload match and row name == basename not asserted in smoke-1 P12.
- **sidebar-collapse-persists** (PARTIAL) — across-reload persistence not asserted (smoke-1 P9 only toggles in-session).
- **hidden-sessions-persist** (PARTIAL) — across-reload persistence for hidden-from-grid not asserted.

### Resumable / scrollback gaps (4 specs)

- **resumable-pane** (PARTIAL) — clicking the resumable PANE (not the row) to upgrade is a separate code path; smoke-1 P12 uses the row click.
- **scrollback-rehydrate** (PARTIAL) — same — smoke-2 P6 clicks the row to resume; clicking the resumable pane (different code path) is not asserted.
- **sidebar-click-restores-resumable** (PARTIAL) — hide-a-RESUMABLE-pane via − then click-row-to-restore as live (Plan 8 bug 6) is not directly exercised; smoke-1 P8 hides a LIVE pane.
- **remove-btn-on-resumable** (PARTIAL) — the .remove-btn presence on resumable panes (attachRemoveButton not skipping them) not asserted.
- **hidden-resumable-row-distinct** (NONE) — opacity-delta ≥0.2 between resumable and hidden-from-grid+resumable not asserted (visual regression).

### Settings / modal / wizard gaps (5 specs)

- **settings-modal** (PARTIAL) — round-trip Save → settings.json (default_model, default_args) not asserted. Smoke opens Settings but never saves edits.
- **new-session-modal** (PARTIAL) — Advanced/extra-args field and Cancel close path not asserted (smoke-1 P6 uses Primary/spawn).
- **wizard-completion-persists** (PARTIAL) — refresh-after-Finish + wizard-does-not-reopen not asserted.
- **wizard-detects-claude-cli** (PARTIAL) — natural (non-forced) detection not exercised; both smokes use forced overrides.
- **wizard-installs-hooks** (PARTIAL) — hooks_health post-install assertion not made directly after step 2; only inferred via smoke-2 P8 round-trip.
- **effort-spawn-arg** (NONE) — both --effort=high present and empty=>absent branches not asserted in smoke-1 P5.
- **refresh-all-shows-feedback** (NONE) — Settings → Refresh-all status banner with non-empty text not asserted.

## Coverage tally

- **FULL**: 15 specs
- **PARTIAL**: 30 specs
- **NONE**: 19 specs
- **Total**: 64 specs
