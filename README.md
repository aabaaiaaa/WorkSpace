# claude-multiplex

A Windows desktop app for running multiple Claude Code sessions side-by-side.

## Download

Latest release: **v0.1.0** (Windows x64)

- [`claude-multiplex-v0.1.0-windows-x64.zip`](dist-release/claude-multiplex-v0.1.0-windows-x64.zip) (~5.5 MB)

## First run

1. Download the `.zip` from the link above.
2. Right-click → **Extract All…** to a folder of your choice (e.g. `C:\Tools\claude-multiplex\`).
3. Double-click `claude-multiplex.exe`.
4. Windows SmartScreen may show a "Windows protected your PC" warning — click **More info → Run anyway**. (We don't code-sign yet; see [Caveats](#caveats).)
5. The setup wizard walks you through:
   - Detecting Claude Code on your `PATH`.
   - Installing hooks so the app can track session state.
   - Adding your first folder to the repos panel.
   - Default model / grid layout / notification preferences.
6. After the wizard, a 5-step tutorial highlights the main UI elements.

## Requirements

- Windows 10 (1809+) or Windows 11.
- WebView2 Runtime (preinstalled on supported Windows versions).
- [Claude Code CLI](https://docs.claude.com/en/docs/claude-code/setup) on `PATH`.

## Features

- Multiple sessions in one window with a configurable grid layout (Auto, 1×2, 2×2, 3×3).
- Per-repo "Open in Explorer" + "Open terminal here" hover buttons (auto-detects Windows Terminal / PowerShell / cmd).
- Session persistence: closing and reopening the app keeps your sessions; click a "resumable" row to resume.
- Setup wizard + post-wizard tutorial, both re-runnable from Settings.
- Tray badge + taskbar flash + in-app toast + OS toast when a session needs your input.
- Configurable default model, effort level, working directory, and Claude args.
- All data stored locally; no analytics, no telemetry.

## Where data lives

- Settings + sessions: `%LOCALAPPDATA%\ClaudeMultiplex\`
- Logs: `%LOCALAPPDATA%\ClaudeMultiplex\logs\claude-multiplex.log.YYYY-MM-DD` (daily rotation; today's date suffix)
- Hooks (after consent in the wizard): registered in `~\.claude\settings.json`
- Start Menu shortcut (auto-installed at first launch): `%APPDATA%\Microsoft\Windows\Start Menu\Programs\claude-multiplex.lnk` — required for OS toast notifications to fire from a portable app.

## Uninstalling

1. Delete the folder you extracted (`claude-multiplex.exe` + `claude-multiplex-hook.exe` + supporting files).
2. (Optional) Remove the hooks the wizard installed: open the app once, **Settings → Advanced → Uninstall hooks**, then delete the folder.
3. Delete `%LOCALAPPDATA%\ClaudeMultiplex\` to remove session data + logs.
4. Delete `%APPDATA%\Microsoft\Windows\Start Menu\Programs\claude-multiplex.lnk`.

## Reporting bugs

Please include:
- The version string from **Settings → footer** (e.g. `claude-multiplex v0.1.0 (a1b2c3d / 2026-05-08)`).
- The most recent log file from `%LOCALAPPDATA%\ClaudeMultiplex\logs\` — open it from **Settings → Advanced → Open log folder**.
- A short description of what you were doing when the issue happened.

## Caveats

- **Not code-signed** — Windows SmartScreen will warn on first launch. "More info → Run anyway" works.
- **Windows-only** — macOS / Linux are not supported in v0.1.
- **Portable** — there is no installer. The `.exe` and the `claude-multiplex-hook.exe` ship together; keep them in the same folder.
- If the app icon looks wrong in Explorer after a fresh download, run `ie4uinit.exe -show` from a `cmd` prompt to invalidate Windows' icon cache.
- Some EDR / antivirus products may block the app's process-introspection calls; the app is best-effort and will continue to work without them.

## License

MIT — see [LICENSE](LICENSE).
