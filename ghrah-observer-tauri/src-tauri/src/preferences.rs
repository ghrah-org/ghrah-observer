// SPDX-License-Identifier: Apache-2.0
//! 本机桌面偏好随系统用户和实例保留。端口、安装代和网页提供的路径不参与寻址。
use crate::{Source, State, editor};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{Manager, WebviewWindow};

pub struct Instance(pub(crate) String);

impl Instance {
    pub fn new(source: &Source) -> Self {
        let key = match source {
            Source::Installed { name, .. } => {
                let digest = Sha256::digest(name.as_bytes())
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>();
                format!("installed-{digest}")
            }
            #[cfg(any(target_os = "linux", all(windows, feature = "windows-bundle")))]
            Source::Bundled { .. } => "bundled-desktop".to_owned(),
        };
        Self(key)
    }
}

type Fields = Map<String, Value>;
const LIMIT: u64 = 64 * 1024;

fn valid(key: &str, value: &Value) -> bool {
    match key {
        "compact" | "autoHide" | "shortcuts" | "calendarVisible" => value.is_boolean(),
        "calendarLayout" => value.as_object().is_some_and(|rect| {
            rect.len() == 4
                && ["x", "y"].iter().all(|&k| {
                    rect.get(k)
                        .and_then(Value::as_f64)
                        .is_some_and(|n| (0.0..=1.0).contains(&n))
                })
                && ["width", "height"].iter().all(|&k| {
                    rect.get(k)
                        .and_then(Value::as_u64)
                        .is_some_and(|n| (1..=65535).contains(&n))
                })
        }),
        "scene" => matches!(value.as_str(), Some("dawn" | "sunset" | "night")),
        "unpinned" => value.as_array().is_some_and(|items| {
            items.len() <= 1024
                && items.iter().all(|item| {
                    item.as_str()
                        .is_some_and(|name| !name.trim().is_empty() && name.len() <= 1024)
                })
        }),
        _ => false,
    }
}

type Validate = fn(&str, &Value) -> bool;

fn valid_widget(key: &str, value: &Value) -> bool {
    match key {
        "focusVisible" | "noteVisible" => value.is_boolean(),
        "focusLayout" | "noteLayout" => {
            let Some(mut layout) = value.as_object().cloned() else {
                return false;
            };
            layout.remove("auto").is_none_or(|v| v.is_boolean())
                && valid("calendarLayout", &Value::Object(layout))
        }
        "noteText" => value
            .as_str()
            .is_some_and(|s| s.encode_utf16().count() <= 4000),
        "focusTimer" => value.as_object().is_some_and(|timer| {
            let until = timer.get("until").and_then(Value::as_u64);
            let remaining = timer.get("remaining").and_then(Value::as_u64);
            timer.len() == 2
                && matches!(
                    (until, remaining),
                    (Some(0), Some(0..=1_500_000)) | (Some(1..=8_640_000_000_000_000), Some(0))
                )
        }),
        _ => false,
    }
}

fn read(path: &Path, valid: Validate) -> Result<Fields, &'static str> {
    match path.symlink_metadata() {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Fields::new()),
        Ok(info) if info.is_file() && info.len() <= LIMIT => {}
        _ => return Err("read"),
    }
    let bytes = fs::read(path).map_err(|_| "read")?;
    let mut fields: Fields = serde_json::from_slice(&bytes).map_err(|_| "invalid")?;
    fields.retain(|k, v| valid(k, v));
    Ok(fields)
}

fn access(dir: &Path, instance: &Instance, patch: Option<Fields>) -> Result<Fields, &'static str> {
    with_fields(dir, instance, patch, valid)
}

fn with_fields(
    dir: &Path,
    instance: &Instance,
    patch: Option<Fields>,
    valid: Validate,
) -> Result<Fields, &'static str> {
    let path = dir.join(format!("{}.json", instance.0));
    let Some(changes) = patch else {
        return read(&path, valid);
    };
    if !changes.iter().all(|(k, v)| valid(k, v)) {
        return Err("invalid");
    }
    fs::create_dir_all(dir).map_err(|_| "write")?;
    // 另一个宿主可能也在修改同一实例。加锁后重读，只合并本次有变化的字段。
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("lock"))
        .map_err(|_| "write")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut prefs = read(&path, valid)?;
    prefs.extend(changes);
    let bytes = serde_json::to_vec(&prefs).map_err(|_| "invalid")?;
    if bytes.len() > LIMIT as usize {
        return Err("limit");
    }
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "write")?;
    temp.write_all(&bytes).map_err(|_| "write")?;
    temp.as_file().sync_all().map_err(|_| "write")?;
    temp.persist(path).map_err(|_| "write")?;
    Ok(prefs)
}

#[tauri::command]
pub fn desktop_preferences(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Mutex<State>>>,
    instance: tauri::State<'_, Instance>,
    patch: Option<Fields>,
) -> Result<Fields, &'static str> {
    editor::access(&window, &state)?;
    let dir = window.path().app_data_dir().map_err(|_| "storage")?;
    access(&dir.join("desktop-prefs-v1"), &instance, patch)
}

// 单独存放正文和计时状态。旧版宿主重写显示偏好时不会移除它不认识的数据。
#[tauri::command]
pub async fn desktop_widgets(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Mutex<State>>>,
    instance: tauri::State<'_, Instance>,
    patch: Option<Fields>,
) -> Result<Fields, &'static str> {
    editor::access(&window, &state)?;
    let dir = window
        .path()
        .app_data_dir()
        .map_err(|_| "storage")?
        .join("desktop-widgets-v1");
    let key = Instance(instance.0.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let writing = patch.is_some();
        let fields = with_fields(&dir, &key, patch, valid_widget)?;
        Ok(if writing { Fields::new() } else { fields })
    })
    .await
    .map_err(|_| "storage")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn instance(name: &str) -> Instance {
        Instance::new(&Source::Installed {
            name: name.into(),
            tool: "/tool".into(),
        })
    }

    fn patch(value: Value) -> Option<Fields> {
        Some(value.as_object().unwrap().clone())
    }

    #[test]
    fn reopen_merges_fields_and_separates_instances() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = instance("工作/甲");
        assert!(!a.0.contains('/'));
        access(dir, &a, patch(json!({"compact": true, "autoHide": false}))).unwrap();
        let saved = access(dir, &instance("工作/甲"), patch(json!({"scene":"night"}))).unwrap();
        assert_eq!(saved["autoHide"], false);
        assert_eq!(saved["compact"], true);
        assert_eq!(saved["scene"], "night");
        assert!(access(dir, &instance("工作/乙"), None).unwrap().is_empty());
    }

    #[test]
    fn calendar_geometry_survives_hiding_and_rejects_invalid_updates() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = instance("a");
        let layout = json!({"x":0.25,"y":0.5,"width":275,"height":330});
        access(
            dir,
            &a,
            patch(json!({"calendarVisible": true, "calendarLayout":layout})),
        )
        .unwrap();
        access(dir, &a, patch(json!({"calendarVisible":false}))).unwrap();
        for bad in [
            json!({"calendarVisible":1}),
            json!({"calendarLayout":{"x":1.1,"y":1,"width":250,"height":250}}),
            json!({"calendarLayout":{"x":0,"y":1,"width":0,"height":250}}),
            json!({"calendarLayout":{"x":0,"y":1,"width":250,"height":250,"text":"no"}}),
        ] {
            assert!(access(dir, &a, patch(bad)).is_err());
        }
        let saved = access(dir, &instance("a"), None).unwrap();
        assert_eq!(saved["calendarLayout"], layout);
        assert_eq!(saved["calendarVisible"], false);
        assert!(access(dir, &instance("b"), None).unwrap().is_empty());
    }

    #[test]
    fn widget_layout_does_not_replace_text_or_timer() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = instance("a");
        let timer = json!({"until":1800000000000_u64, "remaining":0});
        let save = |fields| with_fields(dir, &a, patch(fields), valid_widget);
        save(json!({"noteText":"第一行\n第二行", "focusTimer": timer})).unwrap();
        let saved = save(json!({"noteVisible":false, "focusLayout":{"x":1,"y":0,"width":240,"height":112,"auto":true}})).unwrap();
        assert_eq!(saved["noteText"], "第一行\n第二行");
        assert_eq!(saved["focusTimer"], timer);
        for bad in [
            json!({"noteText":"🌻".repeat(2001)}),
            json!({"focusTimer":{"remaining":1500001,"until":0}}),
            json!({"focusTimer":{"remaining":1,"until":9}}),
            json!({"noteLayout":{"path":"x"}}),
            json!({"compact":true}),
        ] {
            assert!(save(bad).is_err());
        }
        assert_eq!(
            with_fields(dir, &instance("a"), None, valid_widget).unwrap(),
            saved
        );
        assert!(
            with_fields(dir, &instance("b"), None, valid_widget)
                .unwrap()
                .is_empty()
        );
        assert!(save(json!({"noteText":""})).unwrap()["noteText"] == "");
    }

    #[test]
    fn rejected_writes_leave_the_previous_file_intact() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = instance("default");
        let old = access(dir, &a, patch(json!({"unpinned":["editor"]}))).unwrap();
        for invalid in [
            json!({"instance":"x"}),
            json!({"compact":0}),
            json!({"scene":"other"}),
            json!({"unpinned":[false]}),
            json!({"unpinned":vec!["x".repeat(1024);65]}),
        ] {
            assert!(access(dir, &a, patch(invalid)).is_err());
        }
        assert_eq!(access(dir, &a, None).unwrap(), old);
        let path = dir.join(format!("{}.json", a.0));
        fs::write(&path, "{").unwrap();
        assert!(access(dir, &a, patch(json!({"compact":true}))).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
    }
}
