// SPDX-License-Identifier: Apache-2.0
//! 图库只接受用户在桌面确认后生成的 JPEG 副本。实例目录由宿主决定。
use crate::{State, editor, preferences::Instance};
use base64::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{Manager, WebviewWindow};

type Result<T> = std::result::Result<T, &'static str>;
const LIMIT: u64 = 12 * 1024 * 1024;
const PREVIEW: u64 = 256 * 1024;
const JPEG: &str = "data:image/jpeg;base64,";

#[derive(Default, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Library {
    version: u64,
    current: String,
    fits: BTreeMap<String, String>,
    ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Photo {
    id: String,
    full: String,
    thumb: String,
}

fn personal(id: &str) -> bool {
    id.strip_prefix("photo-").is_some_and(|hash| {
        hash.len() == 64
            && hash
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    })
}

impl Library {
    fn contains(&self, id: &str) -> bool {
        matches!(
            id,
            "dawn"
                | "night"
                | "sunset"
                | "blue-mystic"
                | "pink-house"
                | "phare-du-petit-minou"
                | "nature-mirror"
                | "i-see-stars"
                | "morning-at-sea"
        ) || (personal(id) && self.ids.iter().any(|v| v == id))
    }

    fn valid(&self) -> bool {
        self.ids
            .iter()
            .enumerate()
            .all(|(i, id)| personal(id) && !self.ids[..i].contains(id))
            && self.contains(&self.current)
            && self
                .fits
                .iter()
                .all(|(id, mode)| self.contains(id) && matches!(mode.as_str(), "cover" | "contain"))
    }
}

fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let info = path.symlink_metadata().map_err(|_| "read")?;
    if !info.is_file() || info.len() > limit {
        return Err("invalid");
    }
    fs::read(path).map_err(|_| "read")
}

fn load(dir: &Path) -> Result<Library> {
    let path = dir.join("index.json");
    if path
        .symlink_metadata()
        .is_err_and(|e| e.kind() == ErrorKind::NotFound)
    {
        return Ok(Library::default());
    }
    let catalog: Library =
        serde_json::from_slice(&read(&path, 1024 * 1024)?).map_err(|_| "read")?;
    if !catalog.valid() {
        return Err("invalid");
    }
    Ok(catalog)
}

fn jpeg(src: &str, limit: u64) -> Result<Vec<u8>> {
    let text = src.strip_prefix(JPEG).ok_or("invalid")?;
    if text.len() as u64 > limit.div_ceil(3) * 4 {
        return Err("limit");
    }
    let bytes = BASE64_STANDARD.decode(text).map_err(|_| "invalid")?;
    if !bytes.starts_with(&[255, 216, 255])
        || !bytes.ends_with(&[255, 217])
        || bytes.len() as u64 > limit
    {
        return Err("invalid");
    }
    Ok(bytes)
}

fn write(dir: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "write")?;
    temp.write_all(bytes).map_err(|_| "write")?;
    temp.as_file().sync_all().map_err(|_| "write")?;
    temp.persist(dir.join(name)).map_err(|_| "write")?;
    Ok(())
}

fn clear_copies(dir: &Path, id: &str) {
    for suffix in [".jpg", "-small.jpg"] {
        if let Err(e) = fs::remove_file(dir.join(format!("{id}{suffix}")))
            && e.kind() != ErrorKind::NotFound
        {
            eprintln!("无法清理未引用的壁纸副本：{e}");
        }
    }
}

fn commit(dir: &Path, next: Library, photo: Option<Photo>, remove: Option<String>) -> Result<()> {
    if !next.valid() || (photo.is_some() && remove.is_some()) {
        return Err("invalid");
    }
    fs::create_dir_all(dir).map_err(|_| "write")?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("index.lock"))
        .map_err(|_| "write")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut old = load(dir)?;
    if old.version.checked_add(1) != Some(next.version) {
        return Err("stale");
    }
    if let Some(id) = &remove {
        if !old.ids.contains(id) {
            return Err("invalid");
        }
        old.ids.retain(|item| item != id);
    }
    if let Some(pic) = &photo {
        if !personal(&pic.id) || old.ids.contains(&pic.id) || next.current != pic.id {
            return Err("invalid");
        }
        old.ids.push(pic.id.clone());
    }
    if next.ids != old.ids {
        return Err("invalid");
    }
    let index = serde_json::to_vec(&next).map_err(|_| "invalid")?;
    if index.len() > 1024 * 1024 {
        return Err("limit");
    }
    // 先准备两份副本，最后原子替换索引。更新失败时旧图库仍可用。
    let result = (|| {
        if let Some(pic) = &photo {
            let full = jpeg(&pic.full, LIMIT)?;
            let thumb = jpeg(&pic.thumb, PREVIEW)?;
            write(dir, &format!("{}.jpg", pic.id), &full)?;
            write(dir, &format!("{}-small.jpg", pic.id), &thumb)?;
        }
        write(dir, "index.json", &index)
    })();
    if result.is_err()
        && let Some(pic) = photo
    {
        clear_copies(dir, &pic.id)
    }
    if result.is_ok()
        && let Some(id) = remove
    {
        clear_copies(dir, &id)
    }
    result
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List,
    Read {
        id: String,
        small: bool,
    },
    Save {
        next: Library,
        photo: Option<Photo>,
        remove: Option<String>,
    },
}

fn handle(dir: &Path, request: Request) -> Result<Value> {
    match request {
        Request::List => serde_json::to_value(load(dir)?).map_err(|_| "read"),
        Request::Read { id, small } => {
            if !personal(&id) || !load(dir)?.ids.contains(&id) {
                return Err("invalid");
            }
            let (suffix, limit) = if small {
                ("-small.jpg", PREVIEW)
            } else {
                (".jpg", LIMIT)
            };
            let data = read(&dir.join(format!("{id}{suffix}")), limit)?;
            Ok(Value::String(format!(
                "{JPEG}{}",
                BASE64_STANDARD.encode(data)
            )))
        }
        Request::Save {
            next,
            photo,
            remove,
        } => {
            commit(dir, next, photo, remove)?;
            Ok(Value::Null)
        }
    }
}

#[tauri::command]
pub async fn desktop_wallpaper(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Mutex<State>>>,
    instance: tauri::State<'_, Instance>,
    request: Request,
) -> Result<Value> {
    editor::access(&window, &state)?;
    let dir = window
        .path()
        .app_data_dir()
        .map_err(|_| "storage")?
        .join("wallpapers-v1")
        .join(&instance.0);
    tauri::async_runtime::spawn_blocking(move || handle(&dir, request))
        .await
        .map_err(|_| "storage")?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn photo() -> Photo {
        let data = format!(
            "{JPEG}{}",
            BASE64_STANDARD.encode([255, 216, 255, 0, 255, 217])
        );
        Photo {
            id: format!("photo-{}", "a".repeat(64)),
            full: data.clone(),
            thumb: data,
        }
    }
    fn gallery(pic: &Photo) -> Library {
        Library {
            version: 1,
            current: pic.id.clone(),
            ids: vec![pic.id.clone()],
            fits: BTreeMap::new(),
        }
    }
    #[test]
    fn restore_is_per_instance_and_removal_only_touches_local_copies() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        let pic = photo();
        commit(&a, gallery(&pic), Some(photo()), None).unwrap();
        assert_eq!(load(&a).unwrap().current, pic.id);
        assert!(load(&b).unwrap().ids.is_empty());
        let result = handle(
            &a,
            Request::Read {
                id: pic.id.clone(),
                small: true,
            },
        )
        .unwrap();
        assert_eq!(result, pic.thumb);
        let next = Library {
            current: "blue-mystic".into(),
            version: 2,
            ..Default::default()
        };
        commit(&a, next, None, Some(pic.id.clone())).unwrap();
        assert_eq!(load(&a).unwrap().current, "blue-mystic");
        assert!(!a.join(format!("{}.jpg", pic.id)).exists());
        assert!(!a.join(format!("{}-small.jpg", pic.id)).exists());
    }
    #[test]
    fn reject_stale_changes_invalid_copies_and_arbitrary_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert!(
            handle(
                dir,
                Request::Read {
                    id: "../secret".into(),
                    small: false
                }
            )
            .is_err()
        );
        let mut broken = photo();
        broken.thumb = "file:///tmp/example".into();
        assert!(commit(dir, gallery(&broken), Some(broken), None).is_err());
        assert_eq!(load(dir).unwrap().version, 0);
        commit(dir, gallery(&photo()), Some(photo()), None).unwrap();
        assert_eq!(commit(dir, gallery(&photo()), None, None), Err("stale"));
        assert_eq!(load(dir).unwrap().version, 1);
    }
}
