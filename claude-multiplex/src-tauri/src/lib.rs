pub mod commands;
pub mod dispatch;
pub mod hook_server;
pub mod job_object;
pub mod lifecycle;
pub mod paths;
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
            commands::pty_kill,
            commands::install_hooks,
            commands::uninstall_hooks,
            commands::verify_hooks,
            commands::hooks_health,
            commands::mark_interrupt,
            commands::list_sessions,
            commands::mark_session_ready,
        ])
        .setup(|app| {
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

            let removed_emit_handle = app_handle.clone();
            let removed_emit: lifecycle::RemovedEmit = Arc::new(move |session_id: &str| {
                let payload = serde_json::json!({ "session_id": session_id });
                if let Err(e) = removed_emit_handle.emit("session:removed", &payload) {
                    tracing::warn!(error = ?e, session_id = %session_id, "session:removed emit failed");
                }
            });
            let removed_emit_for_server = removed_emit.clone();
            app.manage(removed_emit);

            eprintln!("[setup] spawning hook_server::start task");
            tauri::async_runtime::spawn(async move {
                eprintln!("[setup] hook_server::start task entering");
                match hook_server::start(store_arc, emit, removed_emit_for_server).await {
                    Ok(handle) => eprintln!("[setup] hook_server started on port {}", handle.port),
                    Err(e) => eprintln!("[setup] hook_server FAILED to start: {e:?}"),
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
