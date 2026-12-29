import { hitZone, move, resize, tile, type Edge, type Rect, type Zone } from "./snap.ts";
import { computed, nextTick, reactive, readonly, ref, watch } from "vue";
import type { Ref } from "vue";
import { preferences } from "./protocol.ts";

interface Layout {
  snap?: { zone: Zone; free: Rect };
  id: string;
  minimized: boolean;
  maximized: boolean;
  z: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export type Frame = Readonly<Layout>;

export interface WindowRef { readonly entry: string; readonly id: string }

export function useWindows(windows: Readonly<Ref<readonly WindowRef[]>>) {
  let endGesture: (() => void) | undefined;
  const frames = reactive(new Map<string, Layout>());
  const stage = ref<HTMLElement>();
  let layer = 0;
  const front = computed(() => Array.from(frames.values()).filter(f => !f.minimized)
    .sort((a, b) => b.z - a.z)[0]);

  function focus(frame: Frame) {
    if (front.value?.id !== frame.id) return;
    const element = stage.value?.querySelector<HTMLElement>('[data-window="' + frame.id + '"]');
    if (element && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
  }
  watch(front, frame => { if (frame) void nextTick(() => focus(frame)); });

  function raise(id: string) {
    const frame = frames.get(id);
    if (!frame) return;
    frame.minimized = false;
    if (front.value?.id !== id) frame.z = ++layer;
  }
  function minimize(id: string) {
    const frame = frames.get(id);
    if (frame) frame.minimized = true;
  }
  function maximize(id: string) {
    const frame = frames.get(id);
    if (frame) frame.maximized = !frame.maximized;
  }
  function setMaximized(id: string, value: boolean) {
    const frame = frames.get(id);
    if (frame) {
      frame.minimized = false;
      frame.maximized = value;
      frame.z = ++layer;
    }
  }
  function arrange(ids: readonly string[], layout: "side-by-side" | "focus-split" | "grid" | "cascade") {
    endGesture?.();
    const list = ids.map(id => frames.get(id)).filter((item): item is Layout => !!item);
    if (!list.length) return [];
    const stageW = Math.max(480, stage.value?.clientWidth ?? window.innerWidth);
    const stageH = Math.max(320, stage.value?.clientHeight ?? window.innerHeight);
    const pad = 12;
    const gap = 10;
    const availW = Math.max(360, stageW - pad * 2);
    const availH = Math.max(240, stageH - pad * 2);
    const previous = list.map(frame => ({
      snap: frame.snap, id: frame.id, minimized: frame.minimized, maximized: frame.maximized,
      left: frame.left, top: frame.top, width: frame.width, height: frame.height,
    }));
    for (const frame of list) frame.snap = undefined;
    if (layout === "cascade") {
      const w = Math.min(920, Math.max(420, availW * 0.72));
      const h = Math.min(680, Math.max(300, availH * 0.78));
      list.forEach((frame, idx) => {
        frame.minimized = false;
        frame.maximized = false;
        frame.width = w;
        frame.height = h;
        frame.left = Math.min(pad + idx * 36, Math.max(pad, stageW - w - pad));
        frame.top = Math.min(pad + idx * 28, Math.max(pad, stageH - h - pad));
        frame.z = ++layer;
      });
    } else if (layout === "grid" && list.length > 2) {
      const cols = Math.ceil(Math.sqrt(list.length));
      const rows = Math.ceil(list.length / cols);
      const cellW = Math.max(320, Math.floor((availW - gap * (cols - 1)) / cols));
      const cellH = Math.max(220, Math.floor((availH - gap * (rows - 1)) / rows));
      list.forEach((frame, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        frame.minimized = false;
        frame.maximized = false;
        frame.width = cellW;
        frame.height = cellH;
        frame.left = pad + col * (cellW + gap);
        frame.top = pad + row * (cellH + gap);
        frame.z = ++layer;
      });
    } else if (layout === "focus-split" && list.length >= 2) {
      const mainW = Math.max(360, Math.floor((availW - gap) * 0.6));
      const sideW = Math.max(320, availW - gap - mainW);
      const [first, ...rest] = list;
      first!.minimized = false;
      first!.maximized = false;
      first!.left = pad;
      first!.top = pad;
      first!.width = mainW;
      first!.height = availH;
      first!.z = ++layer;
      const sideH = Math.max(200, Math.floor((availH - gap * (rest.length - 1)) / rest.length));
      rest.forEach((frame, idx) => {
        frame.minimized = false;
        frame.maximized = false;
        frame.left = pad + mainW + gap;
        frame.top = pad + idx * (sideH + gap);
        frame.width = sideW;
        frame.height = sideH;
        frame.z = ++layer;
      });
    } else {
      const count = list.length;
      const cellW = Math.max(320, Math.floor((availW - gap * (count - 1)) / count));
      list.forEach((frame, idx) => {
        frame.minimized = false;
        frame.maximized = false;
        frame.width = cellW;
        frame.height = availH;
        frame.left = pad + idx * (cellW + gap);
        frame.top = pad;
        frame.z = ++layer;
      });
    }
    return previous;
  }
  function restoreFrames(snapshots: readonly {
    snap?: Layout["snap"]; id: string; minimized: boolean; maximized: boolean; left: number; top: number; width: number; height: number;
  }[]) {
    endGesture?.();
    for (const snap of snapshots) {
      const frame = frames.get(snap.id);
      if (!frame) continue;
      frame.snap = snap.snap;
      frame.minimized = snap.minimized;
      frame.maximized = snap.maximized;
      const area = stage.value;
      const rect = snap.snap && area
        ? tile(snap.snap.zone, { width: area.clientWidth, height: area.clientHeight }) : snap;
      frame.left = rect.left;
      frame.top = rect.top;
      frame.width = rect.width;
      frame.height = rect.height;
    }
  }
  const preview = ref<Rect>();
  watch(stage, (element, _, cleanup) => {
    if (!element || typeof ResizeObserver === "undefined") return;
    let lastWidth = element.clientWidth, lastHeight = element.clientHeight;
    const observer = new ResizeObserver(() => {
      if (lastWidth === element.clientWidth && lastHeight === element.clientHeight) return;
      lastWidth = element.clientWidth;
      lastHeight = element.clientHeight;
      endGesture?.();
      const area = { width: element.clientWidth, height: element.clientHeight };
      if (!area.width || !area.height) return;
      for (const frame of frames.values()) {
        if (frame.snap) Object.assign(frame, tile(frame.snap.zone, area));
      }
    });
    observer.observe(element);
    cleanup(() => { observer.disconnect(); endGesture?.(); });
  });

  function gesture(event: PointerEvent, id: string, edge?: Edge) {
    const frame = frames.get(id), root = stage.value;
    if (!frame || !root || !event.isPrimary || event.button !== 0 || (edge && frame.maximized)
      || (event.target as Element).closest("button") || window.matchMedia("(max-width: 620px)").matches) return;
    endGesture?.();
    const handle = event.currentTarget as HTMLElement;
    const bounds = root.getBoundingClientRect();
    const area = { width: root.clientWidth, height: root.clientHeight };
    const read = (element: HTMLElement): Rect => ({
      left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight,
    });
    const box = handle.parentElement!;
    const start = read(box);
    const peers = Array.from(root.querySelectorAll<HTMLElement>(":scope > .obs-window:not([hidden],.maximized)"))
      .filter(other => other !== box).map(read);
    const before = { ...frame };
    const free = frame.snap?.free ?? (frame.maximized ? {
      left: frame.left, top: frame.top, width: frame.width, height: frame.height,
    } : start);
    const restore = !!frame.snap || frame.maximized;
    let moved = false;
    let zone: Zone | undefined;
    handle.setPointerCapture(event.pointerId);
    // 松手可能被嵌套控件截断。只有显式撤销才回滚，失焦或丢失捕获时保留最后一帧。
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const finish = (reason: "release" | "interrupt" | "undo") => {
      listeners.abort();
      handle.onpointermove = null;
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      endGesture = undefined;
      preview.value = undefined;
      if (!moved) return;
      if (reason === "undo") Object.assign(frame, before, { snap: before.snap });
      if (reason !== "release" || !zone) return;
      if (zone === "n") Object.assign(frame, free, { maximized: true });
      else Object.assign(frame, tile(zone, area), { snap: { zone, free } });
    };
    endGesture = () => finish("interrupt");
    window.addEventListener("pointerup", e => {
      if (e.pointerId === event.pointerId) finish("release");
    }, options);
    const interrupt = (e: PointerEvent) => {
      if (e.pointerId === event.pointerId) finish("interrupt");
    };
    window.addEventListener("pointercancel", interrupt, options);
    handle.addEventListener("lostpointercapture", interrupt, options);
    window.addEventListener("blur", endGesture, options);
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      finish("undo");
    }, options);
    handle.onpointermove = e => {
      if (e.pointerId !== event.pointerId) return;
      const dx = e.clientX - event.clientX, dy = e.clientY - event.clientY;
      if (!moved && !edge && Math.hypot(dx, dy) < 4) return;
      moved = true;
      frame.snap = undefined;
      frame.maximized = false;
      if (edge) {
        Object.assign(frame, resize(start, edge, dx, dy, area));
        return;
      }
      const x = e.clientX - bounds.left, y = e.clientY - bounds.top;
      const left = restore ? x - (event.clientX - bounds.left - start.left) / start.width * free.width : start.left + dx;
      const top = start.top + dy;
      Object.assign(frame, move({ ...free, left, top }, area, peers));
      zone = hitZone(x, y, area);
      preview.value = zone && tile(zone, area);
    };
  }
  watch(windows, list => {
    const ids = new Set(list.map(win => win.id));
    for (const id of frames.keys()) if (!ids.has(id)) { endGesture?.(); frames.delete(id); }
    for (const { id, entry } of list) {
      if (frames.has(id)) continue;
      const w = stage.value?.clientWidth ?? window.innerWidth;
      const h = stage.value?.clientHeight ?? window.innerHeight;
      const compact = entry === preferences;
      const width = Math.min(compact ? 520 : 1180, w * 0.92);
      const height = Math.min(compact ? 580 : 860, h * 0.92);
      const offset = (frames.size % 4) * 18;
      frames.set(id, {
        id, minimized: false, maximized: false, z: ++layer, width, height,
        left: Math.min((w - width) / 2 + offset, w - width),
        top: Math.min((h - height) / 2 + offset, h - height),
      });
    }
  }, { immediate: true });

  const visible = readonly(frames);
  return { lookup: (id: string) => visible.get(id), stage, front: computed(() => front.value?.id),
    preview, raise, focus, minimize, maximize, setMaximized, arrange, restoreFrames, gesture };
}

export function geometry(frame: Frame) {
  const { width, height, top, left, z } = frame;
  if (frame.maximized) return { zIndex: z };
  return {
    zIndex: z, width: width + "px", height: height + "px",
    left: "clamp(0px, " + left + "px, 100% - " + width + "px)",
    top: "clamp(0px, " + top + "px, 100% - " + height + "px)",
  };
}
