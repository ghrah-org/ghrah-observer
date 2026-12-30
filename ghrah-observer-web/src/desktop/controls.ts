import { h, nextTick, onMounted, onUnmounted, ref } from "vue";
import type { Actions, Entry } from "./entries.ts";
import type { usePreferences } from "./preferences.ts";
import { useLauncher } from "./launcher.ts";
import { useTray } from "./tray.ts";
import { dock } from "./dock.ts";
import { useDockVisibility } from "./dock-visibility.ts";
import { icon } from "./art.ts";
import { useWindowChrome } from "./chrome.ts";
import { language, t } from "./locale.ts";

/** 只协调互斥弹层、外部点击和焦点归还，不写入应用或窗口状态。 */
export function useControls(actions: Actions, canHide: () => boolean, focusWindow: () => void,
  settings: ReturnType<typeof usePreferences>) {
  type Panel = "launcher" | "start" | "tray" | "context";
  const panel = ref<Panel | null>(null);
  const chrome = useWindowChrome();
  const more = ref(false);
  const contextX = ref(0);
  const expanded = () => panel.value === "launcher" || panel.value === "start";
  const visibility = useDockVisibility(canHide, () => panel.value === "launcher");
  let trigger: HTMLElement | null = null;
  const launcher = useLauncher(actions, dismiss, settings.unpinned, settings.failed);
  const bar = useTray(actions, dismiss);
  function dismiss() {
    if (!panel.value) return;
    panel.value = null;
    trigger?.focus({ preventScroll: true });
  }
  function toggle(name: Panel, event: MouseEvent) {
    more.value = false;
    if (name === panel.value) return dismiss();
    trigger = event.currentTarget as HTMLElement;
    panel.value = name;
    if (expanded()) launcher.focus();
    if (name === "context") {
      contextX.value = event.clientX;
      void nextTick(() => document.querySelector<HTMLElement>(".obs-context button")?.focus());
    }
  }
  function outside(event: Event) {
    const target = event.target as Element;
    if (!target.closest(".obs-popup,[aria-controls^=obs-]")) panel.value = null;
    if (!target.closest(".obs-shelf,[aria-controls=obs-dock]")) visibility.reset();
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
    if (panel.value && more.value) {
      more.value = false;
      document.querySelector<HTMLElement>(".obs-system > button[aria-expanded]")?.focus();
    } else if (panel.value) dismiss();
    else if (visibility.available.value && visibility.visible.value) {
      visibility.close();
      focusWindow();
    }
  }
  function startButton() {
    const label = language === "en" ? "Start menu" : "开始菜单";
    return h("button", {
      class: "obs-start", "aria-label": label, title: label, "aria-controls": "obs-launcher",
      "aria-expanded": expanded(), onClick: (e: MouseEvent) => toggle("start", e),
    }, [icon("logo"), h("strong", language === "en" ? "Jiuxia" : "九夏")]);
  }
  function commands() {
    return chrome.commands(dismiss, more.value, () => {
      more.value = !more.value;
      if (more.value) void nextTick(() => document.querySelector<HTMLElement>(".obs-more button")?.focus());
    });
  }
  function dockButton() {
    if (!visibility.available.value) return null;
    const expanded = visibility.visible.value;
    const label = expanded ? t.hideDock : t.showDock;
    return h("button", {
      "aria-label": label, title: label, "aria-controls": "obs-dock", "aria-expanded": expanded,
      onClick(event: MouseEvent) {
        panel.value = null;
        visibility.toggle(event);
      },
    }, [icon("dock")]);
  }
  onMounted(() => {
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", visibility.reset);
  });
  onUnmounted(() => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", escape);
    window.removeEventListener("blur", visibility.reset);
  });
  return {
    move: visibility.move, leave: visibility.leave,
    bar: (items: Entry[], active: Entry | undefined, online: boolean) =>
      bar(items, active, online, panel.value === "tray", e => toggle("tray", e), dockButton(), startButton(),
        chrome.attrs(e => toggle("context", e))),
    borders: chrome.borders,
    topMenu: (items: Entry[]) => panel.value === "start" ? launcher.render(items, true, commands())
      : panel.value === "context" ? h("section", {
        class: "obs-popup obs-context", style: { "--context-x": contextX.value + "px" },
      }, [commands()]) : null,
    launcher: (items: Entry[]) => panel.value === "launcher" ? launcher.render(items, false, commands()) : null,
    dock: (items: Entry[], front?: string) => dock(items.filter(launcher.pinned), actions, front,
      expanded(), e => toggle("launcher", e), visibility.attrs()),
    shortcut: launcher.shortcut,
  };
}
