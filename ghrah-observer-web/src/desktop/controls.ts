import { menuTarget, renderMenu, type MenuTarget } from "./context-menu.ts";
import { h, onMounted, onUnmounted, shallowRef } from "vue";
import type { Actions, Entry } from "./entries.ts";
import type { usePreferences } from "./preferences.ts";
import { useLauncher } from "./launcher.ts";
import { useTray } from "./tray.ts";
import { dock } from "./dock.ts";
import { useDockVisibility } from "./dock-visibility.ts";
import { icon } from "./art.ts";
import { t } from "./locale.ts";

/** 只协调互斥弹层、外部点击和焦点归还，不写入应用或窗口状态。 */
export function useControls(actions: Actions, canHide: () => boolean, focusWindow: () => void,
  settings: ReturnType<typeof usePreferences>) {
  const panel = shallowRef<"launcher" | "tray" | MenuTarget | null>(null);
  const menu = () => typeof panel.value === "object" ? panel.value : null;
  const visibility = useDockVisibility(canHide, () => panel.value === "launcher" || !!menu()?.dock);
  let trigger: HTMLElement | null = null;
  const launcher = useLauncher(actions, dismiss, settings.unpinned, settings.failed);
  const bar = useTray(actions, dismiss);
  function dismiss() {
    if (!panel.value) return;
    panel.value = null;
    trigger?.focus({ preventScroll: true });
  }
  function toggle(name: "launcher" | "tray", event: MouseEvent) {
    if (name === panel.value) return dismiss();
    trigger = event.currentTarget as HTMLElement;
    panel.value = name;
    if (name === "launcher") launcher.focus();
  }
  function contextMenu(event: MouseEvent) {
    const target = menuTarget(event);
    if (!target) return;
    trigger = target.trigger;
    panel.value = target;
  }
  function closeMenu() {
    if (menu()) panel.value = null;
  }
  function outside(event: Event) {
    const target = event.target as Element;
    if (!target.closest(".obs-context-menu")) closeMenu();
    if (!target.closest(".obs-popup,[aria-controls^=obs-]")) panel.value = null;
    if (!target.closest(".obs-shelf,[aria-controls=obs-dock]")) visibility.reset();
  }
  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented) return;
    // 所有窗口共用一张页面。保留已由应用处理的按键，阻止 WebView 默认刷新。
    if (event.key === "F5" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r")) {
      event.preventDefault();
      return;
    }
    if (event.key === "Tab" && menu()) dismiss();
    if (event.key !== "Escape") return;
    if (panel.value) dismiss();
    else if (visibility.available.value && visibility.visible.value) {
      visibility.close();
      focusWindow();
    }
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
    document.addEventListener("keydown", keydown);
    window.addEventListener("blur", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("blur", visibility.reset);
  });
  onUnmounted(() => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", keydown);
    window.removeEventListener("blur", closeMenu);
    window.removeEventListener("resize", closeMenu);
    window.removeEventListener("blur", visibility.reset);
  });
  return {
    contextMenu,
    menu: (items: Entry[], front?: string) =>
      renderMenu(menu(), items, front, actions, settings, launcher.pinAction, dismiss),
    move: visibility.move, leave: visibility.leave,
    bar: (items: Entry[], active: Entry | undefined, online: boolean) =>
      bar(items, active, online, panel.value === "tray", e => toggle("tray", e), dockButton()),
    launcher: (items: Entry[]) => panel.value === "launcher" ? launcher.render(items) : null,
    dock: (items: Entry[], front?: string) => dock(items.filter(launcher.pinned), actions, front,
      panel.value === "launcher", e => toggle("launcher", e), visibility.attrs()),
    shortcut: launcher.shortcut,
  };
}
