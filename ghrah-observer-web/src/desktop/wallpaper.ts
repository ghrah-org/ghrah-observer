// SPDX-License-Identifier: Apache-2.0
import { computed, h, onUnmounted, ref, shallowRef, watch } from "vue";
import works from "../wallpapers/wallpapers.json" with { type: "json" };
import { landscape } from "./art.ts";
import { scenes, type PreferenceStore } from "./desktop-prefs.ts";
import { language, t } from "./locale.ts";
import { decode } from "./wallpaper-images.ts";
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
  async function select(id: string, mode = gallery.value.fits[id] ?? "cover") {
    if (saving.value || loading.value || !connected()) return;
    const token = ++generation;
    error.value = "";
    let src: string;
    try {
      src = id === active.value ? image.value : await resolve(id);
    } catch {
      if (token === generation) error.value = readError;
      return;
    }
    if (token !== generation || !connected()) return;
    const previous = gallery.value;
    const next: Gallery = { version: previous.version + 1, current: id,
      fits: { ...previous.fits, [id]: mode }, ids: previous.ids };
    saving.value = true;
    try {
      if (!volatile.value) await storage.save({ next });
      if (token !== generation) return;
      gallery.value = next;
      apply(id, src, mode);
    } catch { error.value = copyError; }
    finally { saving.value = false; }
  }

  function tile(id: string, label: string, small: string) {
    const selected = active.value === id;
    return h("button", {
      key: id, class: "wp-tile", title: label, "aria-label": label, "aria-pressed": selected,
      disabled: saving.value || loading.value || !connected(), onClick: () => select(id),
    }, [
      h("img", { src: small, alt: "" }),
      h("span", label), selected && h("i", { "aria-hidden": "true" }, "✓"),
    ]);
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
      volatile.value && h("small", oldHost ? temporary : localOnly),
      error.value && h("p", { role: "alert" }, error.value),
      sourceInfo(),
    ]);
  }
  return { background, render };
}
