// SPDX-License-Identifier: Apache-2.0
//! 主窗口的挂载令牌不能跨导航或跨桌面复用。新壳先准备入口，再请求无边框。
use crate::{Action, State, editor};
use std::sync::{Arc, Mutex, mpsc};
use tauri::{Manager, WebviewWindow};

use uuid::Uuid;

#[cfg(target_os = "linux")]
struct Borderless(bool);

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

// 装饰和菜单都由 GTK 管理。只在主线程操作，切换后回读，不能仅凭消息入队判定成功。
#[cfg(target_os = "linux")]
fn decorate(window: &WebviewWindow, visible: bool) -> bool {
    use gtk::prelude::*;
    let Ok(native) = window.gtk_window() else {
        return false;
    };
    native.set_decorated(visible);
    let menu = if visible {
        window.show_menu()
    } else {
        window.hide_menu()
    };
    menu.is_ok()
        && native.is_decorated() == visible
        && window.is_menu_visible().ok() == Some(visible)
}

// 当系统菜单不可用或恢复页本身崩溃时，保留独立于 WebKit 的原生入口。
#[cfg(target_os = "linux")]
fn recovery_bar(window: &WebviewWindow, needed: bool) {
    use gtk::prelude::*;
    let Ok(container) = window.default_vbox() else {
        return;
    };
    let name = "ghrah-recovery";
    if let Some(bar) = container
        .children()
        .into_iter()
        .find(|w| w.widget_name() == name)
    {
        bar.set_visible(needed);
        return;
    }
    if !needed {
        return;
    }
    let bar = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    bar.set_widget_name(name);
    let retry = gtk::Button::with_label("连接本机实例");
    let close = gtk::Button::with_label("退出桌面…");
    let tx = window.state::<mpsc::Sender<Action>>().inner().clone();
    retry.connect_clicked(move |_| {
        let _ = tx.send(Action::Retry);
    });
    let host = window.clone();
    close.connect_clicked(move |_| {
        let _ = host.close();
    });
    bar.add(&gtk::Label::new(Some("桌面恢复")));
    bar.add(&retry);
    bar.add(&close);
    container.pack_start(&bar, false, false, 0);
    container.reorder_child(&bar, 0);
    bar.show_all();
}

#[cfg(target_os = "linux")]
pub fn recover(window: &WebviewWindow, page_failed: bool) {
    let host = window.clone();
    if let Err(error) = window.run_on_main_thread(move || {
        let restored = decorate(&host, true);
        recovery_bar(&host, page_failed || !restored);
    }) {
        eprintln!("无法调度桌面恢复：{error}");
    }
}

pub fn restore(_window: &WebviewWindow) {
    #[cfg(target_os = "linux")]
    recover(_window, false);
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
            #[cfg(target_os = "linux")]
            if !chrome.integrated
                && window
                    .try_state::<Borderless>()
                    .is_some_and(|allowed| allowed.0)
            {
                if !decorate(&window, false) {
                    restore(&window);
                    return Err("window");
                }
                recovery_bar(&window, false);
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
