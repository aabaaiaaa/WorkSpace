//! Shared test helpers. Compiled only under `#[cfg(test)]` so it doesn't ship
//! in release builds.

#![cfg(test)]

use std::sync::Mutex;
use tempfile::TempDir;

/// Process-global lock serializing tests that mutate `LOCALAPPDATA`. Without
/// this, parallel tests in the same binary can race on the env var and one
/// test's tempdir override is observed by another.
static LOCALAPPDATA_LOCK: Mutex<()> = Mutex::new(());

/// Run `f` with `LOCALAPPDATA` pointing at a fresh tempdir. Restores the prior
/// value after `f` returns, even if `f` panics. Serialized across parallel
/// tests via `LOCALAPPDATA_LOCK`.
pub fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
    // Recover from a poisoned lock (a previous test panicked while holding it);
    // the env restore in our own logic means the inner state is consistent.
    let _guard = LOCALAPPDATA_LOCK.lock().unwrap_or_else(|p| p.into_inner());

    let dir = TempDir::new().expect("tempdir");
    let prev = std::env::var("LOCALAPPDATA").ok();
    std::env::set_var("LOCALAPPDATA", dir.path());

    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));

    match prev {
        Some(v) => std::env::set_var("LOCALAPPDATA", v),
        None => std::env::remove_var("LOCALAPPDATA"),
    }

    if let Err(e) = result {
        std::panic::resume_unwind(e);
    }
}
