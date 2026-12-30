import { h, type VNode } from "vue";
import { icon } from "./art.ts";
import { Display } from "./display.ts";
import { badge } from "./badge.ts";
import type { Entry } from "./entries.ts";
import type { DesktopWindow, Operation } from "./topology.ts";
import { waiting } from "./native.ts";
import { tabBar } from "./tabs.ts";
import { t } from "./locale.ts";
import { edges, type Edge } from "./snap.ts";
import { geometry, type Frame, type useWindows } from "./windows.ts";

type Send = (operation: Operation) => void;
type Windows = ReturnType<typeof useWindows>;

/** 松手仅在本次捕获中生效。丢失捕获保留最后的自由位置，不执行贴靠。 */
function gesture(event: PointerEvent, wm: Windows, id: string, edge?: Edge) {
  if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("button")) return;
  const handle = event.currentTarget as HTMLElement;
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  const pointer = event.pointerId;
  const drag = wm.begin(id, event.clientX, event.clientY, () => {
    listeners.abort();
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  }, edge);
  if (!drag) return;
  try {
    handle.setPointerCapture(pointer);
  } catch {
    drag.cancel();
    return;
  }
  handle.addEventListener("pointermove", e => {
    if (e.pointerId === pointer) drag.update(e.clientX, e.clientY);
  }, options);
  window.addEventListener("pointerup", e => {
    if (e.pointerId === pointer) drag.finish("release");
  }, options);
  window.addEventListener("pointercancel", e => {
    if (e.pointerId === pointer) drag.cancel();
  }, options);
  handle.addEventListener("lostpointercapture", e => {
    if (e.pointerId === pointer) drag.finish("interrupt");
  }, options);
  // 只在桌面失焦时取消。拖动标题栏本身也会令应用内的输入框失焦。
  window.addEventListener("blur", drag.cancel, { signal: listeners.signal });
  window.addEventListener("keydown", e => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    drag.cancel();
  }, options);
}

function titlebar(item: Entry, frame: Frame, wm: Windows, send: Send, writable: boolean) {
  const maximize = () => wm.maximize(frame.id);
  const frames = item.frames ?? [];
  const session = item.app?.session;
  const native = session?.windows.get(frame.id);
  const title = native?.title || (frames.length > 1 ? item.title + " · " + t.window + " " + (frames.indexOf(frame) + 1) : item.title);
  const canClose = writable && (!session || (session.phase === "running" && !waiting(native?.close) && !waiting(session.exit)));
  const label = frame.maximized ? t.restore : t.maximize;
  return h("header", {
    key: frame.id, class: "obs-title",
    onPointerdown: (event: PointerEvent) => gesture(event, wm, frame.id),
    onDblclick: (e: MouseEvent) => { if (!(e.target as Element).closest("button")) maximize(); },
  }, [
    badge(item), h("strong", title),
    !session && item.app?.windows.some(win => !win.single) && h("button", { "aria-label": t.newWindow, title: t.newWindow, disabled: !writable,
      onClick: () => send({ action: "newWindow", target: item.app!.id }) }, [icon("newWindow")]),
    h("button", { "aria-label": t.minimize, title: t.minimize, onClick: () => wm.minimize(frame.id) },
      [icon("minimize")]),
    h("button", { "aria-label": label, title: label, onClick: maximize },
      [icon(frame.maximized ? "restore" : "maximize")]),
    h("button", { "aria-label": t.closeWindow, title: session ? t.requestClose : t.keep, disabled: !canClose, onClick: () => send({ action: "close", target: frame.id }) },
      [icon("close")]),
  ]);
}

/** 外框以窗口为键，内容由桌面保管，关闭或合并外框不会卸载内容。 */
export function application(item: Entry, win: DesktopWindow, wm: Windows, selected: Map<string, string>,
  send: Send, writable: boolean, loanControl: VNode | null, labels: ReadonlyMap<string, string>) {
  const frame = wm.lookup(win.id);
  if (!frame) return null;
  const hidden = frame.minimized;
  const maximized = frame.maximized && !frame.draft;
  const session = item.app?.session;
  const native = session?.windows.get(win.id);
  const request = waiting(session?.exit) ? session?.exit : native?.close ?? session?.exit;
  const status = session?.phase === "syncing" ? t.syncing : request ? t[request] : t.noPicture;
  const hostbar = loanControl && (win.native || win.single)
    ? h("div", { class: "obs-hostbar" }, [loanControl]) : null;
  const nativeView = hidden ? null : native?.stream ? h(Display, {
    key: native.stream, token: native.stream, title: native.title || item.title,
    notice: request ? t[request] : undefined,
  }) : native ? h("div", { class: "obs-native", role: "status" }, [
    h("strong", t.nativeWindow), h("span", status),
  ]) : null;
  return h("section", {
    key: win.id, class: ["obs-window", {
      maximized, tiled: !!frame.zone && !frame.draft, front: frame.id === wm.front.value, "has-hostbar": !!hostbar,
    }],
    "aria-label": native?.title || item.title, hidden, inert: hidden, tabindex: -1,
    style: { ...geometry(wm.rect(frame)), zIndex: frame.z }, "data-window": frame.id,
    onPointerdownCapture: () => wm.raise(frame.id),
    onFocusin: () => { if (!hidden) wm.raise(frame.id); },
  }, [
    titlebar(item, frame, wm, send, writable),
    hostbar,
    !win.native && !win.single && tabBar(item.app!, win, selected, send, writable, loanControl, labels),
    win.native ? h("div", { class: ["obs-panes", { paired: !!win.guest }] }, [
      h("div", { class: "obs-content", id: "obs-slot-" + win.id }, [nativeView]),
      win.guest && h("aside", { class: "obs-content", "aria-label": t.guest, id: "obs-guest-" + win.id }),
    ]) : h("div", { class: ["obs-panes", { paired: !!win.guest }] }, [
      h("div", { class: "obs-content", id: "obs-slot-" + win.id },
        win.tabs.length ? [] : [h("p", { class: "obs-empty" }, t.emptyWindow)]),
      win.guest && h("aside", { class: "obs-content", "aria-label": t.guest, id: "obs-guest-" + win.id }),
    ]),
    !maximized && edges.map(edge => h("div", {
      key: edge, class: ["obs-resize", { "obs-grip": edge === "se" }], "data-edge": edge,
      "aria-hidden": true, style: { cursor: edge + "-resize" },
      onPointerdown: (event: PointerEvent) => gesture(event, wm, frame.id, edge),
    })),
  ]);
}
