// SPDX-License-Identifier: Apache-2.0
//! 只在已授权的桌面壳挂载期间合并标题栏。启动页和旧版壳仍有系统控件。
use crate::State;
use std::sync::{Arc, Mutex};
use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
pub fn decorate(window: &WebviewWindow, integrated: bool) -> tauri::Result<()> {
    // Transparent 保留系统标题栏的布局空间，Overlay 才允许 WebView 延伸到交通灯下。
    window.set_title_bar_style(if integrated {
        tauri::TitleBarStyle::Overlay
    } else {
        tauri::TitleBarStyle::Transparent
    })
}

#[cfg(not(target_os = "macos"))]
pub fn decorate(window: &WebviewWindow, integrated: bool) -> tauri::Result<()> {
    if !integrated {
        window.set_decorations(true)?;
        return window.show_menu();
    }
    window.hide_menu()?;
    if let Err(error) = window.set_decorations(false) {
        let _ = window.show_menu();
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_window(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Mutex<State>>>,
    action: String,
) -> Result<bool, &'static str> {
    let url = window.url().map_err(|_| "expired")?;
    if window.label() != "main"
        || !state
            .lock()
            .unwrap()
            .active
            .as_ref()
            .is_some_and(|c| c.desktop == url && c.allows(&url))
    {
        return Err("expired");
    }
    let maximized = window.is_maximized().map_err(|_| "window")?;
    match action.as_str() {
        "attach" => decorate(&window, true),
        "detach" => decorate(&window, false),
        "drag" => window.start_dragging(),
        "toggle" if maximized => window.unmaximize(),
        "toggle" => window.maximize(),
        "state" => return Ok(maximized),
        #[cfg(not(target_os = "macos"))]
        "menu" => window.popup_menu(&window.menu().ok_or("menu")?),
        #[cfg(not(target_os = "macos"))]
        "minimize" => window.minimize(),
        #[cfg(not(target_os = "macos"))]
        "close" => window.close(),
        _ => return Err("unsupported"),
    }
    .map_err(|_| "window")?;
    Ok(if action == "toggle" {
        !maximized
    } else {
        maximized
    })
}
