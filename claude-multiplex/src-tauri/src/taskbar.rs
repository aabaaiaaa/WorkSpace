//! Plan 11: flash the taskbar icon to grab user attention when a session
//! transitions to a user-turn state. Compensates for OS toasts being
//! unreliable on portable Windows builds (no installer-registered AUMID
//! shortcut).

#![cfg(target_os = "windows")]

use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn flash_taskbar(app: AppHandle) -> Result<(), String> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FlashWindowEx, FLASHWINFO, FLASHW_TIMERNOFG, FLASHW_TRAY,
    };

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "no main window".to_string())?;
    let hwnd = window.hwnd().map_err(|e| format!("hwnd: {e}"))?;
    let hwnd_raw = hwnd.0 as HWND;

    let info = FLASHWINFO {
        cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
        hwnd: hwnd_raw,
        dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
        uCount: 5,
        dwTimeout: 0,
    };
    unsafe {
        FlashWindowEx(&info);
    }
    Ok(())
}
