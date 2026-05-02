import { spawn, ChildProcess } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let tauriDriver: ChildProcess | null = null;

export const config: WebdriverIO.Config = {
  runner: "local",
  specs: ["./specs/**/*.e2e.ts"],
  maxInstances: 1,
  capabilities: [
    {
      "browserName": "wry",
      "tauri:options": {
        application: path.resolve(
          __dirname,
          "..",
          "src-tauri",
          "target",
          "debug",
          "claude-multiplex.exe",
        ),
      },
      "wdio:tsConfigPath": path.resolve(__dirname, "tsconfig.json"),
    } as unknown as WebdriverIO.Capabilities,
  ],
  logLevel: "info",
  bail: 0,
  baseUrl: "http://localhost",
  waitforTimeout: 10000,
  connectionRetryTimeout: 60000,
  connectionRetryCount: 3,
  hostname: "localhost",
  port: 4444,
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: {
    ui: "bdd",
    timeout: 60000,
  },

  onPrepare: async () => {
    const exe = path.resolve(
      __dirname,
      "..",
      "src-tauri",
      "target",
      "debug",
      "claude-multiplex.exe",
    );
    if (!fs.existsSync(exe)) {
      throw new Error(
        `App binary not found at ${exe}. Run \`npm run build && cd src-tauri && cargo build\` ` +
        `from claude-multiplex/ first to produce a debug build.`,
      );
    }

    // tauri-driver acts as a WebDriver intermediary in front of the native driver
    // (MSEdgeDriver for Windows / WebView2). If MSEdgeDriver is not on PATH, pass
    // its absolute path via --native-driver.  The TAURI_DRIVER_NATIVE flag env var
    // can override at runtime:
    //   TAURI_DRIVER_NATIVE=C:\path\to\msedgedriver.exe npm run e2e
    const nativeDriverArgs: string[] = [];
    const nativeDriverEnv = process.env["TAURI_DRIVER_NATIVE"];
    if (nativeDriverEnv) {
      nativeDriverArgs.push("--native-driver", nativeDriverEnv);
    }

    tauriDriver = spawn(
      "C:\\Users\\jeastaugh\\.cargo\\bin\\tauri-driver.exe",
      nativeDriverArgs,
      {
        stdio: ["ignore", "inherit", "inherit"],
        shell: false,
      },
    );

    if (!tauriDriver.pid) {
      throw new Error(
        "tauri-driver failed to start. Ensure it's installed " +
        "(`cargo install tauri-driver`) and that Microsoft Edge WebDriver " +
        "is on PATH and matches the WebView2 runtime version, or set " +
        "TAURI_DRIVER_NATIVE=<path-to-msedgedriver.exe>.",
      );
    }

    await wait(2000);
  },

  onComplete: async () => {
    if (tauriDriver && !tauriDriver.killed) {
      tauriDriver.kill();
      await wait(500);
    }
  },
};
