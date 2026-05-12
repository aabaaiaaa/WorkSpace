pub mod app_info;
pub mod claude_detect;
pub mod commands;
pub mod dispatch;
pub mod hook_server;
pub mod job_object;
pub mod layout_state;
pub mod repos_state;
mod scan_roots_state;
mod panel_state;
mod repos;
mod tray;
pub mod lifecycle;
pub mod paths;
pub mod persistence;
pub mod pty;
pub mod scrollback;
pub mod settings;
pub mod settings_patcher;
pub mod state_store;
pub mod start_menu;
pub mod taskbar;
pub mod terminal;
pub mod test_utils;
pub mod tracing_init;

use std::sync::Arc;
use state_store::Store;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(Store::new()))
        .invoke_handler({
            #[cfg(feature = "test-utils")]
            {
                tauri::generate_handler![
                    crate::app_info::get_app_info,
                    crate::app_info::get_log_dir,
                    crate::claude_detect::detect_claude_cli,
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
                    commands::get_settings,
                    commands::save_settings,
                    commands::get_layout_state,
                    commands::save_layout_state,
                    commands::_last_spawn_args_for_test,
                    commands::reset_session_state_for_test,
                    crate::repos::list_repos,
                    crate::repos::add_folder,
                    crate::repos::remove_repo,
                    crate::repos::list_subdirs,
                    crate::repos::scan_for_repos,
                    crate::repos::list_scan_roots,
                    crate::repos::refresh_all_scan_roots,
                    crate::repos::remove_scan_root,
                    crate::repos::get_panel_state,
                    crate::repos::save_panel_state,
                    crate::repos::path_exists,
                    crate::repos::open_in_file_explorer,
                    crate::tray::set_attention_count,
                    crate::tray::_last_attention_count_for_test,
                    crate::terminal::open_terminal,
                    crate::terminal::_last_terminal_spawn_for_test,
                    crate::taskbar::flash_taskbar,
                    crate::claude_detect::_force_claude_detection_for_test,
                ]
            }
            #[cfg(not(feature = "test-utils"))]
            {
                tauri::generate_handler![
                    crate::app_info::get_app_info,
                    crate::app_info::get_log_dir,
                    crate::claude_detect::detect_claude_cli,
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
                    commands::get_settings,
                    commands::save_settings,
                    commands::get_layout_state,
                    commands::save_layout_state,
                    crate::repos::list_repos,
                    crate::repos::add_folder,
                    crate::repos::remove_repo,
                    crate::repos::list_subdirs,
                    crate::repos::scan_for_repos,
                    crate::repos::list_scan_roots,
                    crate::repos::refresh_all_scan_roots,
                    crate::repos::remove_scan_root,
                    crate::repos::get_panel_state,
                    crate::repos::save_panel_state,
                    crate::repos::path_exists,
                    crate::repos::open_in_file_explorer,
                    crate::tray::set_attention_count,
                    crate::terminal::open_terminal,
                    crate::taskbar::flash_taskbar,
                ]
            }
        })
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

            // Plan 11: register AppUserModelID so Windows toast notifications
            // attribute to claude-multiplex (and don't get silently dropped on
            // portable builds without an installer-registered shortcut).
            #[cfg(target_os = "windows")]
            unsafe {
                use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
                let aumid: Vec<u16> = "com.claudemultiplex.app\0".encode_utf16().collect();
                let hr = SetCurrentProcessExplicitAppUserModelID(aumid.as_ptr());
                if hr != 0 {
                    tracing::warn!(hr, "SetCurrentProcessExplicitAppUserModelID failed");
                } else {
                    tracing::info!("AppUserModelID registered: com.claudemultiplex.app");
                }
            }

            // Plan 11 T39: install/refresh the Start Menu shortcut with the
            // AUMID baked in as a shell property.  Without this the OS drops
            // toasts on portable (non-installed) builds.  Run on a thread so
            // it never blocks startup.
            #[cfg(target_os = "windows")]
            {
                std::thread::spawn(|| {
                    const AUMID: &str = "com.claudemultiplex.app";
                    match crate::start_menu::install_or_refresh_shortcut(AUMID) {
                        Ok(true)  => tracing::info!("start_menu: shortcut created/updated"),
                        Ok(false) => tracing::info!("start_menu: shortcut already up-to-date"),
                        Err(e)    => tracing::warn!(error = %e, "start_menu: shortcut install failed (best-effort)"),
                    }
                });
            }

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

            // Hydrate persisted sessions from disk. Each becomes a Resumable
            // row in the sidebar; the user clicks the row body to resume.
            match crate::persistence::load_all() {
                Ok(records) => {
                    let mut sessions = store.inner().sessions.lock().expect("store mutex");
                    let count = records.len();
                    for p in records {
                        let info = commands::SessionInfo {
                            session_id: p.session_id.clone(),
                            name: p.name.clone(),
                            state: state_store::State::Resumable,
                            claude_session_id: p.claude_session_id.clone(),
                            last_event_at_ms: p.last_event_at_ms,
                        };
                        let record = state_store::SessionRecord {
                            state: state_store::State::Resumable,
                            last_event_at_ms: p.last_event_at_ms,
                            claude_session_id: p.claude_session_id,
                            name: p.name,
                            cwd: p.cwd,
                            cmd: p.cmd,
                            args: p.args,
                            env: p.env,
                            live: None,
                        };
                        sessions.insert(p.session_id.clone(), record);
                        if let Err(e) = app_handle.emit("session:added", &info) {
                            tracing::warn!(error = ?e, "session:added (hydrate) emit failed");
                        }
                    }
                    drop(sessions);  // release lock before async spawn below
                    tracing::info!(count, "hydrated persisted sessions");
                }
                Err(e) => tracing::warn!(error = ?e, "persistence::load_all failed"),
            }

            tracing::info!("setup: spawning hook_server::start task");
            tauri::async_runtime::spawn(async move {
                tracing::info!("hook_server::start task entering");
                match hook_server::start(store_arc, emit, removed_emit_for_server).await {
                    Ok(handle) => tracing::info!(port = handle.port, "hook_server started"),
                    Err(e) => tracing::error!(error = ?e, "hook_server FAILED to start"),
                }
            });

            // Plan 10: initialize the system tray.
            if let Err(e) = crate::tray::init(&app.handle()) {
                tracing::warn!(error = ?e, "tray init failed");
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
