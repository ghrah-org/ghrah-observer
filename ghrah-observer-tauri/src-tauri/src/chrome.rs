// SPDX-License-Identifier: Apache-2.0
//! 主窗口的挂载令牌不能跨导航或跨桌面复用。新壳先准备入口，再请求无边框。
use crate::{Action, State, editor};
use std::sync::{Arc, Mutex, mpsc};
use tauri::{Manager, WebviewWindow};

struct Borderless(bool);
use uuid::Uuid;

#[derive(Clone, serde::Serialize)]
pub struct Chrome {
    token: String,
    maximized: bool,
    integrated: bool,
}

pub fn initialization() -> &'static str {
    "window.__GHRAH_CHROME__ = 2;"
}

#[cfg(target_os = "linux")]
pub fn prepare(window: &WebviewWindow, tx: mpsc::Sender<Action>) -> tauri::Result<()> {
    use gtk::{gdk::prelude::DisplayExtManual, prelude::*};
    use webkit2gtk::WebViewExt;
    let native = window.gtk_window()?;
    // KWin 在首次映射时协商装饰。只在挂载后 set_decorations(false)
    // 不能撤回已协商的服务端标题栏。预先提供可恢复的 GTK 标题栏。
    let backend = native.display().backend();
    let kde = std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|names| {
        names
            .split(':')
            .any(|name| name.eq_ignore_ascii_case("KDE"))
    });
    let supported = backend.is_x11() || (backend.is_wayland() && kde);
    window.manage(Borderless(supported));
    if supported && backend.is_wayland() {
        let bar = gtk::HeaderBar::builder()
            .show_close_button(true)
            .visible(true)
            .build();
        native
            .bind_property("title", &bar, "title")
            .sync_create()
            .build();
        native.set_titlebar(Some(&bar));
    }
    window.with_webview(move |webview| {
        webview.inner().connect_web_process_terminated(move |_, _| {
            let _ = tx.send(Action::RendererLost);
        });
    })
}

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
    if cfg!(target_os = "linux")
        && let Err(error) = decorate(window, false)
    {
        eprintln!("恢复桌面系统装饰失败：{error}");
    }
}

#[cfg(target_os = "linux")]
fn resize(window: &WebviewWindow, edge: &str) -> Result<(), &'static str> {
    use tauri_runtime::ResizeDirection::*;
    let direction = match edge {
        "n" => North,
        "s" => South,
        "w" => West,
        "e" => East,
        "nw" => NorthWest,
        "ne" => NorthEast,
        "sw" => SouthWest,
        "se" => SouthEast,
        _ => return Err("unsupported"),
    };
    window
        .as_ref()
        .window()
        .start_resize_dragging(direction)
        .map_err(|_| "window")
}

#[tauri::command]
pub fn desktop_window(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Mutex<State>>>,
    tx: tauri::State<'_, mpsc::Sender<Action>>,
    action: String,
    token: Option<String>,
) -> Result<Chrome, &'static str> {
    editor::access(&window, &state)?;
    if action == "attach" {
        let chrome = Chrome {
            token: Uuid::new_v4().simple().to_string(),
            maximized: window.is_maximized().map_err(|_| "window")?,
            integrated: false,
        };
        let old = state.lock().unwrap().chrome.replace(chrome.clone());
        if old.is_some_and(|c| c.integrated) {
            restore(&window);
        }
        return Ok(chrome);
    }
    let mut chrome = state
        .lock()
        .unwrap()
        .chrome
        .clone()
        .filter(|c| Some(&c.token) == token.as_ref())
        .ok_or("detached")?;
    if action == "detach" {
        state.lock().unwrap().chrome = None;
        if chrome.integrated {
            restore(&window);
        }
        chrome.integrated = false;
        return Ok(chrome);
    }
    chrome.maximized = window.is_maximized().map_err(|_| "window")?;
    match action.as_str() {
        "integrate" => {
            if !chrome.integrated
                && window
                    .try_state::<Borderless>()
                    .is_some_and(|allowed| allowed.0)
            {
                decorate(&window, true).map_err(|_| "window")?;
                chrome.integrated = true;
                state.lock().unwrap().chrome = Some(chrome.clone());
            }
        }
        "state" => {}
        "drag" => window.start_dragging().map_err(|_| "window")?,
        "toggle" => {
            if chrome.maximized {
                window.unmaximize()
            } else {
                window.maximize()
            }
            .map_err(|_| "window")?;
            chrome.maximized = !chrome.maximized;
        }
        "minimize" => window.minimize().map_err(|_| "window")?,
        "close" => window.close().map_err(|_| "window")?,
        "retry" => tx.send(Action::Retry).map_err(|_| "window")?,
        "browser" => tx.send(Action::Browser).map_err(|_| "window")?,
        #[cfg(target_os = "linux")]
        name if chrome.integrated && !chrome.maximized && name.starts_with("resize-") => {
            resize(&window, &name[7..])?;
        }
        _ => return Err("unsupported"),
    }
    Ok(chrome)
}
