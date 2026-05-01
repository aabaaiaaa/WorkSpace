mod commands;
mod hook_server;
mod paths;
mod pty;
mod state_store;

use state_store::Store;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Store::new())
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
