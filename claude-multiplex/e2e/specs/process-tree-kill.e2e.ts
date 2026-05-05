import { $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { execSync } from "node:child_process";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession, closeActiveSessionRow } from "../helpers/spawn";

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

describe("Job Object kills entire process tree on row close", () => {
  it("descendant cmd.exe processes are gone after row × close", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: [
        "/c",
        "start", "/b",
        "cmd", "/c", "ping -n 120 -w 1000 127.0.0.1",
        "&",
        "ping", "-n", "120", "-w", "1000", "127.0.0.1",
      ],
    });

    await waitForAppReady();

    const baseline = countCmdProcesses();

    // Spawn cmd that has a grandchild via `start /b` (detached cmd.exe whose tree
    // only Job Objects can kill).
    await spawnSession("C:\\Windows");

    // Wait for the row to appear and give the children time to start.
    await $(".session-row").waitForExist({ timeout: 10000 });
    await wait(2000);

    // After spawn, expect at least 1 new cmd.exe descendant.
    const afterSpawn = countCmdProcesses();
    expect(afterSpawn).to.be.greaterThan(
      baseline,
      `expected new cmd.exe descendants after spawn, baseline=${baseline} after=${afterSpawn}`,
    );

    // Click the per-row × close (Plan 6 replacement for #kill).
    // JobHandle.terminate() should kill the entire tree.
    await closeActiveSessionRow();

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
