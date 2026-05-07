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
        // tauri build (workspace) emits to <workspace-root>/target/debug/,
        // not src-tauri/target/debug/ (which is from a direct `cargo build`
        // inside src-tauri/ and points to the devUrl binary).
        application: path.resolve(
          __dirname,
          "..",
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
  // Retry whole spec files once on failure. The about:blank cold-start
  // hang is environmental (tauri-driver/WebView2 flakiness), not a code
  // bug — a fresh session via beforeSession cleanup typically recovers.
  specFileRetries: 1,
  specFileRetriesDelay: 2,
  hostname: "localhost",
  port: 4444,
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: {
    ui: "bdd",
    // Per-test timeout. Must exceed waitForAppReady's 90s cold-start budget
    // plus the actual test's runtime. Set to 180s = 3min.
    timeout: 180000,
  },

  onPrepare: async () => {
    console.log("[wdio] Building self-contained debug binary via tauri build --debug --no-bundle");
    const { execSync } = await import("node:child_process");
    const claudeMultiplexDir = path.resolve(__dirname, "..");
    // On Windows, kill any previously running app instance so cargo can
    // overwrite the binary (Windows locks executables while they run).
    if (os.platform() === "win32") {
      try {
        execSync("taskkill /F /IM claude-multiplex.exe", { stdio: "ignore", shell: "cmd.exe" });
        console.log("[wdio] Killed stale claude-multiplex.exe process");
      } catch {
        // process wasn't running — that's fine
      }

      // WebView2 leaves a Default/LOCK file when killed mid-run. The file
      // blocks WebView2 startup on subsequent runs, hanging the suite.
      // Per-database LOCKs under Default/<dbname>/LOCK are normal LevelDB
      // locks and must NOT be touched.
      const lockPath = path.join(
        process.env["LOCALAPPDATA"] ?? "",
        "com.claudemultiplex.app",
        "EBWebView",
        "Default",
        "LOCK",
      );
      try {
        fs.unlinkSync(lockPath);
        console.log(`[wdio.onPrepare] removed stale WebView2 LOCK: ${lockPath}`);
      } catch (e: unknown) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(`[wdio.onPrepare] LOCK cleanup failed:`, e);
        }
      }
    }

    // On Windows, cargo may not be on the PATH inherited by cmd.exe.
    // Augment PATH to include the standard cargo bin directory so that
    // `npm run tauri build` can find `cargo`.
    const cargoBin = path.join(os.homedir(), ".cargo", "bin");
    const augmentedEnv = {
      ...process.env,
      PATH: [cargoBin, process.env["PATH"] ?? ""].filter(Boolean).join(path.delimiter),
      // Plan 10: enables window.__cmxTest namespace for e2e specs.
      VITE_CMX_TEST_API: "1",
    };

    try {
      execSync("npm run tauri build -- --debug --no-bundle --features test-utils", {
        cwd: claudeMultiplexDir,
        stdio: "inherit",
        shell: os.platform() === "win32" ? "cmd.exe" : "/bin/sh",
        env: augmentedEnv,
      });
    } catch (e) {
      throw new Error(`tauri build failed: ${e}`);
    }

    const exe = path.resolve(
      __dirname,
      "..",
      "target",
      "debug",
      "claude-multiplex.exe",
    );
    if (!fs.existsSync(exe)) {
      throw new Error(`App binary not found at ${exe} after tauri build`);
    }
    console.log(`[wdio] Built binary at ${exe}`);

    console.log("[wdio] Spawning tauri-driver");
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
        // Pass augmented PATH so tauri-driver can find msedgedriver.exe
        // (on Windows it lives in ~/.cargo/bin alongside tauri-driver itself).
        env: augmentedEnv,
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

  /**
   * Per-spec cleanup: kill any stale app process, drop the WebView2 LOCK,
   * and clear LOCALAPPDATA/ClaudeMultiplex state files. Without this, specs
   * leak state to each other (sessions persist, LOCK contention causes
   * about:blank navigation hangs > 45s).
   */
  beforeSession: async () => {
    if (os.platform() !== "win32") return;
    const { execSync } = await import("node:child_process");
    // Kill any stale app process. Job Object should reap descendants, but in
    // case it doesn't (e.g. process-tree-kill spec leaves orphan cmd.exe
    // children), we accept those — they'll cycle out via OS over the next
    // few seconds and don't conflict with the WebView2 launch.
    try {
      execSync("taskkill /F /IM claude-multiplex.exe", { stdio: "ignore", shell: "cmd.exe" });
    } catch {
      // process wasn't running — fine
    }
    const localAppData = process.env["LOCALAPPDATA"] ?? "";
    // Plan 7 B1 Fix 1: rmtree the entire EBWebView profile dir per session.
    // The shared profile accumulates state between specs even after LOCK cleanup;
    // a wiped profile dir forces WebView2 to re-init from scratch.
    const ebDir = path.join(localAppData, "com.claudemultiplex.app", "EBWebView");
    try {
      if (fs.existsSync(ebDir)) {
        fs.rmSync(ebDir, { recursive: true, force: true });
      }
    } catch (e) {
      console.warn("[wdio.beforeSession] EBWebView rmtree failed:", e);
    }
    // Clean ClaudeMultiplex state — settings.json, layout.json, sessions/*.json,
    // runtime.json. Specs that need specific state (e.g. cmd.exe defaults) write
    // settings.json AFTER the session starts; spawn_pty re-reads on every spawn.
    const cmDir = path.join(localAppData, "ClaudeMultiplex");
    try { fs.unlinkSync(path.join(cmDir, "settings.json")); } catch { /* ignore */ }
    try { fs.unlinkSync(path.join(cmDir, "layout.json")); } catch { /* ignore */ }
    const sessionsDir = path.join(cmDir, "sessions");
    try {
      if (fs.existsSync(sessionsDir)) {
        for (const name of fs.readdirSync(sessionsDir)) {
          if (name.endsWith(".json")) {
            try { fs.unlinkSync(path.join(sessionsDir, name)); } catch { /* ignore */ }
          }
        }
      }
    } catch { /* ignore */ }
    // Settle so the OS releases handles before tauri-driver launches the new
    // session. Empirically 300ms is too short on a busy machine — bump to 1.5s.
    await wait(1500);
  },

  onComplete: async () => {
    if (tauriDriver && !tauriDriver.killed) {
      tauriDriver.kill();
      await wait(500);
    }
  },
};
