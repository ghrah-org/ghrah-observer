// SPDX-License-Identifier: Apache-2.0
//! 桌面用户关窗只销毁本机窗口。用户确认与页面可离开是两个独立条件。
use crate::{Action, State, editor};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::time::Duration;
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

#[derive(Default)]
pub struct Gate {
    closing: AtomicBool,
    pending: Mutex<Option<(String, mpsc::Sender<String>)>>,
}

impl Gate {
    pub fn request(&self, tx: &mpsc::Sender<Action>) {
        if !self.closing.swap(true, Ordering::SeqCst) && tx.send(Action::Close).is_err() {
            self.reset();
        }
    }

    pub fn reset(&self) {
        self.closing.store(false, Ordering::SeqCst);
    }

    fn reply(&self, ticket: &str, vote: String) -> Result<(), &'static str> {
        let mut pending = self.pending.lock().unwrap();
        if pending.as_ref().is_none_or(|(id, _)| *id != ticket) {
            return Err("expired");
        }
        pending.take().unwrap().1.send(vote).map_err(|_| "expired")
    }
}

#[tauri::command]
pub fn desktop_exit_vote(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Mutex<State>>>,
    gate: tauri::State<'_, Gate>,
    ticket: String,
    vote: String,
) -> Result<(), &'static str> {
    editor::access(&window, &state)?;
    if vote.len() > 32 {
        return Err("invalid");
    }
    gate.reply(&ticket, vote)
}

const QUESTION: &str = "退出九夏桌面？";
const IMPACT: &str = "后台服务将继续运行。当前桌面未保存的内容可能丢失。";

#[cfg(target_os = "linux")]
fn prompt(window: &WebviewWindow, warning: Option<&'static str>) -> bool {
    use gtk::ResponseType;
    use gtk::prelude::*;
    let (tx, rx) = mpsc::channel();
    let host = window.clone();
    // GTK 对话框必须在主线程创建。等待用户选择的只有监控线程。
    if window
        .run_on_main_thread(move || {
            let Ok(parent) = host.gtk_window() else {
                return;
            };
            let dialog = gtk::MessageDialog::builder()
                .transient_for(&parent)
                .modal(true)
                .destroy_with_parent(true)
                .title("九夏")
                .text(if warning.is_some() {
                    "已保留当前桌面"
                } else {
                    QUESTION
                })
                .secondary_text(warning.unwrap_or(IMPACT))
                .build();
            if warning.is_some() {
                dialog.add_button("返回桌面", ResponseType::Cancel);
            } else {
                dialog.add_button("取消", ResponseType::Cancel);
                dialog.add_button("最小化九夏", ResponseType::No);
                dialog.add_button("退出桌面", ResponseType::Yes);
            }
            dialog.set_default_response(ResponseType::Cancel);
            dialog.connect_response(move |dialog, response| {
                if !dialog.is_visible() {
                    return;
                }
                dialog.hide();
                let _ = tx.send(response);
                dialog.close();
            });
            dialog.present();
        })
        .is_err()
    {
        return false;
    }
    match rx.recv() {
        Ok(ResponseType::Yes) => true,
        Ok(ResponseType::No) => {
            let _ = window.minimize();
            false
        }
        _ => false,
    }
}

#[cfg(target_os = "linux")]
pub fn confirm(window: &WebviewWindow) -> bool {
    prompt(window, None)
}

#[cfg(windows)]
pub fn confirm(window: &WebviewWindow) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IDNO, IDYES, MB_DEFBUTTON3, MB_YESNOCANCEL, MessageBoxW,
    };
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
    let title = wide(QUESTION);
    let body = wide(&format!(
        "{IMPACT}\n\n选择“是”退出桌面，选择“否”最小化九夏。"
    ));
    // 标题和正文在同步对话框返回前有效，第三个按钮“取消”是默认动作。
    match unsafe {
        MessageBoxW(
            hwnd.0,
            body.as_ptr(),
            title.as_ptr(),
            MB_YESNOCANCEL | MB_DEFBUTTON3,
        )
    } {
        IDYES => true,
        IDNO => {
            let _ = window.minimize();
            false
        }
        _ => false,
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
pub fn confirm(window: &WebviewWindow) -> bool {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
    let reply = MessageDialog::new()
        .set_parent(window)
        .set_title(QUESTION)
        .set_description(IMPACT)
        .set_buttons(MessageButtons::YesNoCancelCustom(
            "取消".into(),
            "退出桌面".into(),
            "最小化九夏".into(),
        ))
        .show();
    match reply {
        MessageDialogResult::Custom(label) if label == "最小化九夏" => {
            let _ = window.minimize();
            false
        }
        MessageDialogResult::Custom(label) => label == "退出桌面",
        _ => false,
    }
}

fn check(vote: Option<&str>) -> Result<(), &'static str> {
    match vote {
        Some("ready") => Ok(()),
        Some("unsaved") => Err("桌面还有未保存的内容，请先保存或放弃编辑再试。"),
        Some("pending") => Err("桌面仍在处理操作，请稍后重试。"),
        _ => Err("桌面未能确认退出，请检查窗口后重试。"),
    }
}

pub fn prepare(window: &WebviewWindow) -> Result<(), &'static str> {
    let gate = window.state::<Gate>();
    let ticket = Uuid::new_v4().simple().to_string();
    let (tx, rx) = mpsc::channel();
    *gate.pending.lock().unwrap() = Some((ticket.clone(), tx));
    // 锁住输入直到销窗、重新导航或取消。旧桌面保留 beforeunload 检查。
    let script = r#"(async () => {
      const ticket = '$TICKET';
      window.__ghrahExitTicket = ticket;
      document.documentElement.inert = true;
      let vote = 'pending';
      try {
        vote = typeof window.__ghrahPrepareExit === 'function' ? await window.__ghrahPrepareExit()
          : window.dispatchEvent(new Event('beforeunload', {cancelable:true})) ? 'ready' : 'unsaved';
      } finally {
        await window.__TAURI_INTERNALS__.invoke('desktop_exit_vote', {ticket, vote});
      }
    })()"#.replace("$TICKET", &ticket);
    let vote = window
        .eval(script)
        .ok()
        .and_then(|()| rx.recv_timeout(Duration::from_secs(3)).ok());
    gate.pending.lock().unwrap().take();
    check(vote.as_deref())
}

pub fn cancel(window: &WebviewWindow, message: &'static str) {
    let _ = window.eval("if(window.__ghrahExitTicket){delete window.__ghrahExitTicket;document.documentElement.inert=false;}");
    #[cfg(target_os = "linux")]
    prompt(window, Some(message));
    #[cfg(not(target_os = "linux"))]
    rfd::MessageDialog::new()
        .set_parent(window)
        .set_title("已保留当前桌面")
        .set_description(message)
        .show();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_close_is_coalesced_until_cancel() {
        let gate = Gate::default();
        let (tx, rx) = mpsc::channel();
        gate.request(&tx);
        gate.request(&tx);
        assert!(matches!(rx.try_recv(), Ok(Action::Close)));
        assert!(rx.try_recv().is_err());
        gate.reset();
        gate.request(&tx);
        assert!(matches!(rx.try_recv(), Ok(Action::Close)));
    }

    #[test]
    fn one_vote_per_ticket_and_fail_closed() {
        let gate = Gate::default();
        let (tx, rx) = mpsc::channel();
        *gate.pending.lock().unwrap() = Some(("new".into(), tx));
        assert!(gate.reply("old", "ready".into()).is_err());
        gate.reply("new", "unsaved".into()).unwrap();
        assert!(gate.reply("new", "ready".into()).is_err());
        assert!(check(rx.recv().ok().as_deref()).is_err());
        for vote in [Some("pending"), Some("invalid"), None] {
            assert!(check(vote).is_err());
        }
        assert!(check(Some("ready")).is_ok());
    }
}
