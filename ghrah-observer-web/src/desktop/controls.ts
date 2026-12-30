import { h, onMounted, onUnmounted, ref } from "vue";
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
  const panel = ref<"launcher" | "tray" | null>(null);
  const visibility = useDockVisibility(canHide, () => panel.value === "launcher");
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
  function outside(event: Event) {
    const target = event.target as Element;
    if (!target.closest(".obs-popup,[aria-controls^=obs-]")) panel.value = null;
    if (!target.closest(".obs-shelf,[aria-controls=obs-dock]")) visibility.reset();
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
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
    bar: (items: Entry[], title: string, online: boolean, userMenu?: import("vue").VNode | null) =>
      bar(items, title, online, panel.value === "tray", e => toggle("tray", e), dockButton(), userMenu),
    launcher: (items: Entry[]) => panel.value === "launcher" ? launcher.render(items) : null,
    dock: (items: Entry[], front?: string) => dock(items.filter(launcher.pinned), actions, front,
      panel.value === "launcher", e => toggle("launcher", e), visibility.attrs()),
    shortcut: launcher.shortcut,
  };
}
