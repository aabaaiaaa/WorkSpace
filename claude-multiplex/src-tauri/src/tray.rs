//! Plan 10: system tray icon with attention-count badge.
//!
//! 11 pre-baked PNG variants (`tray-empty`, `tray-1`..`tray-9`, `tray-9plus`)
//! get swapped via `set_icon` based on the count. Tooltip is updated to match.
//! Click focuses the main window; no menu in v1.

use tauri::{
    image::Image,
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

const TRAY_ID: &str = "cmx-attention-tray";

fn icon_basename(count: u32) -> &'static str {
    match count {
        0 => "tray-empty.png",
        1 => "tray-1.png",
        2 => "tray-2.png",
        3 => "tray-3.png",
        4 => "tray-4.png",
        5 => "tray-5.png",
        6 => "tray-6.png",
        7 => "tray-7.png",
        8 => "tray-8.png",
        9 => "tray-9.png",
        _ => "tray-9plus.png",
    }
}

fn tooltip_text(count: u32) -> String {
    match count {
        0 => "No sessions need attention".to_string(),
        1 => "1 session needs attention".to_string(),
        n => format!("{n} sessions need attention"),
    }
}

fn load_icon(app: &AppHandle, basename: &str) -> Option<Image<'static>> {
    let path = app
        .path()
        .resolve(format!("icons/tray/{basename}"), tauri::path::BaseDirectory::Resource)
        .ok()?;
    Image::from_path(&path).ok()
}

#[cfg(feature = "test-utils")]
use std::sync::Mutex;
#[cfg(feature = "test-utils")]
static LAST_COUNT: Mutex<Option<u32>> = Mutex::new(None);

#[cfg(feature = "test-utils")]
#[tauri::command]
pub fn _last_attention_count_for_test() -> Option<u32> {
    LAST_COUNT.lock().ok().and_then(|g| *g)
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let icon = load_icon(app, icon_basename(0))
        .or_else(|| app.default_window_icon().cloned())
        .ok_or_else(|| tauri::Error::AssetNotFound("tray-empty.png".to_string()))?;
    let app_handle = app.clone();
    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(tooltip_text(0))
        .show_menu_on_left_click(false)
        .on_tray_icon_event(move |_tray, event| {
            if matches!(event, tauri::tray::TrayIconEvent::Click { .. }) {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.set_focus();
                }
            }
        })
        .build(app)?;
    Ok(())
}

pub fn update_count(app: &AppHandle, count: u32) -> tauri::Result<()> {
    #[cfg(feature = "test-utils")]
    {
        if let Ok(mut g) = LAST_COUNT.lock() { *g = Some(count); }
    }
    let tray = app.tray_by_id(TRAY_ID).ok_or_else(|| tauri::Error::AssetNotFound(TRAY_ID.to_string()))?;
    if let Some(icon) = load_icon(app, icon_basename(count)) {
        let _ = tray.set_icon(Some(icon));
    }
    let _ = tray.set_tooltip(Some(tooltip_text(count)));
    Ok(())
}

#[tauri::command]
pub fn set_attention_count(app: AppHandle, count: u32) -> Result<(), String> {
    update_count(&app, count).map_err(|e| format!("tray update: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_basename_picks_right_variant() {
        assert_eq!(icon_basename(0), "tray-empty.png");
        assert_eq!(icon_basename(1), "tray-1.png");
        assert_eq!(icon_basename(9), "tray-9.png");
        assert_eq!(icon_basename(10), "tray-9plus.png");
        assert_eq!(icon_basename(999), "tray-9plus.png");
    }

    #[test]
    fn tooltip_text_pluralizes_correctly() {
        assert_eq!(tooltip_text(0), "No sessions need attention");
        assert_eq!(tooltip_text(1), "1 session needs attention");
        assert_eq!(tooltip_text(2), "2 sessions need attention");
    }
}
