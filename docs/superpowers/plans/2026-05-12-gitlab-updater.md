# GitLab Updater Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an in-app GitLab updater that checks a private GitLab project for newer releases and replaces the portable Windows binaries in place, with platform-isolation hooks for a future macOS port.

**Architecture:** A new `src-tauri/src/updater/` module owns a portable state machine (check → download → verify → stage → busy-gate → apply → relaunch) wired to GitLab Releases. All OS-specific behaviour sits behind an `UpdaterPlatform` trait; the Windows impl uses the rename-while-running trick to swap its own `.exe`. Frontend has one `<UpdateBanner>` that listens to a single `"updater://state"` event. Settings get two new fields with serde defaults — no migration. A new `publish-release.ps1` script automates GitLab Release creation.

**Tech Stack:** Rust (Tauri 2, reqwest, zip, sha2, windows-sys), TypeScript (vanilla — no React, uses the existing DOM-manipulation pattern in `src/`), PowerShell for release tooling.

**Spec:** `docs/superpowers/specs/2026-05-12-gitlab-updater-design.md`

---

## Phase 0 — Foundations

### Task 0.1: Add Rust dependencies

**Files:**
- Modify: `claude-multiplex/src-tauri/Cargo.toml`

- [ ] **Step 1: Add runtime + dev deps**

In `[dependencies]` section, append:

```toml
reqwest = { version = "0.12", default-features = false, features = ["rustls-tls", "json", "stream"] }
zip = { version = "2", default-features = false, features = ["deflate"] }
sha2 = "0.10"
hex = "0.4"
futures-util = "0.3"
```

Add the `Win32_Storage_FileSystem` feature to the existing `windows-sys` line so it reads:

```toml
windows-sys = { version = "0.59", features = ["Win32_Foundation", "Win32_Security", "Win32_Storage_FileSystem", "Win32_System_JobObjects", "Win32_System_Threading", "Win32_UI_Shell", "Win32_UI_WindowsAndMessaging"] }
```

In `[dev-dependencies]` section, append:

```toml
wiremock = "0.6"
```

- [ ] **Step 2: Verify build**

Run: `cd claude-multiplex/src-tauri && cargo check --features test-utils`
Expected: PASS (no compile errors).

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/Cargo.toml claude-multiplex/src-tauri/Cargo.lock
git commit -m "feat(updater): add reqwest/zip/sha2/wiremock deps"
```

---

## Phase 1 — Settings additions

### Task 1.1: Add `gitlab_pat_env_var` field with serde default

**Files:**
- Modify: `claude-multiplex/src-tauri/src/settings.rs`

- [ ] **Step 1: Write the failing test**

In `settings.rs`, in the `mod tests` block (create one at end of file if absent), add:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_settings_json_loads_with_default_gitlab_pat_env_var() {
        let old = r#"{"default_cmd":"claude"}"#;
        let s: Settings = serde_json::from_str(old).expect("deserialise legacy settings");
        assert_eq!(s.gitlab_pat_env_var, "GITLABMCP_PAT");
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd claude-multiplex/src-tauri && cargo test --lib settings::tests::old_settings_json_loads_with_default_gitlab_pat_env_var`
Expected: FAIL — `gitlab_pat_env_var` does not exist on `Settings`.

- [ ] **Step 3: Add the field + default**

In `settings.rs`, after the existing `tutorial_completed` field, add:

```rust
    #[serde(default = "default_gitlab_pat_env_var")]
    pub gitlab_pat_env_var: String,
```

In the default-functions block, add:

```rust
fn default_gitlab_pat_env_var() -> String { "GITLABMCP_PAT".to_string() }
```

In the `impl Default for Settings` body, add the field:

```rust
            gitlab_pat_env_var: default_gitlab_pat_env_var(),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd claude-multiplex/src-tauri && cargo test --lib settings::tests::old_settings_json_loads_with_default_gitlab_pat_env_var`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/settings.rs
git commit -m "feat(updater): add gitlab_pat_env_var setting with serde default"
```

### Task 1.2: Add `gitlab_releases_url` field with serde default

**Files:**
- Modify: `claude-multiplex/src-tauri/src/settings.rs`

- [ ] **Step 1: Write the failing test**

In `settings.rs` `mod tests`, append:

```rust
    #[test]
    fn old_settings_json_loads_with_default_gitlab_releases_url() {
        let old = r#"{"default_cmd":"claude"}"#;
        let s: Settings = serde_json::from_str(old).expect("deserialise legacy settings");
        assert!(
            s.gitlab_releases_url.contains("appliedsystems%2Fexperimental%2Feurope%2Fclaude-multiplex"),
            "default URL must URL-encode the project path"
        );
        assert!(s.gitlab_releases_url.starts_with("https://gitlab.com/api/v4/projects/"));
        assert!(s.gitlab_releases_url.ends_with("/releases"));
    }
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd claude-multiplex/src-tauri && cargo test --lib settings::tests::old_settings_json_loads_with_default_gitlab_releases_url`
Expected: FAIL — `gitlab_releases_url` does not exist.

- [ ] **Step 3: Add the field + default**

Add field after `gitlab_pat_env_var`:

```rust
    #[serde(default = "default_gitlab_releases_url")]
    pub gitlab_releases_url: String,
```

Add default fn:

```rust
fn default_gitlab_releases_url() -> String {
    "https://gitlab.com/api/v4/projects/appliedsystems%2Fexperimental%2Feurope%2Fclaude-multiplex/releases".to_string()
}
```

Add to `impl Default for Settings`:

```rust
            gitlab_releases_url: default_gitlab_releases_url(),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd claude-multiplex/src-tauri && cargo test --lib settings::tests`
Expected: both new tests PASS, no existing tests regressed.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/settings.rs
git commit -m "feat(updater): add gitlab_releases_url setting with serde default"
```

---

## Phase 2 — Module scaffolding & errors

### Task 2.1: Create updater module skeleton + error enum

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/mod.rs`
- Create: `claude-multiplex/src-tauri/src/updater/errors.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs` (add `pub mod updater;`)

- [ ] **Step 1: Create `errors.rs`**

```rust
//! Error types shared across the updater module. Variants map 1:1 to the
//! Failed(...) banner states described in §8 of the spec.

use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", content = "data")]
pub enum UpdateError {
    NotConfigured { env_var: String },
    NetworkError(String),
    AuthError { status: u16 },
    InvalidResponse(String),
    NoMatchingAsset { pattern: String },
    DownloadFailed(String),
    ChecksumMismatch { expected: String, got: String },
    StageFailed(String),
    SessionsBusy(Vec<(String, String)>), // (session name, state)
    FileLock(String),
    LaunchFailed(String),
    Unsupported,
}

impl fmt::Display for UpdateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            UpdateError::NotConfigured { env_var } =>
                write!(f, "PAT env var {env_var} is not set"),
            UpdateError::NetworkError(msg) => write!(f, "network error: {msg}"),
            UpdateError::AuthError { status } =>
                write!(f, "GitLab rejected request (HTTP {status})"),
            UpdateError::InvalidResponse(msg) =>
                write!(f, "GitLab returned invalid response: {msg}"),
            UpdateError::NoMatchingAsset { pattern } =>
                write!(f, "release has no asset matching {pattern}"),
            UpdateError::DownloadFailed(msg) => write!(f, "download failed: {msg}"),
            UpdateError::ChecksumMismatch { expected, got } =>
                write!(f, "checksum mismatch: expected {expected}, got {got}"),
            UpdateError::StageFailed(msg) => write!(f, "stage failed: {msg}"),
            UpdateError::SessionsBusy(items) =>
                write!(f, "sessions still working: {items:?}"),
            UpdateError::FileLock(msg) => write!(f, "file lock: {msg}"),
            UpdateError::LaunchFailed(msg) => write!(f, "launch failed: {msg}"),
            UpdateError::Unsupported => write!(f, "not supported on this platform"),
        }
    }
}

impl std::error::Error for UpdateError {}
```

- [ ] **Step 2: Create `updater/mod.rs` skeleton**

```rust
//! GitLab self-update for portable Windows builds. Portable state machine
//! lives here; OS-specific apply/relaunch/cleanup is behind `platform::Impl`.
//! See docs/superpowers/specs/2026-05-12-gitlab-updater-design.md.

pub mod errors;

pub use errors::UpdateError;

pub type UpdateResult<T> = Result<T, UpdateError>;
```

- [ ] **Step 3: Register module in `lib.rs`**

In `claude-multiplex/src-tauri/src/lib.rs`, alongside the other `pub mod` declarations near the top of the file, add:

```rust
pub mod updater;
```

- [ ] **Step 4: Verify build**

Run: `cd claude-multiplex/src-tauri && cargo check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/ claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(updater): module skeleton + UpdateError enum"
```

### Task 2.2: ReleaseInfo struct and pure parse helpers

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/release.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Write the failing tests in `release.rs`**

```rust
//! GitLab release deserialisation + pure parse helpers.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct ReleaseInfo {
    pub tag_name: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub assets: Assets,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct Assets {
    #[serde(default)]
    pub links: Vec<AssetLink>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct AssetLink {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub direct_asset_url: Option<String>,
}

/// Best download URL for an asset link: prefer `direct_asset_url`, fall back to `url`.
pub fn asset_download_url(link: &AssetLink) -> &str {
    link.direct_asset_url.as_deref().unwrap_or(&link.url)
}

/// Returns the SHA-256 hex string if one is present in the release description
/// on a line matching `sha256: <64 hex chars>`. Whitespace and case are tolerant.
pub fn parsed_sha256(description: &str) -> Option<String> {
    for line in description.lines() {
        let line = line.trim();
        let lower = line.to_lowercase();
        if let Some(rest) = lower.strip_prefix("sha256:") {
            let candidate = rest.trim();
            if candidate.len() == 64 && candidate.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

/// Finds the zip asset whose name matches the given simple glob (only `*` supported).
pub fn pick_zip_asset<'a>(release: &'a ReleaseInfo, pattern: &str) -> Option<&'a AssetLink> {
    release.assets.links.iter().find(|l| glob_match(pattern, &l.name))
}

/// Minimal glob: supports `*` wildcards only. Anchored to full string.
fn glob_match(pattern: &str, s: &str) -> bool {
    fn helper(p: &[u8], s: &[u8]) -> bool {
        match (p.first(), s.first()) {
            (None, None) => true,
            (Some(b'*'), _) => helper(&p[1..], s) || (!s.is_empty() && helper(p, &s[1..])),
            (Some(pc), Some(sc)) if pc == sc => helper(&p[1..], &s[1..]),
            _ => false,
        }
    }
    helper(pattern.as_bytes(), s.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsed_sha256_finds_line_in_description() {
        let desc = "Release notes\n\nsha256: aa".to_string() + &"f".repeat(62) + "\nMore notes";
        let hex = parsed_sha256(&desc).expect("sha256 present");
        assert_eq!(hex.len(), 64);
        assert!(hex.starts_with("aa"));
    }

    #[test]
    fn parsed_sha256_returns_none_when_absent() {
        assert!(parsed_sha256("no hash here").is_none());
    }

    #[test]
    fn parsed_sha256_rejects_short_hex() {
        assert!(parsed_sha256("sha256: deadbeef").is_none());
    }

    #[test]
    fn parsed_sha256_is_case_insensitive_on_prefix() {
        let desc = "SHA256: ".to_string() + &"a".repeat(64);
        assert!(parsed_sha256(&desc).is_some());
    }

    #[test]
    fn pick_zip_asset_matches_pattern() {
        let r = ReleaseInfo {
            tag_name: "v0.2.0".into(),
            name: String::new(),
            description: String::new(),
            assets: Assets {
                links: vec![
                    AssetLink { name: "notes.txt".into(), url: "u1".into(), direct_asset_url: None },
                    AssetLink { name: "claude-multiplex-v0.2.0-windows-x64.zip".into(), url: "u2".into(), direct_asset_url: Some("u2-direct".into()) },
                ],
            },
        };
        let hit = pick_zip_asset(&r, "claude-multiplex-v*-windows-x64.zip").unwrap();
        assert_eq!(hit.name, "claude-multiplex-v0.2.0-windows-x64.zip");
        assert_eq!(asset_download_url(hit), "u2-direct");
    }

    #[test]
    fn pick_zip_asset_returns_none_when_no_match() {
        let r = ReleaseInfo {
            tag_name: "v0.2.0".into(),
            name: String::new(),
            description: String::new(),
            assets: Assets { links: vec![] },
        };
        assert!(pick_zip_asset(&r, "claude-multiplex-v*-windows-x64.zip").is_none());
    }
}
```

- [ ] **Step 2: Wire module into `updater/mod.rs`**

Add to `updater/mod.rs`:

```rust
pub mod release;
pub use release::{ReleaseInfo, AssetLink, parsed_sha256, pick_zip_asset, asset_download_url};
```

- [ ] **Step 3: Run tests**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::release::tests`
Expected: 5 PASS.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): ReleaseInfo + parsed_sha256/pick_zip_asset helpers"
```

### Task 2.3: Define the `UpdaterPlatform` trait

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/platform.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Write the trait**

```rust
//! Platform abstraction. Every OS-specific file operation goes through this
//! trait. See spec §4. Trait is dispatched statically via `type Impl = ...`
//! resolved by `#[cfg(target_os = ...)]`.

use crate::updater::UpdateResult;
use std::path::Path;

pub trait UpdaterPlatform {
    /// Glob (only `*` supported) matching the asset to download.
    fn asset_pattern() -> &'static str;

    /// Files we expect to find in the extracted archive and replace in place.
    fn expected_payload() -> &'static [&'static str];

    /// Apply the staged update to install_dir. Owns ALL platform-specific
    /// file-replacement semantics.
    fn apply(staged_dir: &Path, install_dir: &Path, tag: &str) -> UpdateResult<()>;

    /// Best-effort cleanup of leftover files from a prior apply.
    fn cleanup_residue(install_dir: &Path) -> UpdateResult<()>;

    /// Spawn the freshly-installed app at install_dir and return Ok if the
    /// child spawned successfully. Caller is responsible for clean exit of self.
    fn relaunch(install_dir: &Path) -> UpdateResult<()>;
}

// Re-exports + cfg-based Impl resolution
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub type Impl = windows::WindowsPlatform;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub type Impl = macos::MacOsPlatform;

#[cfg(test)]
pub mod mock;
```

- [ ] **Step 2: Register the module**

Add to `updater/mod.rs`:

```rust
pub mod platform;
```

- [ ] **Step 3: Create the macOS stub `updater/platform/macos.rs`**

```rust
//! macOS updater stub. Returns Unsupported until ported.
//!
//! Intended approach when implemented: replace the `Claude Multiplex.app`
//! bundle atomically via `fs::rename` (Unix unlink-while-open semantics make
//! the rename-trick unnecessary). Consider adopting Sparkle long-term.

use crate::updater::{UpdateError, UpdateResult, platform::UpdaterPlatform};
use std::path::Path;

pub struct MacOsPlatform;

impl UpdaterPlatform for MacOsPlatform {
    fn asset_pattern() -> &'static str { "claude-multiplex-v*-macos-universal.dmg" }
    fn expected_payload() -> &'static [&'static str] { &[] }
    fn apply(_: &Path, _: &Path, _: &str) -> UpdateResult<()> { Err(UpdateError::Unsupported) }
    fn cleanup_residue(_: &Path) -> UpdateResult<()> { Ok(()) }
    fn relaunch(_: &Path) -> UpdateResult<()> { Err(UpdateError::Unsupported) }
}
```

- [ ] **Step 4: Create the Windows skeleton `updater/platform/windows.rs`**

Just the type and trait impl with todo!() bodies so the project compiles. Real implementation is in Phase 7.

```rust
//! Windows-specific updater behaviour.
//!
//! ## Why this file exists
//! Windows locks a running .exe against overwrite but ALLOWS it to be
//! renamed (MoveFileExW). We exploit that to update in place from inside
//! the running process — no helper binary, no script.
//!
//! ## Quirks captured here (and ONLY here)
//! 1. Rename-while-running:
//!      claude-multiplex.exe       → claude-multiplex.exe.old.<tag>
//!      claude-multiplex-hook.exe  → claude-multiplex-hook.exe.old.<tag>
//! 2. MOVEFILE_REPLACE_EXISTING semantics on the destination.
//! 3. *.old.* cleanup pass on startup.
//! 4. Sentinel file ".update-in-progress" for interrupted-swap recovery.

use crate::updater::{UpdateError, UpdateResult, platform::UpdaterPlatform};
use std::path::Path;

pub struct WindowsPlatform;

pub const ASSET_PATTERN: &str = "claude-multiplex-v*-windows-x64.zip";
pub const PAYLOAD_FILES: &[&str] = &[
    "claude-multiplex.exe",
    "claude-multiplex-hook.exe",
    "README.md",
    "LICENSE",
];

impl UpdaterPlatform for WindowsPlatform {
    fn asset_pattern() -> &'static str { ASSET_PATTERN }
    fn expected_payload() -> &'static [&'static str] { PAYLOAD_FILES }
    fn apply(_: &Path, _: &Path, _: &str) -> UpdateResult<()> { todo!("Phase 7") }
    fn cleanup_residue(_: &Path) -> UpdateResult<()> { todo!("Phase 7") }
    fn relaunch(_: &Path) -> UpdateResult<()> { todo!("Phase 7") }
}
```

- [ ] **Step 5: Create `updater/platform/mock.rs` for tests**

```rust
//! In-memory MockPlatform for portable state-machine tests. Records calls
//! and lets tests inject failures.

use crate::updater::{UpdateError, UpdateResult, platform::UpdaterPlatform};
use std::path::Path;
use std::sync::Mutex;

pub static MOCK_LOG: Mutex<Vec<String>> = Mutex::new(Vec::new());
pub static MOCK_APPLY_RESULT: Mutex<Option<UpdateError>> = Mutex::new(None);

pub struct MockPlatform;

pub const MOCK_ASSET_PATTERN: &str = "claude-multiplex-v*-test.zip";

impl UpdaterPlatform for MockPlatform {
    fn asset_pattern() -> &'static str { MOCK_ASSET_PATTERN }
    fn expected_payload() -> &'static [&'static str] { &["test.exe"] }

    fn apply(staged: &Path, install: &Path, tag: &str) -> UpdateResult<()> {
        MOCK_LOG.lock().unwrap().push(format!("apply staged={} install={} tag={}", staged.display(), install.display(), tag));
        if let Some(err) = MOCK_APPLY_RESULT.lock().unwrap().clone() {
            return Err(err);
        }
        Ok(())
    }
    fn cleanup_residue(install: &Path) -> UpdateResult<()> {
        MOCK_LOG.lock().unwrap().push(format!("cleanup install={}", install.display()));
        Ok(())
    }
    fn relaunch(install: &Path) -> UpdateResult<()> {
        MOCK_LOG.lock().unwrap().push(format!("relaunch install={}", install.display()));
        Ok(())
    }
}

pub fn reset_mock() {
    MOCK_LOG.lock().unwrap().clear();
    *MOCK_APPLY_RESULT.lock().unwrap() = None;
}
```

- [ ] **Step 6: Verify build**

Run: `cd claude-multiplex/src-tauri && cargo check && cargo check --tests`
Expected: PASS (warning about unused `todo!` macro is fine).

- [ ] **Step 7: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): platform trait + Windows skeleton + macOS stub + MockPlatform"
```

---

## Phase 3 — GitLab check

### Task 3.1: Implement `check()` against a wiremock-stubbed GitLab

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/check.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Write the implementation + tests in `check.rs`**

```rust
//! GitLab Releases API client. Reads the latest release and decides
//! UpToDate vs Available.

use crate::updater::{ReleaseInfo, UpdateError, UpdateResult};
use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind")]
pub enum CheckOutcome {
    UpToDate,
    Available(ReleaseInfo),
}

pub struct CheckConfig<'a> {
    pub releases_url: &'a str,
    pub pat: &'a str,
    pub current_version: &'a str,
}

pub async fn check(cfg: CheckConfig<'_>) -> UpdateResult<CheckOutcome> {
    let url = format!("{}?per_page=1", cfg.releases_url);
    let client = reqwest::Client::builder()
        .user_agent("claude-multiplex-updater")
        .build()
        .map_err(|e| UpdateError::NetworkError(e.to_string()))?;
    let resp = client
        .get(&url)
        .header("PRIVATE-TOKEN", cfg.pat)
        .send()
        .await
        .map_err(|e| UpdateError::NetworkError(e.to_string()))?;
    let status = resp.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err(UpdateError::AuthError { status: status.as_u16() });
    }
    if !status.is_success() {
        return Err(UpdateError::InvalidResponse(format!("HTTP {}", status.as_u16())));
    }
    let body = resp.text().await.map_err(|e| UpdateError::NetworkError(e.to_string()))?;
    let mut list: Vec<ReleaseInfo> = serde_json::from_str(&body)
        .map_err(|e| UpdateError::InvalidResponse(format!("JSON parse: {e}")))?;
    let latest = match list.drain(..).next() {
        Some(r) => r,
        None => return Ok(CheckOutcome::UpToDate),
    };
    if tag_matches_current(&latest.tag_name, cfg.current_version) {
        Ok(CheckOutcome::UpToDate)
    } else {
        Ok(CheckOutcome::Available(latest))
    }
}

/// Normalises `v0.2.0` against `0.2.0` (or vice versa). String compare after
/// stripping a leading 'v' from either side. We deliberately do NOT semver-
/// compare: any tag that differs from current is "newer" from the user's POV,
/// because rolling back is an explicit operator decision (out of scope, §14).
pub fn tag_matches_current(tag: &str, current: &str) -> bool {
    tag.trim_start_matches('v') == current.trim_start_matches('v')
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{header, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn tag_matches_current_strips_v_prefix() {
        assert!(tag_matches_current("v0.1.0", "0.1.0"));
        assert!(tag_matches_current("0.1.0", "v0.1.0"));
        assert!(tag_matches_current("v0.1.0", "v0.1.0"));
        assert!(!tag_matches_current("v0.2.0", "0.1.0"));
    }

    fn release_json(tag: &str) -> String {
        format!(r#"[{{
            "tag_name": "{tag}",
            "name": "{tag}",
            "description": "sha256: {hex}",
            "assets": {{ "links": [
                {{ "name": "claude-multiplex-v0.2.0-windows-x64.zip", "url": "https://x/z", "direct_asset_url": "https://x/z-direct" }}
            ] }}
        }}]"#, tag = tag, hex = "a".repeat(64))
    }

    #[tokio::test]
    async fn check_returns_up_to_date_when_tag_matches_current() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/projects/123/releases"))
            .and(query_param("per_page", "1"))
            .and(header("PRIVATE-TOKEN", "pat-xyz"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(release_json("v0.1.0"), "application/json"))
            .mount(&server)
            .await;
        let url = format!("{}/projects/123/releases", server.uri());
        let out = check(CheckConfig { releases_url: &url, pat: "pat-xyz", current_version: "0.1.0" }).await.unwrap();
        assert_eq!(out, CheckOutcome::UpToDate);
    }

    #[tokio::test]
    async fn check_returns_available_when_tag_differs() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/projects/123/releases"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(release_json("v0.2.0"), "application/json"))
            .mount(&server).await;
        let url = format!("{}/projects/123/releases", server.uri());
        let out = check(CheckConfig { releases_url: &url, pat: "pat-xyz", current_version: "0.1.0" }).await.unwrap();
        match out {
            CheckOutcome::Available(r) => assert_eq!(r.tag_name, "v0.2.0"),
            _ => panic!("expected Available"),
        }
    }

    #[tokio::test]
    async fn check_surfaces_401_as_auth_error() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/projects/123/releases"))
            .respond_with(ResponseTemplate::new(401)).mount(&server).await;
        let url = format!("{}/projects/123/releases", server.uri());
        let err = check(CheckConfig { releases_url: &url, pat: "bad", current_version: "0.1.0" }).await.unwrap_err();
        assert_eq!(err, UpdateError::AuthError { status: 401 });
    }

    #[tokio::test]
    async fn check_surfaces_403_as_auth_error() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/projects/123/releases"))
            .respond_with(ResponseTemplate::new(403)).mount(&server).await;
        let url = format!("{}/projects/123/releases", server.uri());
        let err = check(CheckConfig { releases_url: &url, pat: "x", current_version: "0.1.0" }).await.unwrap_err();
        assert_eq!(err, UpdateError::AuthError { status: 403 });
    }

    #[tokio::test]
    async fn check_returns_up_to_date_when_release_list_empty() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/projects/123/releases"))
            .respond_with(ResponseTemplate::new(200).set_body_raw("[]", "application/json"))
            .mount(&server).await;
        let url = format!("{}/projects/123/releases", server.uri());
        let out = check(CheckConfig { releases_url: &url, pat: "x", current_version: "0.1.0" }).await.unwrap();
        assert_eq!(out, CheckOutcome::UpToDate);
    }

    #[tokio::test]
    async fn check_network_error_when_server_unreachable() {
        let url = "http://127.0.0.1:1/projects/123/releases"; // port 1 = guaranteed-refused
        let err = check(CheckConfig { releases_url: url, pat: "x", current_version: "0.1.0" }).await.unwrap_err();
        match err {
            UpdateError::NetworkError(_) => (),
            other => panic!("expected NetworkError, got {other:?}"),
        }
    }
}
```

- [ ] **Step 2: Wire module into `updater/mod.rs`**

```rust
pub mod check;
pub use check::{check, CheckConfig, CheckOutcome};
```

- [ ] **Step 3: Run tests**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::check::tests`
Expected: 6 PASS.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): GitLab check() with wiremock-tested auth/network/JSON paths"
```

---

## Phase 4 — Download + verify

### Task 4.1: Implement streaming download + SHA-256 verification

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/download.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Write the impl + tests**

```rust
//! Streaming download of a release asset to %TEMP%, with optional SHA-256
//! verification. The verifier is "warn-only if absent" — we proceed when no
//! sha is in the release description, but log a warning.

use crate::updater::{UpdateError, UpdateResult};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

pub struct DownloadConfig<'a> {
    pub url: &'a str,
    pub pat: &'a str,
    pub tag: &'a str,
    pub asset_filename: &'a str,
    pub expected_sha256: Option<&'a str>,
}

/// Download to a temp file, return its path. Verifies SHA-256 if given.
/// If verification fails, the temp file is removed.
pub async fn download(cfg: DownloadConfig<'_>) -> UpdateResult<PathBuf> {
    let temp_dir = std::env::temp_dir();
    let dest = temp_dir.join(format!("claude-multiplex-update-{}-{}", cfg.tag, cfg.asset_filename));

    let client = reqwest::Client::builder()
        .user_agent("claude-multiplex-updater")
        .build()
        .map_err(|e| UpdateError::DownloadFailed(e.to_string()))?;
    let resp = client
        .get(cfg.url)
        .header("PRIVATE-TOKEN", cfg.pat)
        .send()
        .await
        .map_err(|e| UpdateError::DownloadFailed(e.to_string()))?;
    if !resp.status().is_success() {
        return Err(UpdateError::DownloadFailed(format!("HTTP {}", resp.status().as_u16())));
    }

    let mut file = tokio::fs::File::create(&dest).await
        .map_err(|e| UpdateError::DownloadFailed(format!("create temp: {e}")))?;
    let mut hasher = Sha256::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| UpdateError::DownloadFailed(e.to_string()))?;
        hasher.update(&bytes);
        file.write_all(&bytes).await
            .map_err(|e| UpdateError::DownloadFailed(format!("write: {e}")))?;
    }
    file.flush().await.ok();
    drop(file);

    let got = hex::encode(hasher.finalize());
    match cfg.expected_sha256 {
        Some(expected) if expected.to_lowercase() != got => {
            let _ = std::fs::remove_file(&dest);
            Err(UpdateError::ChecksumMismatch { expected: expected.to_string(), got })
        }
        None => {
            tracing::warn!(asset = cfg.asset_filename, "release description had no sha256; download not verified");
            Ok(dest)
        }
        _ => Ok(dest),
    }
}

/// Compute SHA-256 of a file already on disk (used in tests, and by tooling).
pub fn sha256_file(path: &Path) -> UpdateResult<String> {
    let bytes = std::fs::read(path).map_err(|e| UpdateError::DownloadFailed(e.to_string()))?;
    let mut h = Sha256::new();
    h.update(&bytes);
    Ok(hex::encode(h.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{method, path, header};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn download_writes_file_and_verifies_sha256() {
        let body = b"hello world";
        let expected = {
            let mut h = Sha256::new();
            h.update(body);
            hex::encode(h.finalize())
        };
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/zip")).and(header("PRIVATE-TOKEN", "p"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(body.to_vec()))
            .mount(&server).await;
        let url = format!("{}/zip", server.uri());
        let p = download(DownloadConfig {
            url: &url, pat: "p", tag: "v0.2.0",
            asset_filename: "test.zip",
            expected_sha256: Some(&expected),
        }).await.unwrap();
        assert!(p.exists());
        assert_eq!(std::fs::read(&p).unwrap(), body);
        std::fs::remove_file(&p).ok();
    }

    #[tokio::test]
    async fn download_fails_on_sha_mismatch_and_removes_temp() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"bytes".to_vec()))
            .mount(&server).await;
        let url = format!("{}/zip", server.uri());
        let bad = "0".repeat(64);
        let err = download(DownloadConfig {
            url: &url, pat: "p", tag: "v0.2.0",
            asset_filename: "test.zip", expected_sha256: Some(&bad),
        }).await.unwrap_err();
        match err {
            UpdateError::ChecksumMismatch { expected, .. } => assert_eq!(expected, bad),
            other => panic!("expected ChecksumMismatch, got {other:?}"),
        }
        // Temp file should be gone.
        let temp = std::env::temp_dir().join("claude-multiplex-update-v0.2.0-test.zip");
        assert!(!temp.exists(), "temp file should be removed on mismatch");
    }

    #[tokio::test]
    async fn download_succeeds_without_sha_with_warning() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/zip"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"x".to_vec()))
            .mount(&server).await;
        let url = format!("{}/zip", server.uri());
        let p = download(DownloadConfig {
            url: &url, pat: "p", tag: "v0.2.0",
            asset_filename: "nosha.zip", expected_sha256: None,
        }).await.unwrap();
        assert!(p.exists());
        std::fs::remove_file(&p).ok();
    }
}
```

- [ ] **Step 2: Wire into `updater/mod.rs`**

```rust
pub mod download;
pub use download::{download, DownloadConfig, sha256_file};
```

- [ ] **Step 3: Run tests**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::download::tests`
Expected: 3 PASS.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): streaming download with SHA-256 verification"
```

---

## Phase 5 — Stage (zip extraction)

### Task 5.1: Extract downloaded zip + validate expected payload

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/stage.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Write impl + tests**

```rust
//! Extract a downloaded release zip into a sibling staging directory under
//! %TEMP%, then validate the expected payload files are present. Returns the
//! path to the staged directory (the inner folder, after stripping the
//! single top-level wrapper if present).

use crate::updater::{UpdateError, UpdateResult};
use std::fs;
use std::path::{Path, PathBuf};

pub fn stage(zip_path: &Path, tag: &str, expected: &[&str]) -> UpdateResult<PathBuf> {
    let staged_root = std::env::temp_dir().join(format!("claude-multiplex-update-{tag}"));
    if staged_root.exists() {
        fs::remove_dir_all(&staged_root).map_err(|e| UpdateError::StageFailed(format!("clear staged: {e}")))?;
    }
    fs::create_dir_all(&staged_root).map_err(|e| UpdateError::StageFailed(e.to_string()))?;

    let file = fs::File::open(zip_path).map_err(|e| UpdateError::StageFailed(format!("open zip: {e}")))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| UpdateError::StageFailed(format!("read zip: {e}")))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| UpdateError::StageFailed(e.to_string()))?;
        let rel = match entry.enclosed_name() {
            Some(p) => p.to_path_buf(),
            None => return Err(UpdateError::StageFailed(format!("unsafe entry: {}", entry.name()))),
        };
        let out_path = staged_root.join(&rel);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| UpdateError::StageFailed(e.to_string()))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| UpdateError::StageFailed(e.to_string()))?;
            }
            let mut out = fs::File::create(&out_path).map_err(|e| UpdateError::StageFailed(e.to_string()))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| UpdateError::StageFailed(e.to_string()))?;
        }
    }

    // If the zip wraps everything in a single top-level dir, descend into it.
    let staged = strip_single_wrapper_dir(&staged_root)?;

    for required in expected {
        if !staged.join(required).exists() {
            return Err(UpdateError::StageFailed(format!("missing payload file: {required}")));
        }
    }
    Ok(staged)
}

fn strip_single_wrapper_dir(root: &Path) -> UpdateResult<PathBuf> {
    let mut entries: Vec<_> = fs::read_dir(root)
        .map_err(|e| UpdateError::StageFailed(e.to_string()))?
        .filter_map(|e| e.ok())
        .collect();
    if entries.len() == 1 {
        let only = entries.remove(0);
        if only.path().is_dir() {
            return Ok(only.path());
        }
    }
    Ok(root.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make_zip(entries: &[(&str, &[u8])]) -> PathBuf {
        let path = std::env::temp_dir().join(format!("stage-test-{}.zip", uuid::Uuid::new_v4()));
        let f = fs::File::create(&path).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        let opts: zip::write::FileOptions<()> = zip::write::FileOptions::default();
        for (name, bytes) in entries {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(bytes).unwrap();
        }
        zw.finish().unwrap();
        path
    }

    #[test]
    fn stage_extracts_and_validates_expected_payload() {
        let zip = make_zip(&[
            ("wrap/test.exe", b"E"),
            ("wrap/README.md", b"R"),
        ]);
        let out = stage(&zip, "v0.0.test", &["test.exe", "README.md"]).unwrap();
        assert!(out.join("test.exe").exists());
        assert!(out.join("README.md").exists());
        fs::remove_file(&zip).ok();
        fs::remove_dir_all(out.parent().unwrap()).ok();
    }

    #[test]
    fn stage_fails_when_expected_file_missing() {
        let zip = make_zip(&[("wrap/other.exe", b"X")]);
        let err = stage(&zip, "v0.0.test2", &["test.exe"]).unwrap_err();
        match err {
            UpdateError::StageFailed(msg) => assert!(msg.contains("test.exe")),
            other => panic!("expected StageFailed, got {other:?}"),
        }
        fs::remove_file(&zip).ok();
    }
}
```

- [ ] **Step 2: Wire into `updater/mod.rs`**

```rust
pub mod stage;
pub use stage::stage;
```

- [ ] **Step 3: Run tests**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::stage::tests`
Expected: 2 PASS.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): stage() — extract zip + validate expected payload"
```

---

## Phase 6 — Session-busy gate

### Task 6.1: Portable busy gate against session states

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/busy_gate.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Locate the session-state accessor**

Run: `grep -n "pub fn sessions\|pub fn snapshot\|pub fn list" claude-multiplex/src-tauri/src/state_store.rs claude-multiplex/src-tauri/src/persistence.rs 2>/dev/null`
Read the matched functions briefly. Use whichever exposes the live in-memory session list with their `state` strings (likely `state_store::snapshot()` or similar). For the rest of this task we'll refer to it as `state_store::snapshot()` returning a `Vec<SessionView>` with `name: String` and `state: String`. If the actual API differs, adapt the call site below; the predicate logic does not change.

- [ ] **Step 2: Write impl + tests**

```rust
//! Portable precondition: every session must be in a user-turn state
//! (or resumable) before we apply an update, so no hook child is mid-call.
//!
//! Mirrors USER_TURN_STATES in src/notifications.ts. If you add a state
//! to one list, add it to the other. (Future refactor: hoist the canonical
//! state list into Rust and expose via Tauri command — see spec §13.)

use crate::updater::UpdateError;

pub const SAFE_TO_UPDATE_STATES: &[&str] = &["idle", "waiting", "attention"];

pub fn is_safe_to_update_past(state: &str) -> bool {
    SAFE_TO_UPDATE_STATES.contains(&state) || state == "resumable"
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSummary {
    pub name: String,
    pub state: String,
}

/// Returns Ok(()) when every session is safe. Otherwise returns the busy
/// list as a SessionsBusy error.
pub fn check_safe(sessions: &[SessionSummary]) -> Result<(), UpdateError> {
    let busy: Vec<(String, String)> = sessions
        .iter()
        .filter(|s| !is_safe_to_update_past(&s.state))
        .map(|s| (s.name.clone(), s.state.clone()))
        .collect();
    if busy.is_empty() {
        Ok(())
    } else {
        Err(UpdateError::SessionsBusy(busy))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(name: &str, state: &str) -> SessionSummary {
        SessionSummary { name: name.into(), state: state.into() }
    }

    #[test]
    fn check_safe_passes_when_all_in_safe_states() {
        for st in SAFE_TO_UPDATE_STATES.iter().chain(["resumable"].iter()) {
            let v = [s("a", st)];
            assert!(check_safe(&v).is_ok(), "state {st} should be safe");
        }
    }

    #[test]
    fn check_safe_passes_on_empty_session_list() {
        assert!(check_safe(&[]).is_ok());
    }

    #[test]
    fn check_safe_fails_with_names_when_one_session_processing() {
        let v = [s("idle-one", "idle"), s("busy-one", "processing")];
        match check_safe(&v).unwrap_err() {
            UpdateError::SessionsBusy(busy) => {
                assert_eq!(busy, vec![("busy-one".into(), "processing".into())]);
            }
            other => panic!("expected SessionsBusy, got {other:?}"),
        }
    }

    #[test]
    fn check_safe_fails_with_every_non_safe_state() {
        for state in ["processing", "thinking", "tool-use", "streaming"] {
            let v = [s("x", state)];
            assert!(matches!(check_safe(&v).unwrap_err(), UpdateError::SessionsBusy(_)),
                "state '{state}' must be reported as busy");
        }
    }
}
```

- [ ] **Step 3: Wire into `updater/mod.rs`**

```rust
pub mod busy_gate;
pub use busy_gate::{check_safe, is_safe_to_update_past, SessionSummary, SAFE_TO_UPDATE_STATES};
```

- [ ] **Step 4: Run tests**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::busy_gate::tests`
Expected: 4 PASS.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): busy-gate predicate over session states"
```

---

## Phase 7 — Platform Windows

### Task 7.1: Smoke test the rename-while-running trick

**Files:**
- Modify: `claude-multiplex/src-tauri/src/updater/platform/windows.rs`

- [ ] **Step 1: Write the smoke test**

Append to `windows.rs`:

```rust
/// Wraps MoveFileExW so the rename-while-running call site reads naturally.
/// MOVEFILE_REPLACE_EXISTING lets us overwrite a destination that already
/// exists (idempotent rerun).
#[cfg(target_os = "windows")]
fn move_file_replace(src: &Path, dst: &Path) -> UpdateResult<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING};
    let to_wide = |p: &Path| -> Vec<u16> {
        p.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
    };
    let src_w = to_wide(src);
    let dst_w = to_wide(dst);
    let ok = unsafe { MoveFileExW(src_w.as_ptr(), dst_w.as_ptr(), MOVEFILE_REPLACE_EXISTING) };
    if ok == 0 {
        let code = unsafe { windows_sys::Win32::Foundation::GetLastError() };
        return Err(UpdateError::FileLock(format!("MoveFileExW {src:?} → {dst:?} failed (error {code})")));
    }
    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn move_file_replace_renames_a_locked_open_file() {
        let tmp = std::env::temp_dir().join(format!("cmx-mv-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("locked.bin");
        let dst = tmp.join("locked.bin.old");
        fs::write(&src, b"data").unwrap();
        // Hold an exclusive read handle as a stand-in for the running-exe lock.
        let _f = fs::File::open(&src).unwrap();
        move_file_replace(&src, &dst).expect("rename while open must succeed");
        assert!(dst.exists());
        assert!(!src.exists());
        fs::remove_dir_all(&tmp).ok();
    }
}
```

- [ ] **Step 2: Run test**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::platform::windows::tests::move_file_replace_renames_a_locked_open_file`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/platform/windows.rs
git commit -m "feat(updater): MoveFileExW wrapper + rename-while-open smoke test"
```

### Task 7.2: Implement `WindowsPlatform::apply`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/updater/platform/windows.rs`

- [ ] **Step 1: Write integration test**

Append to the `tests` module:

```rust
    #[test]
    fn apply_replaces_locked_and_unlocked_files() {
        let install = std::env::temp_dir().join(format!("cmx-apply-install-{}", uuid::Uuid::new_v4()));
        let staged = std::env::temp_dir().join(format!("cmx-apply-staged-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&staged).unwrap();
        fs::write(install.join("claude-multiplex.exe"), b"old-exe").unwrap();
        fs::write(install.join("claude-multiplex-hook.exe"), b"old-hook").unwrap();
        fs::write(install.join("README.md"), b"old-readme").unwrap();
        fs::write(install.join("LICENSE"), b"old-license").unwrap();
        fs::write(staged.join("claude-multiplex.exe"), b"new-exe").unwrap();
        fs::write(staged.join("claude-multiplex-hook.exe"), b"new-hook").unwrap();
        fs::write(staged.join("README.md"), b"new-readme").unwrap();
        fs::write(staged.join("LICENSE"), b"new-license").unwrap();

        // Lock the .exe as if it were running.
        let _locked = fs::File::open(install.join("claude-multiplex.exe")).unwrap();

        WindowsPlatform::apply(&staged, &install, "v0.2.0").expect("apply succeeds");

        assert_eq!(fs::read(install.join("claude-multiplex.exe")).unwrap(), b"new-exe");
        assert_eq!(fs::read(install.join("claude-multiplex-hook.exe")).unwrap(), b"new-hook");
        assert_eq!(fs::read(install.join("README.md")).unwrap(), b"new-readme");
        assert_eq!(fs::read(install.join("LICENSE")).unwrap(), b"new-license");
        assert!(install.join("claude-multiplex.exe.old.v0.2.0").exists(), ".old sibling must remain");
        assert!(!install.join(".update-in-progress").exists(), "sentinel must be removed on success");

        drop(_locked);
        fs::remove_dir_all(&install).ok();
        fs::remove_dir_all(&staged).ok();
    }
```

- [ ] **Step 2: Run test, expect compile/fail**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::platform::windows::tests::apply_replaces_locked_and_unlocked_files`
Expected: FAIL (panics in `todo!("Phase 7")`).

- [ ] **Step 3: Implement `apply`**

Replace the `apply` body in `windows.rs`:

```rust
impl UpdaterPlatform for WindowsPlatform {
    fn asset_pattern() -> &'static str { ASSET_PATTERN }
    fn expected_payload() -> &'static [&'static str] { PAYLOAD_FILES }

    fn apply(staged_dir: &Path, install_dir: &Path, tag: &str) -> UpdateResult<()> {
        const LOCKED_FILES: &[&str] = &["claude-multiplex.exe", "claude-multiplex-hook.exe"];
        let sentinel = install_dir.join(".update-in-progress");
        std::fs::write(&sentinel, tag.as_bytes())
            .map_err(|e| UpdateError::FileLock(format!("write sentinel: {e}")))?;

        let mut renamed: Vec<(std::path::PathBuf, std::path::PathBuf)> = Vec::new();
        let rollback = |renamed: &[(std::path::PathBuf, std::path::PathBuf)]| {
            for (orig, dot_old) in renamed.iter().rev() {
                let _ = move_file_replace(dot_old, orig);
            }
        };

        // 1. Rename locked files out of the way.
        for name in LOCKED_FILES {
            let target = install_dir.join(name);
            if target.exists() {
                let dot_old = install_dir.join(format!("{name}.old.{tag}"));
                if let Err(e) = move_file_replace(&target, &dot_old) {
                    rollback(&renamed);
                    return Err(e);
                }
                renamed.push((target, dot_old));
            }
        }

        // 2. Copy every staged file into install_dir.
        let entries = std::fs::read_dir(staged_dir)
            .map_err(|e| UpdateError::FileLock(format!("read staged: {e}")))?;
        for entry in entries.flatten() {
            let from = entry.path();
            let name = entry.file_name();
            let to = install_dir.join(&name);
            if from.is_file() {
                if let Err(e) = std::fs::copy(&from, &to) {
                    rollback(&renamed);
                    let _ = std::fs::remove_file(&sentinel);
                    return Err(UpdateError::FileLock(format!("copy {from:?} → {to:?}: {e}")));
                }
            }
        }

        // 3. Delete sentinel — swap is committed.
        std::fs::remove_file(&sentinel).ok();
        Ok(())
    }

    fn cleanup_residue(_: &Path) -> UpdateResult<()> { todo!("Task 7.3") }
    fn relaunch(_: &Path) -> UpdateResult<()> { todo!("Task 7.4") }
}
```

- [ ] **Step 4: Run test, expect pass**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::platform::windows::tests::apply_replaces_locked_and_unlocked_files`
Expected: PASS.

- [ ] **Step 5: Add a rollback test**

```rust
    #[test]
    fn apply_rolls_back_when_copy_fails() {
        let install = std::env::temp_dir().join(format!("cmx-apply-rb-{}", uuid::Uuid::new_v4()));
        let staged = std::env::temp_dir().join(format!("cmx-apply-rb-st-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&staged).unwrap();
        fs::write(install.join("claude-multiplex.exe"), b"old-exe").unwrap();
        fs::write(install.join("claude-multiplex-hook.exe"), b"old-hook").unwrap();
        fs::write(staged.join("claude-multiplex.exe"), b"new-exe").unwrap();
        fs::write(staged.join("claude-multiplex-hook.exe"), b"new-hook").unwrap();

        // Make install_dir read-only by holding an exclusive lock on the *target*
        // copy path of one file (impossible to test perfectly cross-machine), so
        // instead we delete `install` mid-apply by passing a path that DNE for copy.
        // Simpler: use a staged file that is unreadable (open with exclusive lock).
        let locker = fs::OpenOptions::new()
            .read(true).write(true).create(true).open(staged.join("claude-multiplex-hook.exe")).unwrap();
        // Set permissions so std::fs::copy fails on Windows.
        let mut perms = locker.metadata().unwrap().permissions();
        perms.set_readonly(true);
        drop(locker);
        // The above doesn't reliably fail copy on Windows. Instead remove the
        // staged file altogether — copy will then fail with "file not found".
        fs::remove_file(staged.join("claude-multiplex-hook.exe")).unwrap();

        let err = WindowsPlatform::apply(&staged, &install, "v0.2.0").unwrap_err();
        assert!(matches!(err, UpdateError::FileLock(_)));

        // Originals restored.
        assert_eq!(fs::read(install.join("claude-multiplex.exe")).unwrap(), b"old-exe");
        // Hook may or may not have been deleted depending on copy iteration order;
        // important property is that .exe is back.
        assert!(!install.join("claude-multiplex.exe.old.v0.2.0").exists()
            || fs::read(install.join("claude-multiplex.exe")).unwrap() == b"old-exe");

        let _ = perms;
        fs::remove_dir_all(&install).ok();
        fs::remove_dir_all(&staged).ok();
    }
```

- [ ] **Step 6: Run rollback test**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::platform::windows::tests::apply_rolls_back_when_copy_fails`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/platform/windows.rs
git commit -m "feat(updater): WindowsPlatform::apply — sentinel + rename + copy + rollback"
```

### Task 7.3: Implement `cleanup_residue` + sentinel rollback

**Files:**
- Modify: `claude-multiplex/src-tauri/src/updater/platform/windows.rs`

- [ ] **Step 1: Write the tests**

```rust
    #[test]
    fn cleanup_residue_removes_old_files() {
        let install = std::env::temp_dir().join(format!("cmx-cleanup-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&install).unwrap();
        fs::write(install.join("claude-multiplex.exe"), b"current").unwrap();
        fs::write(install.join("claude-multiplex.exe.old.v0.1.0"), b"old1").unwrap();
        fs::write(install.join("claude-multiplex-hook.exe.old.v0.1.0"), b"old2").unwrap();
        fs::write(install.join("README.md"), b"keep").unwrap();

        WindowsPlatform::cleanup_residue(&install).unwrap();

        assert!(install.join("claude-multiplex.exe").exists());
        assert!(install.join("README.md").exists());
        assert!(!install.join("claude-multiplex.exe.old.v0.1.0").exists());
        assert!(!install.join("claude-multiplex-hook.exe.old.v0.1.0").exists());
        fs::remove_dir_all(&install).ok();
    }

    #[test]
    fn cleanup_residue_rolls_back_when_sentinel_present() {
        let install = std::env::temp_dir().join(format!("cmx-sentinel-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&install).unwrap();
        // Simulate interrupted swap: new files in place, .old sibling present,
        // sentinel still here.
        fs::write(install.join("claude-multiplex.exe"), b"new").unwrap();
        fs::write(install.join("claude-multiplex.exe.old.v0.2.0"), b"old").unwrap();
        fs::write(install.join(".update-in-progress"), b"v0.2.0").unwrap();

        WindowsPlatform::cleanup_residue(&install).unwrap();

        // Rollback: old content restored, .old gone, sentinel gone.
        assert_eq!(fs::read(install.join("claude-multiplex.exe")).unwrap(), b"old");
        assert!(!install.join("claude-multiplex.exe.old.v0.2.0").exists());
        assert!(!install.join(".update-in-progress").exists());
        fs::remove_dir_all(&install).ok();
    }
```

- [ ] **Step 2: Run them, expect failure**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::platform::windows::tests::cleanup_residue`
Expected: FAIL (todo!).

- [ ] **Step 3: Implement `cleanup_residue`**

Replace the `cleanup_residue` body:

```rust
    fn cleanup_residue(install_dir: &Path) -> UpdateResult<()> {
        let sentinel = install_dir.join(".update-in-progress");
        let sentinel_present = sentinel.exists();

        // Find all .old.* siblings.
        let mut old_files: Vec<std::path::PathBuf> = Vec::new();
        if let Ok(entries) = std::fs::read_dir(install_dir) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.contains(".old.") {
                    old_files.push(e.path());
                }
            }
        }

        if sentinel_present && !old_files.is_empty() {
            // Interrupted swap — roll back.
            for dot_old in &old_files {
                let name = dot_old.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if let Some((base, _tag)) = name.split_once(".old.") {
                    let orig = install_dir.join(base);
                    let _ = move_file_replace(dot_old, &orig);
                }
            }
            let _ = std::fs::remove_file(&sentinel);
            return Ok(());
        }

        // Normal cleanup: just delete the .old siblings.
        for dot_old in old_files {
            let _ = std::fs::remove_file(dot_old);
        }
        let _ = std::fs::remove_file(&sentinel);
        Ok(())
    }
```

- [ ] **Step 4: Run tests, expect pass**

Run: `cd claude-multiplex/src-tauri && cargo test --lib updater::platform::windows::tests::cleanup_residue`
Expected: 2 PASS.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/platform/windows.rs
git commit -m "feat(updater): cleanup_residue + sentinel rollback on interrupted swap"
```

### Task 7.4: Implement `relaunch`

**Files:**
- Modify: `claude-multiplex/src-tauri/src/updater/platform/windows.rs`

- [ ] **Step 1: Implement directly (no good unit test — would actually launch a process)**

Replace the `relaunch` body:

```rust
    fn relaunch(install_dir: &Path) -> UpdateResult<()> {
        let exe = install_dir.join("claude-multiplex.exe");
        std::process::Command::new(&exe)
            .current_dir(install_dir)
            .spawn()
            .map_err(|e| UpdateError::LaunchFailed(format!("spawn {exe:?}: {e}")))?;
        Ok(())
    }
```

- [ ] **Step 2: Verify build**

Run: `cd claude-multiplex/src-tauri && cargo check --tests`
Expected: PASS, no remaining `todo!`.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/platform/windows.rs
git commit -m "feat(updater): WindowsPlatform::relaunch"
```

---

## Phase 8 — State machine, commands, wiring

### Task 8.1: UpdaterState + event emission

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/state.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Write the state enum + event helper**

```rust
//! Public state machine. Each transition is broadcast to the frontend as a
//! single Tauri event "updater://state".

use crate::updater::{ReleaseInfo, UpdateError};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

pub const EVENT_NAME: &str = "updater://state";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", content = "data")]
pub enum UpdaterState {
    Idle,
    Checking,
    UpToDate,
    Available(ReleaseInfo),
    Downloading { pct: u8, version: String },
    Verifying,
    Staged { release: ReleaseInfo },
    Applying,
    Applied,
    Failed(UpdateError),
}

static CURRENT: Mutex<Option<UpdaterState>> = Mutex::new(None);
static DISMISSED_THIS_SESSION: Mutex<bool> = Mutex::new(false);

pub fn current() -> UpdaterState {
    CURRENT.lock().unwrap().clone().unwrap_or(UpdaterState::Idle)
}

pub fn set_and_emit(app: &AppHandle, next: UpdaterState) {
    *CURRENT.lock().unwrap() = Some(next.clone());
    if let Err(e) = app.emit(EVENT_NAME, &next) {
        tracing::warn!(error = ?e, "failed to emit updater state");
    }
}

pub fn mark_dismissed_this_session() {
    *DISMISSED_THIS_SESSION.lock().unwrap() = true;
}

pub fn was_dismissed_this_session() -> bool {
    *DISMISSED_THIS_SESSION.lock().unwrap()
}
```

- [ ] **Step 2: Wire into `updater/mod.rs`**

```rust
pub mod state;
pub use state::{UpdaterState, current, set_and_emit, mark_dismissed_this_session, was_dismissed_this_session, EVENT_NAME};
```

- [ ] **Step 3: Verify build**

Run: `cd claude-multiplex/src-tauri && cargo check`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): UpdaterState enum + emit helper + dismiss flag"
```

### Task 8.2: Orchestrator — chain check/download/stage/apply

**Files:**
- Create: `claude-multiplex/src-tauri/src/updater/orchestrator.rs`
- Modify: `claude-multiplex/src-tauri/src/updater/mod.rs`

- [ ] **Step 1: Write the orchestration functions**

```rust
//! Stitches check → download → stage → apply into Tauri-command-callable
//! async flows. Reads runtime context (PAT env var, settings, install dir)
//! and emits state at each transition.

use crate::updater::{
    busy_gate, check, download, stage, state,
    platform::{Impl as PlatformImpl, UpdaterPlatform},
    AssetLink, CheckOutcome, ReleaseInfo, UpdateError, UpdaterState,
};
use tauri::AppHandle;

pub struct RuntimeCtx {
    pub releases_url: String,
    pub pat: String,
    pub current_version: String,
    pub install_dir: std::path::PathBuf,
}

pub fn load_ctx() -> Result<RuntimeCtx, UpdateError> {
    let s = crate::settings::load()
        .map_err(|e| UpdateError::InvalidResponse(format!("settings load: {e}")))?;
    let env_var = s.gitlab_pat_env_var.clone();
    let pat = std::env::var(&env_var)
        .map_err(|_| UpdateError::NotConfigured { env_var: env_var.clone() })?;
    let install_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        .ok_or_else(|| UpdateError::LaunchFailed("could not resolve install dir".into()))?;
    Ok(RuntimeCtx {
        releases_url: s.gitlab_releases_url,
        pat,
        current_version: crate::app_info::version().to_string(),
        install_dir,
    })
}

pub async fn run_check(app: AppHandle) {
    state::set_and_emit(&app, UpdaterState::Checking);
    let ctx = match load_ctx() {
        Ok(c) => c,
        Err(e) => {
            state::set_and_emit(&app, UpdaterState::Failed(e));
            return;
        }
    };
    let outcome = check::check(check::CheckConfig {
        releases_url: &ctx.releases_url,
        pat: &ctx.pat,
        current_version: &ctx.current_version,
    }).await;
    match outcome {
        Ok(CheckOutcome::UpToDate) => state::set_and_emit(&app, UpdaterState::UpToDate),
        Ok(CheckOutcome::Available(r)) => state::set_and_emit(&app, UpdaterState::Available(r)),
        Err(e) => state::set_and_emit(&app, UpdaterState::Failed(e)),
    }
}

pub async fn run_apply(app: AppHandle, busy_check_sessions: Vec<busy_gate::SessionSummary>) {
    // Pre-flight busy gate (first check).
    if let Err(e) = busy_gate::check_safe(&busy_check_sessions) {
        state::set_and_emit(&app, UpdaterState::Failed(e));
        return;
    }
    let release = match state::current() {
        UpdaterState::Available(r) | UpdaterState::Staged { release: r } => r,
        other => {
            state::set_and_emit(&app, UpdaterState::Failed(UpdateError::InvalidResponse(
                format!("apply called in state {other:?}"))));
            return;
        }
    };
    let ctx = match load_ctx() {
        Ok(c) => c,
        Err(e) => { state::set_and_emit(&app, UpdaterState::Failed(e)); return; }
    };
    let asset: AssetLink = match crate::updater::pick_zip_asset(&release, PlatformImpl::asset_pattern()) {
        Some(a) => a.clone(),
        None => {
            state::set_and_emit(&app, UpdaterState::Failed(UpdateError::NoMatchingAsset {
                pattern: PlatformImpl::asset_pattern().to_string()
            }));
            return;
        }
    };
    let sha = crate::updater::parsed_sha256(&release.description);
    state::set_and_emit(&app, UpdaterState::Downloading { pct: 0, version: release.tag_name.clone() });

    let dl = download::download(download::DownloadConfig {
        url: crate::updater::asset_download_url(&asset),
        pat: &ctx.pat,
        tag: &release.tag_name,
        asset_filename: &asset.name,
        expected_sha256: sha.as_deref(),
    }).await;
    let zip_path = match dl {
        Ok(p) => p,
        Err(e) => { state::set_and_emit(&app, UpdaterState::Failed(e)); return; }
    };

    state::set_and_emit(&app, UpdaterState::Verifying);
    let staged = match stage::stage(&zip_path, &release.tag_name, PlatformImpl::expected_payload()) {
        Ok(p) => p,
        Err(e) => { state::set_and_emit(&app, UpdaterState::Failed(e)); return; }
    };

    state::set_and_emit(&app, UpdaterState::Staged { release: release.clone() });

    // Second busy-gate check immediately before apply.
    if let Err(e) = busy_gate::check_safe(&busy_check_sessions) {
        state::set_and_emit(&app, UpdaterState::Failed(e));
        return;
    }

    state::set_and_emit(&app, UpdaterState::Applying);
    if let Err(e) = PlatformImpl::apply(&staged, &ctx.install_dir, &release.tag_name) {
        state::set_and_emit(&app, UpdaterState::Failed(e));
        return;
    }
    if let Err(e) = PlatformImpl::relaunch(&ctx.install_dir) {
        state::set_and_emit(&app, UpdaterState::Failed(e));
        return;
    }
    state::set_and_emit(&app, UpdaterState::Applied);
    // Caller (Tauri command) requests clean exit after this returns.
}
```

- [ ] **Step 2: Wire into `updater/mod.rs`**

```rust
pub mod orchestrator;
```

- [ ] **Step 3: Verify build**

Run: `cd claude-multiplex/src-tauri && cargo check`
Expected: PASS. If `app_info::version()` doesn't exist, run `grep -rn "fn version" claude-multiplex/src-tauri/src/app_info.rs` and use the correct function name.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src-tauri/src/updater/
git commit -m "feat(updater): orchestrator — check/download/stage/apply with busy-gate"
```

### Task 8.3: Tauri commands

**Files:**
- Modify: `claude-multiplex/src-tauri/src/commands.rs`
- Modify: `claude-multiplex/src-tauri/src/lib.rs` (invoke_handler list)

- [ ] **Step 1: Identify the live-session list source**

Run: `grep -n "pub fn \|pub fn snapshot" claude-multiplex/src-tauri/src/state_store.rs`
Read whichever exposes `name` + `state`. We assume it's `state_store::session_summaries() -> Vec<(name, state)>`; rename in the snippet below if different.

- [ ] **Step 2: Append commands to `commands.rs`**

```rust
// ===================== Updater commands =====================

#[tauri::command]
pub async fn updater_check(app: AppHandle) {
    crate::updater::orchestrator::run_check(app).await;
}

#[tauri::command]
pub async fn updater_apply(app: AppHandle) {
    let sessions: Vec<crate::updater::SessionSummary> = state_store::session_summaries()
        .into_iter()
        .map(|(name, state)| crate::updater::SessionSummary { name, state })
        .collect();
    crate::updater::orchestrator::run_apply(app.clone(), sessions).await;
    if matches!(crate::updater::current(), crate::updater::UpdaterState::Applied) {
        // Request clean exit so the new instance the orchestrator spawned can take over.
        crate::lifecycle::request_clean_exit(&app);
    }
}

#[tauri::command]
pub fn updater_dismiss() {
    crate::updater::mark_dismissed_this_session();
}

#[tauri::command]
pub async fn updater_test_connection() -> Result<String, String> {
    let ctx = crate::updater::orchestrator::load_ctx().map_err(|e| e.to_string())?;
    let base = ctx.releases_url
        .split("/projects/").next()
        .ok_or("malformed releases URL")?;
    let url = format!("{base}/user");
    let client = reqwest::Client::builder()
        .user_agent("claude-multiplex-updater")
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(&url).header("PRIVATE-TOKEN", &ctx.pat).send().await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitLab returned HTTP {}", resp.status().as_u16()));
    }
    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(val.get("username").and_then(|v| v.as_str()).unwrap_or("unknown").to_string())
}

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _inject_update_state_for_test(app: AppHandle, state_json: String) -> Result<(), String> {
    let s: crate::updater::UpdaterState = serde_json::from_str(&state_json)
        .map_err(|e| format!("parse: {e}"))?;
    crate::updater::set_and_emit(&app, s);
    Ok(())
}
```

If the function `state_store::session_summaries()` does not exist, add a thin one in `state_store.rs` returning `Vec<(String, String)>` over the live session map. (TDD: write `summaries_returns_name_state_pairs` test against a snapshot before adding the call site.)

- [ ] **Step 3: Register the commands in `lib.rs`**

In `lib.rs`'s `invoke_handler` macro list, add (preserve existing entries):

```rust
                    crate::commands::updater_check,
                    crate::commands::updater_apply,
                    crate::commands::updater_dismiss,
                    crate::commands::updater_test_connection,
                    #[cfg(feature = "test-utils")]
                    crate::commands::_inject_update_state_for_test,
```

If the `invoke_handler` uses `tauri::generate_handler!` block syntax, place the new entries inside that block in the same way existing commands are listed.

- [ ] **Step 4: Verify build**

Run: `cd claude-multiplex/src-tauri && cargo check --features test-utils`
Expected: PASS. Fix any name mismatches surfaced (`session_summaries`, `request_clean_exit`).

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src-tauri/src/commands.rs claude-multiplex/src-tauri/src/lib.rs claude-multiplex/src-tauri/src/state_store.rs
git commit -m "feat(updater): Tauri commands — check/apply/dismiss/test_connection + _inject_for_test"
```

### Task 8.4: Wire startup check + residue cleanup into lifecycle

**Files:**
- Modify: `claude-multiplex/src-tauri/src/lib.rs`

- [ ] **Step 1: In the existing `.setup(|app| { ... })` block, after tracing init, add**

```rust
            // Best-effort cleanup of update residue from a prior run.
            if let Ok(exe) = std::env::current_exe() {
                if let Some(install_dir) = exe.parent() {
                    if let Err(e) = <crate::updater::platform::Impl as crate::updater::platform::UpdaterPlatform>::cleanup_residue(install_dir) {
                        tracing::warn!(error = ?e, "updater residue cleanup failed");
                    }
                }
            }

            // Schedule the startup update check ~5s after launch.
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                if crate::updater::was_dismissed_this_session() { return; }
                crate::updater::orchestrator::run_check(app_handle).await;
            });
```

- [ ] **Step 2: Build + run app sanity-check**

Run: `cd claude-multiplex/src-tauri && cargo build`
Expected: PASS. Don't actually launch the app yet — we still need the frontend in Phase 9.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/src-tauri/src/lib.rs
git commit -m "feat(updater): startup residue cleanup + 5s-deferred update check"
```

---

## Phase 9 — Frontend

### Task 9.1: Update banner component

**Files:**
- Create: `claude-multiplex/src/updater_banner.ts`
- Modify: `claude-multiplex/src/main.ts` (import + init call)
- Modify: `claude-multiplex/index.html` (banner slot)

- [ ] **Step 1: Add the DOM slot**

In `claude-multiplex/index.html`, find the topmost element inside `<body>` and insert as its first child:

```html
<div id="updater-banner" hidden></div>
```

- [ ] **Step 2: Create the component**

```typescript
// claude-multiplex/src/updater_banner.ts
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type ReleaseInfo = { tag_name: string; name: string; description: string };
type UpdaterState =
  | { kind: "Idle" }
  | { kind: "Checking" }
  | { kind: "UpToDate" }
  | { kind: "Available"; data: ReleaseInfo }
  | { kind: "Downloading"; data: { pct: number; version: string } }
  | { kind: "Verifying" }
  | { kind: "Staged"; data: { release: ReleaseInfo } }
  | { kind: "Applying" }
  | { kind: "Applied" }
  | { kind: "Failed"; data: { kind: string; data?: unknown } };

const EVENT = "updater://state";

function el(): HTMLElement {
  const e = document.getElementById("updater-banner");
  if (!e) throw new Error("updater-banner slot missing");
  return e;
}

function render(state: UpdaterState): void {
  const root = el();
  root.classList.add("updater-banner");
  switch (state.kind) {
    case "Idle":
    case "Checking":
    case "UpToDate":
      root.hidden = true;
      root.innerHTML = "";
      return;
    case "Available": {
      root.hidden = false;
      root.innerHTML = `
        <span>claude-multiplex ${escapeText(state.data.tag_name)} is available</span>
        <button class="updater-whats-new">What's new</button>
        <button class="updater-apply">Update now</button>
        <button class="updater-later">Later</button>
      `;
      root.querySelector(".updater-apply")?.addEventListener("click", () => invoke("updater_apply"));
      root.querySelector(".updater-later")?.addEventListener("click", () => {
        invoke("updater_dismiss"); root.hidden = true;
      });
      root.querySelector(".updater-whats-new")?.addEventListener("click", () => {
        showWhatsNew(state.data);
      });
      return;
    }
    case "Downloading": {
      root.hidden = false;
      root.innerHTML = `<span>Downloading ${escapeText(state.data.version)}… ${state.data.pct}%</span>`;
      return;
    }
    case "Verifying":
      root.hidden = false;
      root.innerHTML = `<span>Verifying download…</span>`;
      return;
    case "Staged":
      root.hidden = false;
      root.innerHTML = `
        <span>Update ready</span>
        <button class="updater-restart">Restart now</button>
        <button class="updater-later">Restart later</button>
      `;
      root.querySelector(".updater-restart")?.addEventListener("click", () => invoke("updater_apply"));
      root.querySelector(".updater-later")?.addEventListener("click", () => { invoke("updater_dismiss"); root.hidden = true; });
      return;
    case "Applying":
      root.hidden = false;
      root.innerHTML = `<span>Updating files… do not close the app</span>`;
      return;
    case "Applied":
      root.hidden = false;
      root.innerHTML = `<span>Update applied — restarting…</span>`;
      return;
    case "Failed":
      root.hidden = false;
      root.innerHTML = renderFailed(state.data);
      const retry = root.querySelector(".updater-retry");
      retry?.addEventListener("click", () => invoke("updater_check"));
      const dismiss = root.querySelector(".updater-dismiss");
      dismiss?.addEventListener("click", () => { invoke("updater_dismiss"); root.hidden = true; });
      return;
  }
}

function renderFailed(err: { kind: string; data?: any }): string {
  switch (err.kind) {
    case "NotConfigured":
      return `<span>Update check is off — no GitLab PAT found in env var ${escapeText(err.data?.env_var ?? "")}.</span>
        <button class="updater-dismiss">Dismiss</button>`;
    case "NetworkError":
      return `<span>Couldn't reach GitLab. Check your connection.</span>
        <button class="updater-retry">Retry</button>`;
    case "AuthError":
      return `<span>GitLab rejected your token (HTTP ${err.data?.status}). Fix your PAT in Settings → Advanced.</span>
        <button class="updater-retry">Retry</button>`;
    case "ChecksumMismatch":
      return `<span>Download was corrupted or tampered with.</span>
        <button class="updater-retry">Retry</button>`;
    case "SessionsBusy": {
      const items = (err.data as Array<[string, string]>) ?? [];
      const names = items.map(([n, s]) => `${escapeText(n)} (${escapeText(s)})`).join(", ");
      return `<span>Update paused — these sessions are still working: ${names}.</span>
        <button class="updater-retry">Try again now</button>`;
    }
    case "FileLock":
      return `<span>Couldn't replace files — antivirus may be holding them.</span>
        <button class="updater-retry">Retry</button>`;
    case "LaunchFailed":
      return `<span>Update applied, but couldn't relaunch. Close the app and reopen <code>claude-multiplex.exe</code>.</span>`;
    default:
      return `<span>Update error: ${escapeText(err.kind)}</span>
        <button class="updater-dismiss">Dismiss</button>`;
  }
}

function showWhatsNew(r: ReleaseInfo): void {
  const text = r.description || "(no release notes)";
  alert(text);
}

function escapeText(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
}

export async function initUpdaterBanner(): Promise<void> {
  await listen<UpdaterState>(EVENT, (e) => render(e.payload));
}
```

- [ ] **Step 3: Call from `main.ts`**

Find the existing `main.ts` initialisation chain (probably near the bottom of `main.ts`, after `waitForAppReady`-equivalent calls), and add:

```typescript
import { initUpdaterBanner } from "./updater_banner";

// ... in the existing async init, alongside other init calls:
await initUpdaterBanner();
```

- [ ] **Step 4: Add minimal styles**

In `claude-multiplex/src/style.css` (or whichever stylesheet is loaded by `index.html`), append:

```css
.updater-banner {
  position: sticky; top: 0; z-index: 1000;
  display: flex; gap: 8px; align-items: center;
  padding: 8px 12px;
  background: #2a2c33;
  color: #e8e8e8;
  border-bottom: 1px solid #3a3c43;
  font: 13px system-ui, sans-serif;
}
.updater-banner button { margin-left: 4px; }
```

- [ ] **Step 5: Build + verify the frontend bundles**

Run: `cd claude-multiplex && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add claude-multiplex/src/updater_banner.ts claude-multiplex/src/main.ts claude-multiplex/index.html claude-multiplex/src/style.css
git commit -m "feat(updater): UpdateBanner component + main.ts wiring + styles"
```

### Task 9.2: Settings → Advanced → Updates section

**Files:**
- Modify: the Settings modal source file (run `grep -rn "Advanced\|advanced-section" claude-multiplex/src/ | head -10` to locate; likely under `claude-multiplex/src/modals/`)

- [ ] **Step 1: Locate the Advanced section markup**

Run: `grep -rn "advanced\|Advanced" claude-multiplex/src/modals/ 2>/dev/null | head -20`. Read the matched file and find where the existing Advanced section is rendered (Open log folder, Uninstall hooks, etc.).

- [ ] **Step 2: Inject the Updates subsection**

After the last existing Advanced field row and before the modal close, add:

```html
<div class="updater-settings">
  <h3>Updates</h3>
  <label>
    GitLab PAT env var:
    <input id="settings-gitlab-pat-env" type="text" />
    <span class="pat-status" id="settings-gitlab-pat-status"></span>
  </label>
  <label>
    Releases URL:
    <input id="settings-gitlab-releases-url" type="text" />
  </label>
  <button id="settings-test-connection">Test connection</button>
  <button id="settings-check-now">Check for updates now</button>
  <p class="last-check" id="settings-last-check"></p>
</div>
```

Wire the inputs through the existing settings load/save flow (same pattern as `default_model`, `default_effort`). On load, populate; on change, persist via the existing `save_settings` Tauri command.

The PAT-status span shows live detection (last-4 fingerprint or "✗ not set"). Implement as:

```typescript
async function refreshPatStatus(envVar: string) {
  // Frontend can read process.env? No — must round-trip through Rust.
  // Use updater_test_connection's NotConfigured path: if it returns
  // NotConfigured, show "✗ not set"; on any other result we know it's set
  // (and the result tells us if it's valid).
  try {
    const username = await invoke<string>("updater_test_connection");
    document.getElementById("settings-gitlab-pat-status")!.textContent =
      `✓ Connected as ${username}`;
  } catch (msg) {
    document.getElementById("settings-gitlab-pat-status")!.textContent =
      String(msg).includes("not set") ? "✗ Not set in your environment"
                                      : `✗ ${msg}`;
  }
}
```

The "Check for updates now" button calls `invoke("updater_check")`.

- [ ] **Step 3: Build frontend**

Run: `cd claude-multiplex && npm run build`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add claude-multiplex/src/modals/
git commit -m "feat(updater): Settings → Advanced → Updates UI"
```

### Task 9.3: Wizard step + smoke-spec update

**Files:**
- Modify: the wizard source (likely `claude-multiplex/src/wizard.ts` or under `claude-multiplex/src/modals/`)
- Modify: `claude-multiplex/e2e/specs/app-smoke.e2e.ts`

- [ ] **Step 1: Locate wizard step definitions**

Run: `grep -n "wizard-step-num\|step.*=.*[0-9]\|steps\\.length" claude-multiplex/src/ -r 2>/dev/null | head`. Open the file that owns the step array.

- [ ] **Step 2: Insert a new step "GitLab updates"**

Insert AFTER the existing "model/grid/notify" step (currently step 4 per spec smoke walk) and BEFORE the install-hooks step. New step content:

```
Title: GitLab updates
Body:  claude-multiplex can check GitLab for new releases. We read your
       Personal Access Token from an environment variable so we never
       store it in this app's settings.

       Env var name: [ GITLABMCP_PAT          ]   ✓ detected / ✗ not set
       Releases URL: [ https://gitlab.com/... ]

       [ Skip — set up later ]               [ Next ]
```

Persist `gitlab_pat_env_var` and `gitlab_releases_url` via the same per-step save mechanism the wizard already uses for other settings.

- [ ] **Step 3: Update the smoke spec for 7 steps**

In `app-smoke.e2e.ts`:

- Change the docstring (line 29) from `Setup wizard (6 steps, ...)` to `Setup wizard (7 steps, ...)`.
- Add a new wizard-step assertion block between the existing step 4 (model/grid/notify) and step 5 (currently install-hooks). It should:
  - assert `.wizard-step-num` reads `5`
  - click any "Next/Skip" affordance to advance
- Renumber the remaining step-counter assertions: existing 5 → 6, 6 → 7.
- Update the "step 6 button reads Finish" assertion at line 137 to "step 7 button reads Finish".

A worked diff outline for the smoke spec:

```ts
// old:
expect(await $(".wizard-step-num").getText()).to.equal("5");
// new (inserted before existing 5):
expect(await $(".wizard-step-num").getText(), "wizard step 5 — GitLab updates").to.equal("5");
await $(".wizard-skip").click();           // or .wizard-next if Next is preferred
expect(await $(".wizard-step-num").getText(), "wizard step 6 — install-hooks").to.equal("6");
// ... etc
expect(await $(".wizard-next").getText(), "step 7 button reads Finish").to.equal("Finish");
```

- [ ] **Step 4: Build + run the smoke spec**

Run: `cd claude-multiplex && npm run build && cd e2e && npm run e2e:smoke:positive`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add claude-multiplex/src/ claude-multiplex/e2e/specs/app-smoke.e2e.ts
git commit -m "feat(updater): wizard step for GitLab updates + smoke spec to 7 steps"
```

---

## Phase 10 — E2E test surface

### Task 10.1: Extend `writeTestSettings` to suppress the updater

**Files:**
- Modify: `claude-multiplex/e2e/helpers/spawn.ts`

- [ ] **Step 1: Update the helper**

In `claude-multiplex/e2e/helpers/spawn.ts`, change the signature of `writeTestSettings` to accept an optional `enableUpdater` flag and default `gitlab_pat_env_var` to a guaranteed-unset name:

```typescript
export function writeTestSettings(opts: {
  cmd: string;
  defaultArgs?: string[];
  defaultCwd?: string | null;
  suppressWizardAndTutorial?: boolean;
  /** Default false. When false, the updater check resolves to NotConfigured
   *  silently. Set true only for specs that exercise the updater UI. */
  enableUpdater?: boolean;
}): void {
  const suppress = opts.suppressWizardAndTutorial !== false;
  const settings: Record<string, unknown> = {
    default_cmd: opts.cmd,
    default_model: "",
    default_args: opts.defaultArgs ?? [],
    default_cwd: opts.defaultCwd ?? null,
    terminal_cmd: "cmd.exe",
    terminal_args: [],
    wizard_completed: suppress,
    tutorial_completed: true,
    gitlab_pat_env_var: opts.enableUpdater ? "GITLABMCP_PAT" : "CMX_TEST_NO_UPDATER_PAT",
  };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings));
}
```

The seed-settings block lower in the same file (`wizard_completed: true, tutorial_completed: true`) gets the same `gitlab_pat_env_var: "CMX_TEST_NO_UPDATER_PAT"` line added so untouched specs also stay silent.

- [ ] **Step 2: Run the existing smoke spec to confirm no regression**

Run: `cd claude-multiplex/e2e && npm run e2e:smoke:positive`
Expected: PASS (banner doesn't appear; existing assertions unchanged).

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/helpers/spawn.ts
git commit -m "test(updater): suppress updater in writeTestSettings via unset env var"
```

### Task 10.2: New e2e spec for the banner

**Files:**
- Create: `claude-multiplex/e2e/specs/updater-banner.e2e.ts`

- [ ] **Step 1: Write the spec**

```typescript
import { browser, $ } from "@wdio/globals";
import { expect } from "chai";
import { resetTestState, writeTestSettings, waitForAppReady } from "../helpers/spawn";

void browser;

describe("Updater banner (test-utils inject)", () => {
  beforeEach(() => {
    resetTestState();
    writeTestSettings({ cmd: "cmd.exe" });
  });

  it("renders Available banner with Update Now button", async function () {
    this.timeout(60000);
    await waitForAppReady();
    const state = JSON.stringify({
      kind: "Available",
      data: {
        tag_name: "v0.2.0",
        name: "v0.2.0",
        description: "sha256: " + "a".repeat(64),
        assets: { links: [] },
      },
    });
    await browser.executeAsync((s, done) => {
      // @ts-ignore — Tauri global
      window.__TAURI__.core.invoke("_inject_update_state_for_test", { stateJson: s }).then(done, done);
    }, state);
    await $("#updater-banner").waitForExist({ timeout: 5000 });
    expect(await $("#updater-banner .updater-apply").getText()).to.equal("Update now");
    expect(await $("#updater-banner").getText()).to.include("v0.2.0");
  });

  it("renders SessionsBusy with session names + states", async function () {
    this.timeout(60000);
    await waitForAppReady();
    const state = JSON.stringify({
      kind: "Failed",
      data: { kind: "SessionsBusy", data: [["api-refactor", "processing"]] },
    });
    await browser.executeAsync((s, done) => {
      // @ts-ignore
      window.__TAURI__.core.invoke("_inject_update_state_for_test", { stateJson: s }).then(done, done);
    }, state);
    await $("#updater-banner").waitForExist({ timeout: 5000 });
    const text = await $("#updater-banner").getText();
    expect(text).to.include("api-refactor");
    expect(text).to.include("processing");
  });
});
```

- [ ] **Step 2: Run the new spec**

Run: `cd claude-multiplex/e2e && npx wdio run wdio.conf.ts --spec specs/updater-banner.e2e.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/e2e/specs/updater-banner.e2e.ts
git commit -m "test(updater): e2e — banner renders Available + SessionsBusy via inject"
```

---

## Phase 11 — Release pipeline

### Task 11.1: `publish-release.ps1`

**Files:**
- Create: `claude-multiplex/scripts/publish-release.ps1`

- [ ] **Step 1: Write the script**

```powershell
#!/usr/bin/env pwsh
# Publish a GitLab Release for the current version.
# Prereq: build-release.ps1 has run AND the resulting zip + version bump are
# already committed AND pushed to origin/main.
# Reads $env:GITLAB_RELEASE_TOKEN (needs `api` scope).

[CmdletBinding()]
param(
    [string]$Notes = "",
    [string]$ProjectPath = "appliedsystems/experimental/europe/claude-multiplex"
)

$ErrorActionPreference = "Stop"

$tauriConf = Get-Content -Raw "src-tauri/tauri.conf.json" | ConvertFrom-Json
$version = $tauriConf.version
$tag = "v$version"
$zipName = "claude-multiplex-v$version-windows-x64.zip"
$zipPath = "../dist-release/$zipName"

if (-not (Test-Path $zipPath)) {
    throw "Zip not found at $zipPath — run build-release.ps1 first."
}

$token = $env:GITLAB_RELEASE_TOKEN
if ([string]::IsNullOrEmpty($token)) {
    throw "GITLAB_RELEASE_TOKEN env var is not set."
}

# Verify the working commit is pushed.
$head = (git rev-parse HEAD).Trim()
$remoteHead = (git rev-parse origin/main).Trim()
if ($head -ne $remoteHead) {
    throw "HEAD ($head) is not equal to origin/main ($remoteHead). Push first."
}

# SHA-256 of the zip.
$sha = (Get-FileHash -Algorithm SHA256 $zipPath).Hash.ToLower()

$encodedPath = [System.Net.WebUtility]::UrlEncode($ProjectPath)
$apiBase = "https://gitlab.com/api/v4/projects/$encodedPath"
$headers = @{ "PRIVATE-TOKEN" = $token }

# Refuse to overwrite an existing tag.
try {
    $existing = Invoke-RestMethod -Method Get -Headers $headers -Uri "$apiBase/repository/tags/$tag" -ErrorAction Stop
    if ($existing) {
        throw "Tag $tag already exists. Bump the version and try again."
    }
} catch [System.Net.WebException] {
    # 404 = tag absent = good.
}

# Create the tag.
Invoke-RestMethod -Method Post -Headers $headers `
    -Uri "$apiBase/repository/tags?tag_name=$tag&ref=$head" | Out-Null

# Compose the release body.
$rawAssetUrl = "https://gitlab.com/$ProjectPath/-/raw/main/dist-release/$zipName"
$description = "sha256: $sha`n`n$Notes".Trim()

$body = @{
    name        = $tag
    tag_name    = $tag
    description = $description
    assets      = @{
        links = @(@{
            name = $zipName
            url  = $rawAssetUrl
            link_type = "package"
        })
    }
} | ConvertTo-Json -Depth 5

Invoke-RestMethod -Method Post -Headers ($headers + @{ "Content-Type" = "application/json" }) `
    -Uri "$apiBase/releases" -Body $body | Out-Null

Write-Host "Published $tag with sha256 $sha"
```

- [ ] **Step 2: Smoke-check syntactically**

Run: `pwsh -NoProfile -Command "Get-Command -Syntax claude-multiplex/scripts/publish-release.ps1"`
Expected: prints the param block; no parse errors.

- [ ] **Step 3: Commit**

```bash
git add claude-multiplex/scripts/publish-release.ps1
git commit -m "feat(updater): publish-release.ps1 — cuts GitLab Release with SHA-256"
```

### Task 11.2: Release-process docs

**Files:**
- Modify: `README.md` OR create `docs/release-process.md` (check which exists or fits the project style)

- [ ] **Step 1: Document the new per-release workflow**

Add a section to whichever file is the canonical release doc:

```markdown
## Releasing

1. Bump `claude-multiplex/src-tauri/tauri.conf.json` `version`.
2. From `claude-multiplex/`, run `pwsh scripts/build-release.ps1` — produces
   `dist-release/claude-multiplex-v<ver>-windows-x64.zip`.
3. Commit the version bump + new zip; push to origin/main.
4. Set `$env:GITLAB_RELEASE_TOKEN` to a PAT with `api` scope.
5. From `claude-multiplex/`, run `pwsh scripts/publish-release.ps1 -Notes "What's new in this version..."`.
6. The next time any user with `GITLABMCP_PAT` set opens the app, the
   updater banner will appear ~5 s after launch.
```

- [ ] **Step 2: Commit**

```bash
git add README.md docs/release-process.md
git commit -m "docs(updater): release workflow with publish-release.ps1"
```

---

## Self-Review

After completing all phases, verify against the spec:

**Spec coverage:**

| Spec section | Implementing task(s) |
|---|---|
| §2 user-facing flow | 8.4 (startup check), 9.1 (banner), 8.3 (apply command) |
| §3 architecture / state machine | 8.1 (state), 8.2 (orchestrator) |
| §4 module layout | 2.1–2.3 |
| §5 the swap (Windows) | 7.1–7.4 |
| §6 components — Rust | 2.1–2.3, 3.1, 4.1, 5.1, 6.1, 7.x, 8.1–8.3 |
| §6 components — Frontend | 9.1, 9.2, 9.3 |
| §6 settings additions | 1.1, 1.2 |
| §7 busy gate | 6.1, 8.2 (called twice) |
| §8 banner state UX | 9.1 |
| §8 Settings → Advanced → Updates | 9.2 |
| §9 wizard step | 9.3 |
| §10 testing | 2.x, 3.1, 4.1, 5.1, 6.1, 7.x, 10.2 |
| §11 test infra impact | 10.1, 10.2 |
| §12 migration (none) | 1.1, 1.2 (serde defaults only) |
| §15 release pipeline | 11.1, 11.2 |

**Placeholders:** none — every code block is concrete.

**Type consistency:** `UpdaterState`, `UpdateError`, `ReleaseInfo`, `SessionSummary` names match across tasks. Banner state-kind strings match the Rust serde tag.

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-05-12-gitlab-updater.md`. Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?
