# claude-multiplex

A Windows desktop app for running multiple Claude Code sessions side-by-side.

## ⬇ Download

**v0.1.0 (Windows x64)** — [`claude-multiplex-v0.1.0-windows-x64.zip`](dist-release/claude-multiplex-v0.1.0-windows-x64.zip) (~5.5 MB)

## Install in 30 seconds

1. Click the download link above.
2. Right-click the `.zip` → **Extract All…** to wherever you want it (e.g. `C:\Tools\claude-multiplex\`).
3. Double-click `claude-multiplex.exe`.

That's it. The setup wizard handles the rest.

> **First-launch warning?** Windows SmartScreen may pop a "Windows protected your PC" dialog because we don't code-sign yet. Click **More info → Run anyway** — it only happens once.

## What you get

- Multiple Claude Code sessions in one window — Auto, 1×2, 2×2, or 3×3 grid.
- Per-repo "Open in Explorer" + "Open terminal here" hover buttons.
- Sessions persist across restarts; click a row to resume.
- OS toasts + in-app toasts + tray badge + taskbar flash + pane outline pulse when Claude needs your input.
- Configurable default model, effort level, working directory.
- Setup wizard + 5-step tutorial, both re-runnable from Settings.
- All local. No analytics. No telemetry.

## Requirements

- Windows 10 (1809+) or Windows 11.
- [Claude Code CLI](https://docs.claude.com/en/docs/claude-code/setup) on `PATH`.

## Reporting bugs

Open Settings → footer to copy the version string (e.g. `v0.1.0 (a1b2c3d / 2026-05-08)`). Open Settings → Advanced → **Open log folder** to grab the latest `claude-multiplex.log.YYYY-MM-DD`. Include both with a short description of what you were doing.

## Uninstalling

1. Delete the folder you extracted.
2. (Optional, if you said yes to hooks during setup) Open the app once → **Settings → Advanced → Uninstall hooks** before deleting.
3. (Optional) Delete `%LOCALAPPDATA%\ClaudeMultiplex\` to remove session data and logs.
4. (Optional) Delete `%APPDATA%\Microsoft\Windows\Start Menu\Programs\claude-multiplex.lnk`.

## License

MIT — see [LICENSE](LICENSE).
