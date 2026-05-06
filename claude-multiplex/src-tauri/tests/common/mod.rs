//! Shared helper for integration tests. Mirrors src/test_utils.rs but lives in
//! tests/ because Rust's test harness can't reach `#[cfg(test)]` items in src/.

use std::sync::Mutex;
use tempfile::TempDir;

static LOCALAPPDATA_LOCK: Mutex<()> = Mutex::new(());

pub fn with_tmp_local_appdata<F: FnOnce()>(f: F) {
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
