import { computed, h, ref, watch } from "vue";
import { t } from "./locale.ts";
import { landscape } from "./art.ts";

// 与当前桌面标签页一起保留。禁用站点存储时仍可调整本页布局。
function dockOption(key: string, initial: boolean) {
  const state = ref(initial);
  try {
    const value = sessionStorage.getItem(key);
    if (value === "true" || value === "false") state.value = value === "true";
    watch(state, next => {
      try { sessionStorage.setItem(key, String(next)); } catch { /* 仅本页生效 */ }
    });
  } catch { /* 使用默认设置 */ }
  return state;
}

export function usePreferences() {
  const scene = ref(0);
  const background = computed(() => landscape(scene.value));
  const autoHide = dockOption("observer.dock.autoHide", true);
  const compact = dockOption("observer.dock.compact", false);
  const shortcuts = ref(true);
  function option(label: string, state: typeof compact, hint?: string) {
    return h("label", [h("span", [label, hint && h("small", hint)]), h("input", {
      "aria-label": label,
      type: "checkbox", checked: state.value, onChange: () => { state.value = !state.value; },
    })]);
  }
  function render() {
    return h("div", { class: "obs-settings" }, [
      h("h2", t.wallpaper),
      h("div", { class: "obs-scenes" }, [t.dawn, t.sunset, t.night].map((label, i) =>
        h("button", {
          "aria-pressed": scene.value === i, onClick: () => { scene.value = i; },
        }, [h("span", { class: "obs-swatch obs-scene-" + i }), label]))),
      option(t.autoHide, autoHide, t.dockHint),
      option(t.compact, compact),
      option(t.showShortcuts, shortcuts),
      h("small", t.local),
    ]);
  }
  return { render, autoHide, compact, shortcuts, background };
}
