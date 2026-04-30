mod commands;
mod paths;
mod pty;

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::spawn_pty,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::cache_pasted_image,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
