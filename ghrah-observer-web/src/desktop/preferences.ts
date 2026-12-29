import { h, reactive, ref, watch } from "vue";
import { language, t } from "./locale.ts";
import { useWallpaper } from "./wallpaper.ts";
import type { PreferenceStore } from "./desktop-prefs.ts";

export function usePreferences(store: PreferenceStore, connected: () => boolean) {
  const { initial } = store;
  const wallpaper = useWallpaper(store, connected);
  const autoHide = ref(initial.autoHide);
  const compact = ref(initial.compact);
  const shortcuts = ref(initial.shortcuts);
  const unpinned = reactive(new Set(initial.unpinned));
  const failed = ref(store.failed);
  function save(patch: Parameters<PreferenceStore["save"]>[0]) {
    void store.save(patch).then(ok => { failed.value = !ok; });
  }
  watch(autoHide, value => save({ autoHide: value }));
  watch(compact, value => save({ compact: value }));
  watch(shortcuts, value => save({ shortcuts: value }));
  watch(() => [...unpinned], value => save({ unpinned: value }));
  function notice() {
    return h("small", { role: "status" }, failed.value ? t.notSaved :
      store.legacy ? t.legacy : store.native ? t.localInstance : t.local);
  }
  function option(label: string, state: typeof compact, hint?: string) {
    return h("label", [h("span", [label, hint && h("small", hint)]), h("input", {
      "aria-label": label,
      type: "checkbox", checked: state.value, onChange: () => { state.value = !state.value; },
    })]);
  }
  function render() {
    return h("div", { class: "obs-settings" }, [
      wallpaper.render(),
      h("h3", language === "zh-CN" ? "Dock 与快捷方式" : "Dock and shortcuts"),
      option(t.autoHide, autoHide, t.dockHint),
      option(t.compact, compact),
      option(t.showShortcuts, shortcuts),
      notice(),
    ]);
  }
  return { render, autoHide, compact, shortcuts, background: wallpaper.background, unpinned, failed };
}
