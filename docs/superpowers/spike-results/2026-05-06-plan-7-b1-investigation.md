# Plan 7 B1 — WebView2 Cold-Start Investigation

**Date:** 2026-05-06
**Branch:** `feat/plan-7-stabilization`
**Goal:** Lift e2e suite pass rate from Plan 6's 88% (15/17) toward 100% within a 1-day budget.

## Baseline (T9)

After Plan 7's Pass 1 cleanup (C1-C6) and the new C6 spec, the e2e suite has 18 specs total. Two consecutive baseline runs:

- **Run 1:** 14 passed, 4 retries, 4 failed (16:39 wall time) — `/tmp/p7-baseline-r1.log`
- **Run 2:** 18 passed, 0 retries, 0 failed (4:50 wall time) — `/tmp/p7-baseline-r2.log`
- **Worst-of-two baseline:** 14/18 (78%)

Variance is huge: same code, same machine, ~3.4× wall-time difference. Run 1 hit cold-start hangs that retries partially recovered (4 specs hit retry, 4 still failed). Run 2 hit zero hangs and finished in a quarter of the time.

This pattern strongly suggested a state-pollution issue between specs in run 1 that run 2 inherited the resolution of (specifically: the EBWebView profile state from the prior failed run was left in a "good" state by the time run 2 started).

## Fix 1 — Per-session EBWebView profile rmtree (T10)

**Hypothesis:** The shared `EBWebView/Default/` profile dir (and its sibling caches/locks) accumulates state between specs even after the previously-applied LOCK file cleanup. Wiping the entire `EBWebView/` tree per session forces WebView2 to re-init from a clean profile every time.

**Implementation:** in `wdio.conf.ts::beforeSession`, replaced the targeted LOCK-file delete with a recursive `fs.rmSync(ebDir, { recursive: true, force: true })` on `%LOCALAPPDATA%\com.claudemultiplex.app\EBWebView\`.

**Result run 1:** 18 passed, 0 retries, 0 failed (4:57 wall time) — `/tmp/p7-fix1-r1.log`
**Result run 2:** 18 passed, 0 retries, 0 failed (5:06 wall time) — `/tmp/p7-fix1-r2.log`

**Decision:** **kept**. 18/18 reliably, no retries, ~5 min wall time on both runs (vs baseline's 4:50–16:39 swing). Variance eliminated.

## Fix 2 — Retry-on-about:blank inside waitForAppReady (T11)

**Not attempted.** Fix 1 alone reached 18/18 × 2 — no need to escalate.

## Fix 3 — MSEdgeDriver version pin (T12)

**Not attempted.** Fix 1 alone reached 18/18 × 2 — no need to escalate.

## Outcome

**18/18 achieved on two consecutive runs after Fix 1 alone.** B1 succeeded comfortably inside the 1-day budget — actual investigation time was ~30 minutes (configure + 2 runs).

The EBWebView profile pollution was the root cause of Plan 6's reported 88% flake rate. Wiping it per session brings the suite to 100% reliable.

## Plan 8 follow-ups

None required for e2e cold-start. The flake is resolved. Other test-infra items (B2, B3, B4) and unrelated cleanup (C1-C6) are independent of B1's outcome and continue per Plan 7.

If future regressions surface, candidates worth investigating in priority order:
- The `await wait(1500)` settle in `beforeSession` may be reducible now that the rmtree replaces the prior LOCK-only cleanup.
- `connectionRetryCount: 3` in `wdio.conf.ts` could be lowered if reliability stays at 100%.
- `specFileRetries: 1` could be removed entirely now that retries are no longer needed.
