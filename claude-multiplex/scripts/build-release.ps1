#!/usr/bin/env pwsh
# Build a portable .zip release of claude-multiplex.
# Run from claude-multiplex/ root.

$ErrorActionPreference = "Stop"

# Read version from tauri.conf.json (no jq dep — use ConvertFrom-Json).
$tauriConf = Get-Content -Raw "src-tauri/tauri.conf.json" | ConvertFrom-Json
$version = $tauriConf.version

Write-Host "Building claude-multiplex v$version (release)..."

# 1. Frontend bundle.
npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }

# 2. Tauri release build (release is default in Tauri 2; --no-bundle skips
#    the NSIS/MSI installers since we only ship the portable .exe).
npx tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { throw "tauri build failed" }

# 3. Hook helper binary (separate workspace bin — `tauri build` doesn't pick it up).
cargo build --release --bin claude-multiplex-hook
if ($LASTEXITCODE -ne 0) { throw "cargo build claude-multiplex-hook failed" }

# 4. Stage the release dir at repo-root/dist-release/...
$stageDir = "../dist-release/claude-multiplex-v$version-windows-x64"
if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

# Note: the .exe target dir for the workspace lives at <repo-root>/claude-multiplex/target,
# not src-tauri/target. cargo tauri build outputs there too.
Copy-Item "target/release/claude-multiplex.exe" "$stageDir/claude-multiplex.exe"
Copy-Item "target/release/claude-multiplex-hook.exe" "$stageDir/claude-multiplex-hook.exe"
Copy-Item "../LICENSE" "$stageDir/LICENSE"
# Bundle the root README so users have install instructions inside the zip.
Copy-Item "../README.md" "$stageDir/README.md"

# 5. Zip.
$zipPath = "$stageDir.zip"
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path "$stageDir/*" -DestinationPath $zipPath

Write-Host ""
Write-Host "Release artifact: $zipPath"
Get-Item $zipPath | Format-List Name, Length, LastWriteTime
