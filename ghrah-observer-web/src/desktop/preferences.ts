import { computed, h, reactive, ref, watch, type Ref } from "vue";
import type { ObserverDesktopActionResult, ObserverDesktopAppControl } from "../host-contract.ts";
import { language, t } from "./locale.ts";
import { useWidgetArea } from "./widget-layout.ts";
import { Calendar, calendarName } from "./calendar.ts";
import { calendarDefault, resetWidgetSize, type WidgetLayout } from "./widget-geometry.ts";
import { ToolWidget, toolNames } from "./tools.ts";
import { arrangeTools, defaults, focusDuration, noteLimit, readyTimer, timeLeft, toggleTimer, type Tool, type ToolState } from "./widget-state.ts";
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
  function createControls(): readonly ObserverDesktopAppControl[] {
    const preferencesControl: ObserverDesktopAppControl = {
      appId: "preferences",
      title: en ? "Desktop Settings" : "桌面设置",
      keywords: ["壁纸", "Dock", "快捷方式", "桌面图标", "桌面设置", "偏好设置", "wallpaper", "dock"],
      getState: () => ({
        wallpaper: wallpaper.active.value,
        wallpaper_fit: wallpaper.fit.value,
        available_wallpapers: wallpaper.catalog.map(w => `${w.id}(${w.zh})`),
        auto_hide: autoHide.value,
        compact_dock: compact.value,
        show_shortcuts: shortcuts.value,
        calendar_visible: calendarVisible.value,
        focus_visible: tools.focusVisible,
        note_visible: tools.noteVisible,
      }),
      actions: [
        {
          name: "set_wallpaper",
          title: "切换桌面壁纸",
          description: "切换内置壁纸或经典背景，参数 wallpaper 可填 ID（如 morning-at-sea、blue-mystic、i-see-stars、dawn）或中文名（如 海上清晨、蓝境、繁星），可选 fit 为 cover 或 contain",
          risk: "write",
          parameters: { wallpaper: "壁纸 ID 或名称", fit: "可选铺满方式 cover | contain" },
          paramSpecs: {
            wallpaper: { type: "string", required: true },
            fit: { enum: ["cover", "contain"] },
          },
        },
        {
          name: "set_layout",
          title: "调整桌面布局",
          description: "调整 Dock 自动隐藏、紧凑 Dock 或桌面快捷方式显示",
          risk: "write",
          parameters: {
            auto_hide: "可选布尔值，自动隐藏 Dock",
            compact_dock: "可选布尔值，紧凑 Dock",
            show_shortcuts: "可选布尔值，显示桌面图标",
          },
          paramSpecs: {
            auto_hide: { type: "boolean" },
            compact_dock: { type: "boolean" },
            show_shortcuts: { type: "boolean" },
          },
        },
        {
          name: "set_widgets",
          title: "切换桌面小组件显示",
          description: "显示或隐藏桌面月历、专注计时或便签小组件",
          risk: "write",
          parameters: {
            calendar: "可选布尔值，显示桌面月历",
            focus: "可选布尔值，显示专注计时",
            note: "可选布尔值，显示便签",
          },
          paramSpecs: {
            calendar: { type: "boolean" },
            focus: { type: "boolean" },
            note: { type: "boolean" },
          },
        },
      ],
      async invoke(action, args): Promise<ObserverDesktopActionResult> {
        if (action === "set_wallpaper") {
          const query = typeof args.wallpaper === "string" ? args.wallpaper.trim() : "";
          if (!query) return { ok: false, summary: "缺少参数 wallpaper。" };
          const needle = query.toLowerCase();
          const matched = wallpaper.catalog.find(item =>
            item.id.toLowerCase() === needle || item.zh === query
            || item.title.toLowerCase() === needle
            || item.zh.includes(query) || item.id.toLowerCase().includes(needle),
          );
          if (!matched) {
            return {
              ok: false,
              summary: `未找到壁纸「${query}」，可选：${wallpaper.catalog.map(w => `${w.zh}(${w.id})`).join("、")}`,
            };
          }
          const nextFit = args.fit === "contain" || args.fit === "cover" ? args.fit : wallpaper.fit.value;
          const prevId = wallpaper.active.value;
          const prevFit = wallpaper.fit.value;
          await wallpaper.select(matched.id, nextFit);
          return {
            ok: wallpaper.active.value === matched.id,
            summary: wallpaper.active.value === matched.id
              ? `已将壁纸切换为「${matched.zh}」`
              : (wallpaper.error.value || `切换壁纸「${matched.zh}」未生效，请检查桌面连接状态。`),
            data: { wallpaper: wallpaper.active.value, fit: wallpaper.fit.value },
            undo: wallpaper.active.value === matched.id
              ? async () => { await wallpaper.select(prevId, prevFit); }
              : undefined,
          };
        }
        if (action === "set_layout") {
          const prev = { autoHide: autoHide.value, compact: compact.value, shortcuts: shortcuts.value };
          const changes: string[] = [];
          if (typeof args.auto_hide === "boolean") {
            autoHide.value = args.auto_hide;
            changes.push(args.auto_hide ? "开启 Dock 自动隐藏" : "关闭 Dock 自动隐藏");
          }
          if (typeof args.compact_dock === "boolean") {
            compact.value = args.compact_dock;
            changes.push(args.compact_dock ? "开启紧凑 Dock" : "关闭紧凑 Dock");
          }
          if (typeof args.show_shortcuts === "boolean") {
            shortcuts.value = args.show_shortcuts;
            changes.push(args.show_shortcuts ? "显示桌面快捷方式" : "隐藏桌面快捷方式");
          }
          if (!changes.length) return { ok: false, summary: "请至少指定一项布局参数。" };
          return {
            ok: true,
            summary: `已更新桌面布局：${changes.join("、")}`,
            data: { auto_hide: autoHide.value, compact_dock: compact.value, show_shortcuts: shortcuts.value },
            undo: () => {
              autoHide.value = prev.autoHide;
              compact.value = prev.compact;
              shortcuts.value = prev.shortcuts;
            },
          };
        }
        if (action === "set_widgets") {
          const prevCal = calendarVisible.value;
          const prevTools = { focusVisible: tools.focusVisible, noteVisible: tools.noteVisible };
          const patch: Partial<ToolState> = {};
          const changes: string[] = [];
          if (typeof args.calendar === "boolean") {
            calendarVisible.value = args.calendar;
            changes.push(args.calendar ? "显示月历" : "隐藏月历");
          }
          if (typeof args.focus === "boolean") {
            patch.focusVisible = args.focus;
            changes.push(args.focus ? "显示专注计时" : "隐藏专注计时");
          }
          if (typeof args.note === "boolean") {
            patch.noteVisible = args.note;
            changes.push(args.note ? "显示便签" : "隐藏便签");
          }
          if (!changes.length) return { ok: false, summary: "请至少指定一个小组件开关。" };
          if (Object.keys(patch).length) update(patch);
          return {
            ok: true,
            summary: `已更新桌面小组件：${changes.join("、")}`,
            data: { calendar: calendarVisible.value, focus: tools.focusVisible, note: tools.noteVisible },
            undo: () => {
              calendarVisible.value = prevCal;
              if (Object.keys(patch).length) update(prevTools);
            },
          };
        }
        return { ok: false, summary: `不支持的桌面设置动作：${action}` };
      },
    };

    const widgetsControl: ObserverDesktopAppControl = {
      appId: "widgets",
      title: language === "en" ? "Desktop Widgets" : "桌面小组件",
      keywords: ["小组件", "月历", "日历", "专注计时", "番茄钟", "倒计时", "便签", "便笺", "calendar", "timer", "focus", "note"],
      getState: () => {
        const now = Date.now();
        const leftMs = timeLeft(tools.focusTimer, now);
        return {
          calendar_visible: calendarVisible.value,
          focus_visible: tools.focusVisible,
          focus_running: Boolean(tools.focusTimer.until && leftMs > 0),
          focus_remaining_sec: Math.ceil(leftMs / 1000),
          note_visible: tools.noteVisible,
          note_length: tools.noteText.length,
          note_preview: tools.noteText.slice(0, 120),
        };
      },
      actions: [
        {
          name: "read_widgets",
          title: "读取小组件内容",
          description: "读取当前便签完整正文与专注计时器状态",
          risk: "read",
        },
        {
          name: "write_note",
          title: "写入桌面便签",
          description: "替换桌面便签正文并自动显示便签小组件（正文通过 content_ref=reply 传入）",
          risk: "write",
          parameters: { text: "便签正文" },
          contentRef: true,
        },
        {
          name: "append_note",
          title: "追加桌面便签",
          description: "向桌面便签末尾追加文本并自动显示便签小组件",
          risk: "write",
          parameters: { text: "要追加的文本" },
          contentRef: true,
        },
        {
          name: "clear_note",
          title: "清空桌面便签",
          description: "清空桌面便签中的全部文字",
          risk: "destructive",
        },
        {
          name: "focus_timer",
          title: "控制专注计时",
          description: "启动、暂停、切换或重置桌面专注计时器（action 为 start | pause | reset | toggle）",
          risk: "write",
          parameters: { action: "start | pause | reset | toggle" },
          paramSpecs: {
            action: { enum: ["start", "pause", "reset", "toggle"], required: true },
          },
        },
      ],
      invoke(action, args): ObserverDesktopActionResult {
        if (action === "read_widgets") {
          const now = Date.now();
          const leftMs = timeLeft(tools.focusTimer, now);
          return {
            ok: true,
            summary: tools.noteText
              ? `已读取便签（${tools.noteText.length} 字）及专注计时状态`
              : "便签当前为空，已读取专注计时状态",
            data: {
              calendar_visible: calendarVisible.value,
              focus_visible: tools.focusVisible,
              focus_running: Boolean(tools.focusTimer.until && leftMs > 0),
              focus_remaining_sec: Math.ceil(leftMs / 1000),
              note_visible: tools.noteVisible,
              note_text: tools.noteText,
            },
          };
        }
        if (action === "write_note" || action === "append_note") {
          const incoming = typeof args.text === "string" ? args.text : "";
          if (!incoming.trim()) return { ok: false, summary: "缺少要写入便签的正文。" };
          const prevText = tools.noteText;
          const prevVisible = tools.noteVisible;
          const combined = action === "append_note" && prevText
            ? `${prevText}\n${incoming}`
            : incoming;
          const clipped = combined.slice(0, noteLimit);
          update({ noteVisible: true, noteText: clipped });
          return {
            ok: true,
            summary: action === "append_note"
              ? `已向桌面便签追加 ${incoming.length} 字`
              : `已写入桌面便签（${clipped.length} 字）`,
            data: { note_length: clipped.length, truncated: combined.length > noteLimit },
            undo: () => update({ noteVisible: prevVisible, noteText: prevText }),
          };
        }
        if (action === "clear_note") {
          const prevText = tools.noteText;
          const prevVisible = tools.noteVisible;
          update({ noteText: "" });
          return {
            ok: true,
            summary: prevText ? `已清空桌面便签（原 ${prevText.length} 字）` : "桌面便签原本为空",
            undo: () => update({ noteVisible: prevVisible, noteText: prevText }),
          };
        }
        if (action === "focus_timer") {
          const op = typeof args.action === "string" ? args.action.trim().toLowerCase() : "start";
          const now = Date.now();
          const prevTimer = { ...tools.focusTimer };
          const prevVisible = tools.focusVisible;
          const left = timeLeft(tools.focusTimer, now);
          const running = Boolean(tools.focusTimer.until && left > 0);
          let nextTimer = tools.focusTimer;
          let label = "";
          if (op === "start") {
            nextTimer = running ? tools.focusTimer : { until: now + (left || focusDuration), remaining: 0 };
            label = running ? "专注计时已在运行中" : "已开始专注计时";
          } else if (op === "pause") {
            nextTimer = running ? { until: 0, remaining: left } : tools.focusTimer;
            label = running ? "已暂停专注计时" : "专注计时当前未运行";
          } else if (op === "reset") {
            nextTimer = { ...readyTimer };
            label = "已重置专注计时（25:00）";
          } else if (op === "toggle") {
            nextTimer = toggleTimer(tools.focusTimer, now);
            label = running ? "已暂停专注计时" : "已开始专注计时";
          } else {
            return { ok: false, summary: `不支持的计时动作：${op}` };
          }
          update({ focusVisible: true, focusTimer: nextTimer });
          return {
            ok: true,
            summary: label,
            data: { running: Boolean(nextTimer.until), remaining_sec: Math.ceil(timeLeft(nextTimer, Date.now()) / 1000) },
            undo: () => update({ focusVisible: prevVisible, focusTimer: prevTimer }),
          };
        }
        return { ok: false, summary: `不支持的小组件动作：${action}` };
      },
    };
    return [preferencesControl, widgetsControl];
  }

  return { render, widgets, widgetArea, autoHide, compact, shortcuts, background: wallpaper.background, unpinned, failed, createControls };
}
