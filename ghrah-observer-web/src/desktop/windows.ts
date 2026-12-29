import { computed, nextTick, reactive, readonly, ref, watch } from "vue";
import type { Ref } from "vue";
import { preferences } from "./protocol.ts";

interface Layout {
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
    const list = ids.map(id => frames.get(id)).filter((item): item is Layout => !!item);
    if (!list.length) return [];
    const stageW = Math.max(480, stage.value?.clientWidth ?? window.innerWidth);
    const stageH = Math.max(320, stage.value?.clientHeight ?? window.innerHeight);
    const pad = 12;
    const gap = 10;
    const availW = Math.max(360, stageW - pad * 2);
    const availH = Math.max(240, stageH - pad * 2);
    const previous = list.map(frame => ({
      id: frame.id, minimized: frame.minimized, maximized: frame.maximized,
      left: frame.left, top: frame.top, width: frame.width, height: frame.height,
    }));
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
    id: string; minimized: boolean; maximized: boolean; left: number; top: number; width: number; height: number;
  }[]) {
    for (const snap of snapshots) {
      const frame = frames.get(snap.id);
      if (!frame) continue;
      frame.minimized = snap.minimized;
      frame.maximized = snap.maximized;
      frame.left = snap.left;
      frame.top = snap.top;
      frame.width = snap.width;
      frame.height = snap.height;
    }
  }
  function gesture(event: PointerEvent, id: string, resize = false) {
    const frame = frames.get(id);
    if (frame) capture(event, frame, resize);
  }
  watch(windows, list => {
    const ids = new Set(list.map(win => win.id));
    for (const id of frames.keys()) if (!ids.has(id)) frames.delete(id);
    for (const { id, entry } of list) {
      if (frames.has(id)) continue;
      const w = stage.value?.clientWidth ?? window.innerWidth;
      const h = stage.value?.clientHeight ?? window.innerHeight;
      const compact = entry === preferences;
      const width = Math.min(compact ? 520 : 1180, w * 0.92);
      const height = Math.min(compact ? 390 : 860, h * 0.92);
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
    raise, focus, minimize, maximize, setMaximized, arrange, restoreFrames, gesture };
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

/** 使用指针捕获，移出标题栏或窗口卸载时不会遗留全局拖动监听。 */
function capture(event: PointerEvent, frame: Layout, resize: boolean) {
  if (event.button !== 0 || frame.maximized || (event.target as Element).closest("button")) return;
  const handle = event.currentTarget as HTMLElement;
  const box = handle.parentElement!;
  const stage = box.parentElement!;
  const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = box;
  handle.setPointerCapture(event.pointerId);
  handle.onpointermove = move => {
    if (move.pointerId !== event.pointerId) return;
    const dx = move.clientX - event.clientX;
    const dy = move.clientY - event.clientY;
    if (resize) {
      frame.width = Math.min(stage.clientWidth - left, Math.max(360, width + dx));
      frame.height = Math.min(stage.clientHeight - top, Math.max(220, height + dy));
    } else {
      frame.left = Math.max(0, Math.min(stage.clientWidth - width, left + dx));
      frame.top = Math.max(0, Math.min(stage.clientHeight - height, top + dy));
    }
  };
  handle.onlostpointercapture = () => { handle.onpointermove = null; };
}
