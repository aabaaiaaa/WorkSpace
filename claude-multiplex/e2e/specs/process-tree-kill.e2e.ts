import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { execSync } from "node:child_process";

// Count all cmd.exe processes via tasklist. Since `tasklist /v` window-title
// tagging doesn't work reliably for ConPTY children (no real console window)
// and wmic.exe is deprecated/removed on modern Windows, we count delta vs. a
// pre-spawn baseline. The Job Object should restore the count to baseline
// after kill.
function countCmdProcesses(): number {
  const out = execSync('tasklist /fo csv /fi "imagename eq cmd.exe"', { encoding: "utf8" });
  // CSV header is first line; "INFO: No tasks..." appears if zero matches.
  if (out.includes("INFO: No tasks")) return 0;
  return out.split(/\r?\n/).filter(line => line.startsWith('"cmd.exe"')).length;
}

describe("Job Object kills entire process tree on Kill button", () => {
  it("descendant cmd.exe processes are gone after Kill", async () => {
    // Give WebView2 a brief moment before polling getUrl — without this, on
    // some runs the WebView gets stuck reporting about:blank for the entire
    // wait window even though the app is navigating in the background.
    await wait(1500);
    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return !url.startsWith("about:");
      },
      { timeout: 30000, timeoutMsg: "expected page to navigate away from about:blank" },
    );
    await $("#spawn").waitForExist({ timeout: 10000 });

    const baseline = countCmdProcesses();

    // Spawn cmd that has a grandchild — `start /b` launches a detached cmd.exe
    // whose tree only Job Objects can kill. Use ping (not timeout) so children
    // don't bail on non-console stdin.
    await $("#cmd").setValue("cmd.exe");
    await $("#args").setValue('/c start /b cmd /c "ping -n 120 -w 1000 127.0.0.1" & ping -n 120 -w 1000 127.0.0.1');
    await $("#cwd").setValue("C:\\Windows");
    await $("#spawn").click();

    // Wait for the row to appear and give the children time to start.
    await $(".session-row").waitForExist({ timeout: 10000 });
    await wait(2000);

    // After spawn, expect at least 2 new cmd.exe processes (the PTY's child
    // cmd + the start /b grandchild). The Job Object also wraps these.
    const afterSpawn = countCmdProcesses();
    expect(afterSpawn).to.be.greaterThan(
      baseline,
      `expected new cmd.exe descendants after spawn, baseline=${baseline} after=${afterSpawn}`,
    );

    // Kill the session. JobHandle.terminate() should kill the entire tree.
    await $("#kill").click();

    // Wait long enough for kill + Windows process teardown.
    await wait(3000);

    // Process count should be back at baseline (Job Object terminated all
    // descendants). Allow up to baseline+0 — anything more means orphans.
    const afterKill = countCmdProcesses();
    expect(afterKill).to.be.at.most(
      baseline,
      `expected cmd.exe count back at baseline ${baseline} after Job Object kill, got ${afterKill}`,
    );
  });
});
