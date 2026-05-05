import { browser, $, $$ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("list_sessions hydration after WebView reload", () => {
  it("rebuilds the sidebar from list_sessions on reload", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "120", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    // Spawn two sessions.
    await spawnSession("C:\\Windows");
    await wait(500);
    await spawnSession("C:\\Windows\\System32");
    await wait(500);

    // Capture session_ids before reload.
    const rowsBefore = await $$(".session-row");
    expect(rowsBefore.length).to.equal(2);
    const idsBefore: string[] = [];
    for (const r of rowsBefore) {
      idsBefore.push((await r.getAttribute("data-session-id")) ?? "");
    }

    // Reload the WebView. The Rust backend stays alive; the JS context resets.
    await browser.refresh();
    await wait(2000);

    // After reload, the sidebar should be repopulated from list_sessions.
    const rowsAfter = await $$(".session-row");
    expect(rowsAfter.length).to.equal(2, "expected 2 rows after reload");

    const idsAfter: string[] = [];
    for (const r of rowsAfter) {
      idsAfter.push((await r.getAttribute("data-session-id")) ?? "");
    }

    expect(idsAfter.sort()).to.deep.equal(idsBefore.sort());

    // Plan 4: list_sessions returns SessionRecord.name (cwd basename), not the
    // 8-char session_id slice. Verify the row text matches the cwd basename.
    for (const row of rowsAfter) {
      const id = (await row.getAttribute("data-session-id")) ?? "";
      const nameEl = await row.$(".row-name");
      const text = await nameEl.getText();
      // We spawned with cwds C:\Windows and C:\Windows\System32 — basenames are
      // "Windows" and "System32".
      expect(text).to.match(/^(Windows|System32)$/, `row ${id} name was "${text}"`);
    }
  });
});
