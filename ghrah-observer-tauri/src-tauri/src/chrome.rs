// SPDX-License-Identifier: Apache-2.0
//! 只在已授权的桌面壳挂载期间合并标题栏。启动页和旧版壳仍有系统控件。
use crate::{State, editor};
use std::sync::{Arc, Mutex};
use tauri::WebviewWindow;

// 新平台须先验证原生菜单、拖动、目录对话框和退出页面后的装饰恢复。
pub const ENABLED: bool = cfg!(target_os = "linux");

pub fn initialization() -> &'static str {
    if !ENABLED {
        ""
    } else if cfg!(target_os = "macos") {
        "window.__GHRAH_CHROME__ = 'mac';"
    } else {
        "window.__GHRAH_CHROME__ = 'custom';"
    }
}

#[cfg(target_os = "macos")]
fn decorate(window: &WebviewWindow, integrated: bool) -> tauri::Result<()> {
    // Transparent 保留系统标题栏的布局空间，Overlay 才允许 WebView 延伸到交通灯下。
    window.set_title_bar_style(if integrated {
        tauri::TitleBarStyle::Overlay
    } else {
        tauri::TitleBarStyle::Transparent
    })
}

#[cfg(not(target_os = "macos"))]
fn decorate(window: &WebviewWindow, integrated: bool) -> tauri::Result<()> {
    if !integrated {
        let restored = window.set_decorations(true);
        return restored.and(window.show_menu());
    }
    window.hide_menu()?;
    if let Err(error) = window.set_decorations(false) {
        let _ = window.show_menu();
        return Err(error);
    }
    Ok(())
}

pub fn restore(window: &WebviewWindow) {
    if ENABLED && let Err(error) = decorate(window, false) {
        eprintln!("恢复桌面系统装饰失败：{error}");
    }
}

// 仅允许当前挂载操作窗口。导航时先撤回挂载，再由页面加载事件恢复系统装饰。
#[tauri::command]
pub fn desktop_window(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Mutex<State>>>,
    action: String,
) -> Result<bool, &'static str> {
    if !ENABLED {
        return Err("unsupported");
    }
    editor::access(&window, &state)?;
    if action != "attach" && !state.lock().unwrap().chrome_attached {
        return Err("detached");
    }
    if action == "detach" {
        // 恢复不应依赖窗口管理器是否能报告最大化状态。
        decorate(&window, false).map_err(|_| "window")?;
        state.lock().unwrap().chrome_attached = false;
        return Ok(false);
    }
    let maximized = window.is_maximized().map_err(|_| "window")?;
    match action.as_str() {
        "attach" => decorate(&window, true),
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
    if action == "attach" {
        state.lock().unwrap().chrome_attached = true;
    }
    Ok(if action == "toggle" {
        !maximized
    } else {
        maximized
    })
}
