import { computed, h, ref, watch } from "vue";
import { loadPrefs, savePrefs } from "./desktop-prefs.ts";
import { useWidgets, labels } from "./widgets.ts";
import { language, t } from "./locale.ts";
import { landscape } from "./art.ts";

export function usePreferences(
  userId: string | undefined,
  unpinned: Set<string>,
  initialScene = 0,
  onSceneChange?: (scene: number) => void,
) {
  // 延迟访问 localStorage，兼容浏览器禁用存储时 getter 抛错的情况。
  const storage = {
    getItem: (key: string) => window.localStorage.getItem(key),
    setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  };
  const initial = loadPrefs(userId, storage);
  const scene = ref(initial.scene ?? initialScene);
  const background = computed(() => landscape(scene.value));
  const mask = ref(initial.widgets ?? 7);
  const { render: widgets, reset, resetSizes, failed: positionFailed } = useWidgets(userId, mask);
  const compact = ref(initial.compact);
  const shortcuts = ref(initial.shortcuts);
  for (const name of initial.unpinned) unpinned.add(name);
  const failed = ref(false);
  watch([compact, shortcuts, () => [...unpinned], mask, scene],
    ([dock, icons, names, flags, image], [oldDock, oldIcons, previous, oldFlags, oldImage]) => {
      // 合并本页的改动，保留其他标签页更新的选项。写入失败后重试完整状态。
      const prefs = loadPrefs(userId, storage);
      if (failed.value || dock !== oldDock) prefs.compact = dock;
      if (failed.value || icons !== oldIcons) prefs.shortcuts = icons;
      if (failed.value || flags !== oldFlags) prefs.widgets = flags;
      if (failed.value || image !== oldImage) {
        if (userId && image < 3) delete prefs.scene;
        else prefs.scene = image;
      }
      const pins = new Set(prefs.unpinned);
      for (const name of previous) if (!unpinned.has(name)) pins.delete(name);
      for (const name of names) if (!previous.includes(name)) pins.add(name);
      prefs.unpinned = failed.value ? names : [...pins];
      failed.value = !savePrefs(userId, prefs, storage);
    });
  function setScene(next: number, notify = false) {
    scene.value = next;
    if (notify) onSceneChange?.(next);
  }
  function setCompact(next: boolean) {
    compact.value = next;
  }
  function setShortcuts(next: boolean) {
    shortcuts.value = next;
  }
  function option(label: string, state: typeof compact) {
    return h("label", [label, h("input", {
      type: "checkbox", checked: state.value, onChange: () => { state.value = !state.value; },
    })]);
  }
  const previews = [t.dawn, t.sunset, t.night, ...labels.scenes].map((label, i) => ({
    label, image: landscape(i, "obs-thumb-" + i + "-"),
  }));
  function render() {
    return h("div", { class: "obs-settings" }, [
      h("h2", t.wallpaper),
      h("div", { class: "obs-scenes" }, previews.map(({ label, image }, i) =>
        h("button", {
          "aria-pressed": scene.value === i, onClick: () => setScene(i, true),
        }, [h("span", { class: "obs-swatch" }, [image]), label]))),
      h("h2", { class: "obs-widget-heading" }, [labels.widgets,
        h("button", { type: "button", onClick: reset }, language === "en" ? "Reset positions" : "重置位置"),
      ]),
      h("div", { class: "obs-widget-options" }, labels.names.map((name, i) =>
        h("button", { type: "button", "aria-pressed": !!(mask.value & (1 << i)),
          onClick: () => { mask.value ^= 1 << i; } }, [(mask.value & (1 << i) ? "✓ " : "＋ ") + name]))),
      h("div", { class: "obs-widget-actions" }, [
        h("button", {
          type: "button",
          class: "obs-widget-reset-sizes",
          onClick: resetSizes,
        }, language === "en" ? "Reset sizes" : "恢复默认尺寸"),
      ]),
      option(t.compact, compact),
      option(t.showShortcuts, shortcuts),
      h("small", { role: "status" }, failed.value || positionFailed.value ? t.localFailed : t.local),
    ]);
  }
  return { widgets, render, scene, compact, shortcuts, background, setScene, setCompact, setShortcuts };
}
