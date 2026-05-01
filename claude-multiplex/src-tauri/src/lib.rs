pub mod commands;
pub mod hook_server;
pub mod paths;
pub mod pty;
pub mod settings_patcher;
pub mod state_store;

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

            tauri::async_runtime::spawn(async move {
                match hook_server::start(store_arc, emit).await {
                    Ok(handle) => tracing::info!(port = handle.port, "hook server started"),
                    Err(e) => tracing::error!(error = ?e, "hook server failed to start"),
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
