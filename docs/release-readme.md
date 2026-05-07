# claude-multiplex

A Windows desktop app for managing multiple Claude Code sessions.

## First run

1. Double-click `claude-multiplex.exe`. (No installation needed.)
2. Windows may show a "Windows protected your PC" warning — click **More info → Run anyway**. (We don't code-sign yet.)
3. The setup wizard walks you through detecting Claude Code, installing hooks, and adding your first folder.

## Where data lives

- Settings + sessions: `%LOCALAPPDATA%\ClaudeMultiplex\`
- Hooks: registered in your `~\.claude\settings.json` (you'll be prompted before they're added).

## Uninstalling

- Delete `claude-multiplex.exe`.
- Delete `%LOCALAPPDATA%\ClaudeMultiplex\` to remove session data.
- (Optional) Remove the hooks the wizard installed via Settings → Advanced → Uninstall hooks before deleting the .exe.

## Requirements

- Windows 10 (1809+) or Windows 11.
- WebView2 Runtime (preinstalled on supported Windows versions).
- Claude Code CLI on `PATH`. See https://docs.claude.com/en/docs/claude-code/setup.

## Issues / questions

This is an early release — feedback welcome.
