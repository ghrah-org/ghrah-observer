// SPDX-License-Identifier: Apache-2.0
import { computed, h, onUnmounted, ref, shallowRef, watch } from "vue";
import works from "../wallpapers/wallpapers.json" with { type: "json" };
import { landscape } from "./art.ts";
import { scenes, type PreferenceStore } from "./desktop-prefs.ts";
import { language, t } from "./locale.ts";
import { decode, preparePhoto, type Photo } from "./wallpaper-images.ts";
import { emptyGallery, galleryStore, type Fit, type Gallery } from "./wallpaper-store.ts";

const en = language === "en";
const first = "blue-mystic";
const legacy = (id: string) => scenes.findIndex(name => name === id);
const personal = (id: string) => /^photo-[a-f0-9]{64}$/.test(id);
const bundled = (id: string, small = false) => "/shell/wall-" + id + (small ? "-small" : "") + ".webp";
const copyError = en ? "Could not save. Check free space or reopen the desktop and try again." :
  "未能保存。请检查可用空间，或重新打开桌面后重试。";
const readError = en ? "Could not load this wallpaper. Your library is unchanged." :
  "这张壁纸暂时无法加载，图库已保留。";
const localOnly = en ? "Storage unavailable. Changes apply to this page only." : "图库存储不可用，仅在当前页面生效。";
const temporary = en ? "Update the desktop host to save wallpapers." : "升级桌面宿主后可保存壁纸。";
const modeLabels = { cover: en ? "Fill" : "铺满", contain: en ? "Fit" : "完整显示" };
const noImage = en ? "Choose a valid static JPEG, PNG or WebP image." : "请选择可正常打开的静态 JPEG、PNG 或 WebP 图片。";

function modes(value: Fit, set: (fit: Fit) => void) {
  return h("div", { class: "wp-modes" }, (["cover", "contain"] as const).map(fit =>
    h("button", { type: "button", "aria-pressed": value === fit, onClick: () => set(fit) }, modeLabels[fit])));
}

function sourceInfo() {
  return h("details", { class: "wp-sources" }, [
    h("summary", en ? "Wallpaper credits" : "壁纸来源"),
    h("small", en ? "Fedora supplemental wallpapers · CC0 1.0" : "Fedora 扩展壁纸 · CC0 1.0"),
    ...works.map(work => h("div", [h("span", work.title), h("span", work.author)])),
  ]);
}

async function ready(src: string) {
  if (!src.startsWith("data:image/jpeg;base64,") && !src.startsWith("/shell/wall-")) throw Error("invalid");
  await decode(src);
  return src;
}

export function useWallpaper(prefs: PreferenceStore, connected: () => boolean) {
  const storage = galleryStore(prefs.native);
  const gallery = shallowRef<Gallery>(emptyGallery());
  const active = ref("dawn"), image = ref(""), fit = ref<Fit>("cover");
  const error = ref(""), saving = ref(false), loading = ref(true);
  const upload = shallowRef<Photo>();
  const previewFit = ref<Fit>("cover");
  const file = ref<HTMLInputElement>();
  const native = window as Window & { __GHRAH_WALLPAPER__?: number };
  const oldHost = prefs.native && native.__GHRAH_WALLPAPER__ !== 1;
  const volatile = ref(oldHost || window.top !== window);
  let generation = 0;

  const background = computed(() => image.value
    ? h("img", { class: "obs-wallpaper", src: image.value, style: { objectFit: fit.value },
        alt: "", "aria-hidden": "true", draggable: false })
    : landscape(legacy(active.value)));

  async function resolve(id: string): Promise<string> {
    if (legacy(id) >= 0) return "";
    if (works.some(work => work.id === id)) return ready(bundled(id));
    if (personal(id)) return ready(await storage.read(id, false));
    throw Error("unknown");
  }

  function apply(id: string, src: string, mode: Fit) {
    active.value = id;
    image.value = src;
    fit.value = mode;
  }

  // 宿主桥或数据库升级被阻塞时，仍允许用户切换内置背景。
  async function loadIndex() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        storage.list(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("timeout")), 3000);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }

  async function restore() {
    const token = ++generation;
    if (!volatile.value) {
      try {
        const state = await loadIndex();
        if (!Number.isSafeInteger(state.version) || !Array.isArray(state.ids) || !state.ids.every(personal)
          || typeof state.current !== "string" || !state.fits
          || Object.values(state.fits).some(mode => mode !== "cover" && mode !== "contain")) throw Error("invalid");
        gallery.value = state;
      } catch { volatile.value = true; }
    }
    const state = gallery.value;
    const selected = state.current || prefs.previousScene || first;
    for (const id of new Set([selected, first, "dawn"])) {
      try {
        const src = await resolve(id);
        if (token === generation) apply(id, src, state.fits[id] ?? "cover");
        break;
      } catch { error.value = readError; }
    }
    loading.value = false;
  }
  watch(connected, online => {
    if (online && !generation) void restore();
  }, { immediate: true });
  onUnmounted(() => { generation++; });

  // 等真实图片可用后再切换。慢请求的完成顺序不能改变用户最后一次选择。
  async function select(id: string, mode = gallery.value.fits[id] ?? "cover", photo?: Photo, remove?: string) {
    if (saving.value || loading.value || !connected()) {
      error.value = !connected() ? (en ? "Desktop disconnected." : "桌面连接已断开，请重新连接后重试。")
        : loading.value ? (en ? "Wallpapers are still loading." : "壁纸正在初始化，请稍后重试。")
        : (en ? "Another wallpaper change is in progress." : "正在切换壁纸，请稍候。");
      return;
    }
    const token = ++generation;
    error.value = "";
    let src: string;
    try {
      src = photo ? await ready(photo.full) : id === active.value ? image.value : await resolve(id);
    } catch {
      if (token === generation) error.value = readError;
      return;
    }
    if (token !== generation || !connected()) return;
    const makeNext = (base: Gallery): Gallery => {
      const next: Gallery = { version: base.version + 1, current: id,
        fits: { ...base.fits, [id]: mode }, ids: base.ids.filter(item => item !== remove) };
      if (remove) delete next.fits[remove];
      if (photo) next.ids.push(photo.id);
      return next;
    };
    let next = makeNext(gallery.value);
    saving.value = true;
    try {
      if (!volatile.value) {
        try {
          await storage.save({ next, photo, remove });
        } catch (err) {
          // 另一标签页更新了图库版本时，重读最新修订后重试一次，避免偶发版本冲突。
          if (err instanceof Error && err.message === "stale" && token === generation) {
            const latest = await loadIndex();
            if (token !== generation) return;
            next = makeNext(latest);
            await storage.save({ next, photo, remove });
          } else {
            throw err;
          }
        }
      }
      if (token !== generation) return;
      gallery.value = next;
      apply(id, src, mode);
      upload.value = undefined;
    } catch { error.value = copyError; }
    finally { saving.value = false; }
  }

  async function preview(input: HTMLInputElement) {
    const selected = input.files?.[0];
    input.value = "";
    if (!selected || upload.value || saving.value || volatile.value || !connected()) return;
    const token = ++generation;
    error.value = "";
    try {
      const photo = await preparePhoto(selected);
      // 远程非安全上下文没有 Web Crypto 摘要。先比较缩略图，再核对适屏副本。
      if (!crypto.subtle) {
        for (const id of gallery.value.ids) {
          if (await storage.read(id, true) === photo.thumb && await storage.read(id, false) === photo.full) {
            photo.id = id;
            break;
          }
        }
      }
      if (token !== generation || !connected()) return;
      previewFit.value = gallery.value.fits[photo.id] ?? "cover";
      upload.value = photo;
    } catch (reason) {
      if (token !== generation) return;
      error.value = reason instanceof Error && reason.message === "limit"
        ? (en ? "Choose an image up to 25 MiB and 60 megapixels." : "请选择不超过 25 MiB 和 6000 万像素的图片。")
        : noImage;
    }
  }

  function dialog(photo: Photo) {
    function cancel() {
      if (!saving.value) { generation++; upload.value = undefined; error.value = ""; }
    }
    return h("dialog", { class: "wp-dialog", "aria-label": en ? "Preview wallpaper" : "预览壁纸",
      onVnodeMounted: node => (node.el as HTMLDialogElement).showModal(),
      onCancel(e: Event) { e.preventDefault(); cancel(); },
    }, [
      h("strong", en ? "Preview wallpaper" : "预览壁纸"),
      h("img", { alt: "", src: photo.full, style: {
        width: "min(100%, " + 52 * window.innerWidth / window.innerHeight + "vh)",
        aspectRatio: window.innerWidth + " / " + window.innerHeight, objectFit: previewFit.value,
      } }),
      modes(previewFit.value, mode => { previewFit.value = mode; }),
      error.value && h("p", { role: "alert" }, error.value),
      h("footer", [
        h("button", { onClick: cancel, disabled: saving.value }, en ? "Cancel" : "取消"),
        h("button", { class: "wp-apply", disabled: saving.value || !connected(),
          onClick: () => select(photo.id, previewFit.value, gallery.value.ids.includes(photo.id) ? undefined : photo),
        }, en ? "Set wallpaper" : "设为壁纸"),
      ]),
    ]);
  }

  function tile(id: string, label: string, small?: string) {
    const selected = active.value === id;
    return h("button", {
      key: id, class: "wp-tile", title: label, "aria-label": label, "aria-pressed": selected,
      disabled: saving.value || loading.value || !connected(), onClick: () => select(id),
    }, [
      small ? h("img", { src: small, alt: "" }) : h("img", {
        alt: "", async onVnodeMounted(node) {
          const thumb = node.el as HTMLImageElement;
          try {
            const url = await ready(await storage.read(id, true));
            if (thumb.isConnected) thumb.src = url;
          } catch { error.value = readError; }
        },
      }),
      h("span", label), selected && h("i", { "aria-hidden": "true" }, "✓"),
    ]);
  }

  function removeCopy(id: string) {
    if (!window.confirm(en ? "Remove this copy from the library? The original file is unaffected."
      : "从图库移除这张壁纸？原文件不会删除。")) return;
    const next = id === active.value ? first : active.value;
    void select(next, id === active.value ? "cover" : fit.value, undefined, id);
  }

  function render() {
    const disabled = loading.value || saving.value || !connected();
    return h("section", { class: "wp-library" }, [
      h("header", [
        h("h2", t.wallpaper),
        h("button", { class: "wp-reset", disabled, onClick: () => select(first, "cover") },
          en ? "Restore default" : "恢复默认"),
      ]),
      h("div", { class: "wp-grid" }, works.map(work => tile(work.id, en ? work.title : work.zh, bundled(work.id, true)))),
      h("div", { class: "wp-options" }, [
        h("div", { class: "wp-classics" }, scenes.map((id, i) => h("button", {
          "aria-pressed": id === active.value, disabled, onClick: () => select(id),
        }, [h("i", { class: "obs-scene-" + i }), t[id]]))),
        legacy(active.value) < 0 && modes(fit.value, mode => { void select(active.value, mode); }),
      ]),
      h("h3", en ? "My wallpapers" : "我的壁纸"),
      h("input", { hidden: true, type: "file", ref: file, accept: "image/jpeg,image/png,image/webp",
        onChange: (e: Event) => preview(e.target as HTMLInputElement) }),
      h("div", { class: "wp-personal" }, [
        h("button", { class: "wp-upload", disabled: disabled || volatile.value,
          onClick: () => file.value?.click() }, [h("span", { "aria-hidden": "true" }, "+"), en ? "Upload image" : "上传图片"]),
        ...gallery.value.ids.map((id, i) => h("div", { key: id }, [
          tile(id, (en ? "Photo " : "照片 ") + (i + 1)),
          h("button", { class: "wp-delete", "aria-label": (en ? "Remove photo " : "从图库移除照片 ") + (i + 1),
            disabled, onClick: () => removeCopy(id) }, "×"),
        ])),
      ]),
      h("small", volatile.value ? (oldHost ? temporary : localOnly) : prefs.native
        ? (en ? "Saved on this device for this instance." : "图片仅保存在本机的当前实例中。")
        : (en ? "Saved in this browser. Clearing site data or ending private browsing removes images."
          : "图片保存在此浏览器，清除站点数据或退出隐私窗口后会移除。")),
      !upload.value && error.value && h("p", { role: "alert" }, error.value),
      sourceInfo(),
      upload.value && dialog(upload.value),
    ]);
  }
  const catalog = [
    ...works.map(work => ({ id: work.id, title: work.title, zh: work.zh })),
    ...scenes.map(id => ({ id, title: id, zh: t[id] })),
  ];
  return { background, render, active, fit, select, catalog, error };
}
