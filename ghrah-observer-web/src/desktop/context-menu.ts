// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0
import { h, type VNode } from "vue";
import { badge } from "./badge.ts";
import { icon } from "./art.ts";
import type { Actions, Entry } from "./entries.ts";
import type { useLauncher } from "./launcher.ts";
import { t } from "./locale.ts";
import type { usePreferences } from "./preferences.ts";
import { preferences } from "./protocol.ts";

export interface MenuTarget {
  trigger: HTMLElement;
  entry?: string;
  dock: boolean;
  x: number;
  y: number;
}

function editing(event: MouseEvent) {
  const node = event.composedPath()[0];
  if (node instanceof HTMLElement && node.isContentEditable) return true;
  if (node instanceof HTMLTextAreaElement) return true;
  if (node instanceof HTMLInputElement &&
    ["text", "search", "email", "url", "tel", "password", "number"].includes(node.type)) return true;
  // 只给实际点击的选区保留复制菜单。其他窗口里遗留的选区不应放行桌面刷新。
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  if (!(node instanceof Node) || !range.intersectsNode(node)) return false;
  return [...range.getClientRects()].some(rect =>
    event.clientX >= rect.left && event.clientX < rect.right &&
    event.clientY >= rect.top && event.clientY < rect.bottom);
}

/** 在冒泡阶段尊重应用自己的菜单，未接入的非编辑区也不显示浏览器导航。 */
export function menuTarget(event: MouseEvent): MenuTarget | undefined {
  if (event.defaultPrevented || !(event.target instanceof Element) || editing(event)) return;
  event.preventDefault();
  const node = event.target;
  const dock = !!node.closest(".obs-dock");
  if (node.closest(".obs-window, .obs-popup, .obs-widgets")) return;
  if (!dock && !node.closest(".obs-shortcuts") && !node.matches(".obs-stage, .obs-desktop")) return;
  const trigger = node.closest<HTMLElement>("button") ?? (event.currentTarget as HTMLElement);
  const box = trigger.getBoundingClientRect();
  const keyboard = !event.clientX && !event.clientY && event.button === 0;
  return { trigger, entry: trigger.dataset.obsEntry, dock,
    x: keyboard ? box.left : event.clientX, y: keyboard ? box.bottom : event.clientY };
}

function navigate(event: KeyboardEvent) {
  const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button:enabled")];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const next = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1
    : event.key === "Home" ? 0 : event.key === "End" ? -1 : undefined;
  if (next === undefined) return;
  event.preventDefault();
  buttons.at(next % buttons.length)?.focus();
}

export function renderMenu(target: MenuTarget | null, entries: Entry[], front: string | undefined,
  actions: Actions, settings: ReturnType<typeof usePreferences>,
  pinAction: ReturnType<typeof useLauncher>["pinAction"], dismiss: () => void) {
  if (!target) return null;
  // 按最新快照重新解析，菜单打开期间窗口可能被关闭或应用已撤回。
  const entry = entries.find(item => item.key === (target.entry ?? preferences));
  if (!entry) return null;
  function command(label: string, execute: () => void, glyph: VNode, disabled = false, checked?: boolean) {
    return h("button", {
      type: "button", role: checked === undefined ? "menuitem" : "menuitemcheckbox",
      "aria-checked": checked, disabled, tabindex: -1,
      onClick() { dismiss(); execute(); },
    }, [glyph, h("span", label)]);
  }
  function option(label: string, setting: typeof settings.shortcuts) {
    return command(label, () => { setting.value = !setting.value; },
      h("span", { "aria-hidden": true }, setting.value ? "✓" : ""), false, setting.value);
  }
  const minimize = entry.frame && entry.frame.id === front;
  const pin = pinAction(entry);
  const items = target.entry ? [
    h("header", [badge(entry), h("strong", entry.title)]),
    command(minimize ? t.minimize : entry.app ? t.show : t.launch, () => actions.toggle(entry),
      icon(minimize ? "minimize" : entry.app ? "restore" : "open"), actions.disabled(entry)),
    command((pin.pinned ? t.unpin : t.pin).trim(), pin.toggle, icon("pin")),
  ] : [
    command(t.settings, () => actions.open(entry), badge(entry), actions.disabled(entry)),
    option(t.showShortcuts, settings.shortcuts),
    option(t.autoHide, settings.autoHide),
  ];
  return h("div", {
    class: "obs-popup obs-context-menu", role: "menu", "aria-label": target.entry ? entry.title : t.desktop,
    onKeydown: navigate,
    onVnodeMounted(vnode: VNode) {
      const element = vnode.el as HTMLElement;
      const { width, height } = element.getBoundingClientRect();
      const place = (point: number, size: number, limit: number) =>
        Math.max(6, point + size + 6 <= limit ? point : point - size) + "px";
      if (target.dock) {
        const box = target.trigger.getBoundingClientRect();
        const center = box.left + box.width / 2;
        element.style.left = Math.max(6, Math.min(center - width / 2, innerWidth - width - 6)) + "px";
        element.style.top = Math.max(6, box.top - height - 10) + "px";
      } else {
        element.style.left = place(target.x, width, innerWidth);
        element.style.top = place(target.y, height, innerHeight);
      }
      element.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    },
  }, items);
}
