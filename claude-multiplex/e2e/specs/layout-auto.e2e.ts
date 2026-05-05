import { $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import { resetTestState, writeTestSettings, waitForAppReady, spawnSession } from "../helpers/spawn";

describe("Auto layout grows with session count", () => {
  it("1 → grid-1x1, 2 → grid-1x2, 3 → grid-2x2, 4 → grid-2x2", async () => {
    resetTestState();
    writeTestSettings({
      cmd: "cmd.exe",
      defaultArgs: ["/c", "ping", "-n", "60", "-w", "1000", "127.0.0.1"],
    });

    await waitForAppReady();

    const panes = await $("#panes");

    await spawnSession("C:\\Windows");
    await wait(500);
    let cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-1x1");

    await spawnSession("C:\\Windows");
    await wait(500);
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-1x2");

    await spawnSession("C:\\Windows");
    await wait(500);
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-2x2");

    await spawnSession("C:\\Windows");
    await wait(500);
    cls = (await panes.getAttribute("class")) ?? "";
    expect(cls).to.include("grid-2x2");
  });
});
