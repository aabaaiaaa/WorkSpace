//! Tracing subscriber bootstrap. Layered subscriber:
//!   - File layer (always on): %LOCALAPPDATA%/ClaudeMultiplex/logs/claude-multiplex.log
//!     with daily rotation via tracing-appender, ANSI off.
//!   - Stderr layer (debug builds only): visible in `npm run tauri dev` console.
//! EnvFilter honors `RUST_LOG`; defaults to `info`.
//!
//! Returns the WorkerGuard from `tracing_appender::non_blocking` — the caller
//! (lib.rs `setup`) must keep it alive for the app lifetime via app.manage()
//! so buffered writes flush on app exit.

use anyhow::Result;
use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

pub fn init() -> Result<WorkerGuard> {
    let log_dir = crate::paths::log_dir()?;
    let file_appender = tracing_appender::rolling::daily(&log_dir, "claude-multiplex.log");
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);

    let env_filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(non_blocking)
        .with_ansi(false)
        .with_target(true);

    #[cfg(debug_assertions)]
    let stderr_layer = Some(
        tracing_subscriber::fmt::layer()
            .with_writer(std::io::stderr)
            .with_ansi(true),
    );
    #[cfg(not(debug_assertions))]
    let stderr_layer: Option<tracing_subscriber::fmt::Layer<_>> = None;

    tracing_subscriber::registry()
        .with(env_filter)
        .with(file_layer)
        .with(stderr_layer)
        .init();

    Ok(guard)
}

/// Newtype wrapper so we can `app.manage(HeldGuard(guard))` — Tauri's manage
/// requires the type to implement `Send + Sync + 'static`, which the bare
/// WorkerGuard does, but newtype-wrapping keeps the type alias intentional
/// and lets us add Drop logging later if needed.
pub struct HeldGuard(pub WorkerGuard);
