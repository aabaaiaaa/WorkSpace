pub mod commands;
pub mod dispatch;
pub mod hook_server;
pub mod job_object;
pub mod lifecycle;
pub mod paths;
pub mod persistence;
pub mod pty;
pub mod scrollback;
pub mod settings_patcher;
pub mod state_store;
pub mod tracing_init;

use std::sync::Arc;
use state_store::Store;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Arc::new(Store::new()))
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::close_session,
            commands::install_hooks,
            commands::uninstall_hooks,
            commands::hooks_health,
            commands::mark_interrupt,
            commands::list_sessions,
            commands::mark_session_ready,
            commands::get_scrollback,
            commands::resume_session,
        ])
        .setup(|app| {
            // Initialize tracing first so subsequent setup work logs through it.
            let guard = match crate::tracing_init::init() {
                Ok(g) => g,
                Err(e) => {
                    eprintln!("[setup] tracing_init failed: {e:?} — continuing without log file");
                    // Construct a minimal stderr-only fallback subscriber so
                    // tracing macros still produce output.
                    tracing_subscriber::fmt::try_init().ok();
                    return Ok(());
                }
            };
            app.manage(crate::tracing_init::HeldGuard(guard));

            tracing::info!("setup: tracing subscriber initialized");

            let app_handle = app.handle().clone();
            let store: tauri::State<Arc<Store>> = app.state();
            let store_arc = store.inner().clone();

            let emit_handle = app_handle.clone();
            let emit: hook_server::EmitFn = Arc::new(move |change| {
                let event_name = format!("session:state:{}", change.session_id);
                if let Err(e) = emit_handle.emit(&event_name, &change) {
                    tracing::warn!(error = ?e, event = %event_name, "emit failed");
                }
            });
            // Manage a clone so commands.rs can inject it via
            // `tauri::State<'_, hook_server::EmitFn>`. The original `emit`
            // still moves into the hook_server::start spawn task below.
            app.manage(emit.clone());

            let removed_emit_handle = app_handle.clone();
            let removed_emit: lifecycle::RemovedEmit = Arc::new(move |session_id: &str| {
                let payload = serde_json::json!({ "session_id": session_id });
                if let Err(e) = removed_emit_handle.emit("session:removed", &payload) {
                    tracing::warn!(error = ?e, session_id = %session_id, "session:removed emit failed");
                }
            });
            let removed_emit_for_server = removed_emit.clone();
            app.manage(removed_emit);

            tracing::info!("setup: spawning hook_server::start task");
            tauri::async_runtime::spawn(async move {
                tracing::info!("hook_server::start task entering");
                match hook_server::start(store_arc, emit, removed_emit_for_server).await {
                    Ok(handle) => tracing::info!(port = handle.port, "hook_server started"),
                    Err(e) => tracing::error!(error = ?e, "hook_server FAILED to start"),
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
