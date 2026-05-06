import { $ } from "@wdio/globals";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import { resetTestState, waitForAppReady, layoutPath } from "../helpers/spawn";

describe("LayoutMode runtime validation on hydrate", () => {
  it("invalid layout.json mode resets to auto", async () => {
    resetTestState();
    // Pre-write a layout.json with a bogus mode (simulating a future-version downgrade).
    fs.mkdirSync(path.dirname(layoutPath()), { recursive: true });
    fs.writeFileSync(layoutPath(), JSON.stringify({ mode: "fixed_5x5", assignments: [] }));

    await waitForAppReady();

    const value = await $("#layout-mode").getValue();
    expect(value).to.equal("auto", "expected hydrate to reset bogus mode to auto");
  });
});
