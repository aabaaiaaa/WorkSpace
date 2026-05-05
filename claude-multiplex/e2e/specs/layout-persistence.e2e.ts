import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { setTimeout as wait } from "node:timers/promises";
import * as fs from "node:fs";
import { resetTestState, waitForAppReady, layoutPath } from "../helpers/spawn";

describe("Layout state persists across reload", () => {
  it("setting Layout 2×2 + reload preserves the mode", async () => {
    resetTestState();
    await waitForAppReady();

    await $("#layout-mode").selectByAttribute("value", "fixed_2x2");
    await wait(500);

    const json = JSON.parse(fs.readFileSync(layoutPath(), "utf8"));
    expect(json.mode).to.equal("fixed_2x2");

    await browser.refresh();
    await waitForAppReady();

    const value = await $("#layout-mode").getValue();
    expect(value).to.equal("fixed_2x2");
  });
});
