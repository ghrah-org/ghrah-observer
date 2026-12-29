import { computed, h, reactive, ref, watch, type Ref } from "vue";
import { language, t } from "./locale.ts";
import { useWidgetArea } from "./widget-layout.ts";
import { Calendar, calendarName } from "./calendar.ts";
import { calendarDefault, resetWidgetSize, type WidgetLayout } from "./widget-geometry.ts";
import { ToolWidget, toolNames } from "./tools.ts";
import { arrangeTools, defaults, type Tool, type ToolState } from "./widget-state.ts";
import { useWallpaper } from "./wallpaper.ts";
import type { PreferenceStore } from "./desktop-prefs.ts";

export function usePreferences(store: PreferenceStore, connected: () => boolean, stage: Ref<HTMLElement | undefined>) {
  const { initial } = store;
  const wallpaper = useWallpaper(store, connected);
  const autoHide = ref(initial.autoHide);
  const compact = ref(initial.compact);
  const shortcuts = ref(initial.shortcuts);
  const calendarVisible = ref(initial.calendarVisible);
  const tools = reactive({ ...store.tools.initial });
  const toolFailed = ref(store.tools.failed);
  const enabled = computed(() => calendarVisible.value || tools.focusVisible || tools.noteVisible);
  const widgetArea = useWidgetArea(stage, enabled);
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
  const en = language === "en";
  const ids = ["focus", "note"] as const;
  const placements = computed(() => arrangeTools(tools, widgetArea.area.value,
    calendarVisible.value ? calendarLayout.value : undefined));
  function update(change: Partial<ToolState>) {
    Object.assign(tools, change);
    void store.tools.save(change).then(ok => { toolFailed.value = !ok; });
  }

  // 同层卡片重叠时允许点击或聚焦置前，始终留在应用窗口下方。
  const front = ref<Tool | "calendar">();
  function layer(id: Tool | "calendar") {
    const raise = () => { front.value = id; };
    return { key: id, style: { zIndex: front.value === id ? 1 : 0 },
      onPointerdown: raise, onFocusin: raise };
  }
  function widgets() {
    const area = widgetArea.area.value;
    if (!enabled.value || !area.width || !area.height) return null;
    const warning = store.tools.temporary ? (en ? "Temporary" : "仅本页")
      : toolFailed.value ? (en ? "Not saved" : "未保存") : undefined;
    return h("div", { class: "obs-widgets" }, [
      calendarVisible.value && h(Calendar, {
        ...layer("calendar"), area, layout: calendarLayout.value, change: changeLayout,
      }),
      ...ids.map(id => tools[`${id}Visible`] && h(ToolWidget, {
        ...layer(id), area, tool: id, layout: placements.value[id], warning,
        change: (value: WidgetLayout) => update({ [id + "Layout"]: { ...value, auto: false } }),
        timer: tools.focusTimer, update: focusTimer => update({ focusTimer }),
        text: tools.noteText, write: noteText => update({ noteText }),
      })),
    ]);
  }
  function toolSettings(id: Tool) {
    const name = toolNames[id];
    const checked = tools[`${id}Visible`];
    const layout = tools[`${id}Layout`];
    const position = en ? "Reset position" : "恢复位置";
    const size = en ? "Reset size" : "恢复尺寸";
    return h("div", { class: "tool-settings", key: id }, [
      h("label", [h("span", name), h("input", {
        type: "checkbox", checked, "aria-label": name, onChange: () => update({ [id + "Visible"]: !checked }),
      })]),
      checked && h("div", { class: "cal-settings" }, [
        h("button", { "aria-label": en ? "Reset " + name + " position" : "恢复" + name + "位置",
          onClick: () => update({ [id + "Layout"]: { ...layout, auto: true } }) }, position),
        h("button", { "aria-label": en ? "Reset " + name + " size" : "恢复" + name + "尺寸",
          onClick: () => update({ [id + "Layout"]: {
            ...resetWidgetSize(layout, defaults[id], widgetArea.area.value), auto: layout.auto,
          } }) }, size),
      ]),
    ]);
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
        ? "Drag a title to move. Resize from either bottom corner or use arrow keys."
        : "拖动标题可移动小组件，拖动底角可调整大小。也可聚焦后使用方向键。"),
      calendarVisible.value && h("div", { class: "cal-settings" }, [
        h("button", { onClick: () => changeLayout({ ...calendarLayout.value, x: calendarDefault.x, y: calendarDefault.y }) },
          language === "en" ? "Reset position" : "恢复位置"),
        h("button", { onClick: () => changeLayout(resetWidgetSize(calendarLayout.value, calendarDefault, widgetArea.area.value)) },
          language === "en" ? "Reset size" : "恢复尺寸"),
      ]),
      store.temporaryWidgets && h("small", language === "en"
        ? "Calendar changes are temporary. Update the desktop host to save them."
        : "月历调整仅在当前页面生效，升级桌面宿主后可保存。"),
      ...ids.map(toolSettings),
      h("small", { class: "tool-storage" }, store.tools.temporary
        ? (en ? "Focus and notes are temporary on this desktop." : "当前桌面的专注计时和便签仅在本页生效。")
        : toolFailed.value ? t.notSaved
        : store.native ? (en ? "Timer and note saved on this device for this instance." : "计时与便签保存在本机的当前实例。")
        : (en ? "Saved in this browser. Clearing site data removes your note and timer." : "计时与便签保存在此浏览器，清除站点数据后会移除。")),
      h("h3", language === "zh-CN" ? "Dock 与快捷方式" : "Dock and shortcuts"),
      option(t.autoHide, autoHide, t.dockHint),
      option(t.compact, compact),
      option(t.showShortcuts, shortcuts),
      notice(),
    ]);
  }
  return { render, widgets, widgetArea, autoHide, compact, shortcuts, background: wallpaper.background, unpinned, failed };
}
