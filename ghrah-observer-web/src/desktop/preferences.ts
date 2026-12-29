import { h, reactive, ref, watch, type Ref } from "vue";
import { language, t } from "./locale.ts";
import { useWidgetArea } from "./widget-layout.ts";
import { Calendar, calendarName } from "./calendar.ts";
import { calendarDefault, resetWidgetSize, type WidgetLayout } from "./widget-geometry.ts";
import { useWallpaper } from "./wallpaper.ts";
import type { PreferenceStore } from "./desktop-prefs.ts";

export function usePreferences(store: PreferenceStore, connected: () => boolean, stage: Ref<HTMLElement | undefined>) {
  const { initial } = store;
  const wallpaper = useWallpaper(store, connected);
  const autoHide = ref(initial.autoHide);
  const compact = ref(initial.compact);
  const shortcuts = ref(initial.shortcuts);
  const calendarVisible = ref(initial.calendarVisible);
  const widgetArea = useWidgetArea(stage, calendarVisible);
  const calendarLayout = ref(initial.calendarLayout);
  const unpinned = reactive(new Set(initial.unpinned));
  const failed = ref(store.failed);
  function save(patch: Parameters<PreferenceStore["save"]>[0]) {
    void store.save(patch).then(ok => { failed.value = !ok; });
  }
  watch(calendarVisible, value => save({ calendarVisible: value }));
  function changeLayout(value: WidgetLayout) {
    calendarLayout.value = value;
    save({ calendarLayout: value });
  }
  function widgets() {
    const area = widgetArea.area.value;
    return calendarVisible.value && area.width > 0 && area.height > 0 &&
      h(Calendar, { area, layout: calendarLayout.value, change: changeLayout });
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
      h("h3", language === "en" ? "Desktop widgets" : "桌面小组件"),
      option(calendarName, calendarVisible, language === "en"
        ? "Drag the month to move. Resize from either bottom corner or use arrow keys."
        : "拖动月份可移动月历，拖动底角可调整大小。也可聚焦后使用方向键。"),
      calendarVisible.value && h("div", { class: "cal-settings" }, [
        h("button", { onClick: () => changeLayout({ ...calendarLayout.value, x: calendarDefault.x, y: calendarDefault.y }) },
          language === "en" ? "Reset position" : "恢复位置"),
        h("button", { onClick: () => changeLayout(resetWidgetSize(calendarLayout.value, calendarDefault, widgetArea.area.value)) },
          language === "en" ? "Reset size" : "恢复尺寸"),
      ]),
      store.temporaryWidgets && h("small", language === "en"
        ? "Calendar changes are temporary. Update the desktop host to save them."
        : "月历调整仅在当前页面生效，升级桌面宿主后可保存。"),
      h("h3", language === "zh-CN" ? "Dock 与快捷方式" : "Dock and shortcuts"),
      option(t.autoHide, autoHide, t.dockHint),
      option(t.compact, compact),
      option(t.showShortcuts, shortcuts),
      notice(),
    ]);
  }
  return { render, widgets, widgetArea, autoHide, compact, shortcuts, background: wallpaper.background, unpinned, failed };
}
