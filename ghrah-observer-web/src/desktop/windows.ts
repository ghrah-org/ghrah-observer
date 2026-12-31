import { computed, nextTick, reactive, readonly, ref, watch } from "vue";
import type { Ref } from "vue";
import { preferences } from "./protocol.ts";
import { hitZone, move, resize, tile, type Edge, type Rect, type Size, type Zone } from "./snap.ts";

interface Layout {
  id: string;
  minimized: boolean;
  maximized: boolean;
  z: number;
  free: Rect;
  zone?: Zone;
  draft?: Rect;
}

export type Frame = Readonly<Layout>;

export type ArrangeLayout = "side-by-side" | "focus-split" | "grid" | "cascade";

export interface SavedFrame {
  readonly id: string;
  readonly minimized: boolean;
  readonly maximized: boolean;
  readonly z: number;
  readonly free: Rect;
  readonly zone?: Zone;
}

export interface WindowRef { readonly entry: string; readonly id: string }

export function useWindows(windows: Readonly<Ref<readonly WindowRef[]>>) {
  const frames = reactive(new Map<string, Layout>());
  const stage = ref<HTMLElement>();
  let layer = 0;
  const area = ref<Size>({ width: 0, height: 0 });
  const preview = ref<Rect>();
  let active: { id: string; cancel: () => void } | undefined;

  // 顶栏、常驻 Dock 和侧栏由桌面布局占位。浮出的 Dock 不改变这个矩形。
  watch(stage, (root, _, cleanup) => {
    if (!root) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = root;
      if (width === area.value.width && height === area.value.height) return;
      active?.cancel();
      area.value = { width, height };
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined;
    observer?.observe(root);
    cleanup(() => { observer?.disconnect(); active?.cancel(); });
  });
  function rect(frame: Frame): Rect {
    if (frame.draft) return frame.draft;
    const size = area.value;
    if (frame.maximized || size.width <= 620) return tile("n", size);
    if (frame.zone) {
      const zone = size.height < 440 && frame.zone.length === 2
        ? (frame.zone.includes("w") ? "w" : "e") : frame.zone;
      return tile(zone, size);
    }
    const { left, top, width, height } = frame.free;
    return {
      left: Math.max(0, Math.min(left, size.width - width)),
      top: Math.max(0, Math.min(top, size.height - height)),
      width: Math.min(width, size.width), height: Math.min(height, size.height),
    };
  }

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
    if (active?.id === id) active.cancel();
    if (frame) frame.minimized = true;
  }
  function maximize(id: string) {
    const frame = frames.get(id);
    if (active?.id === id) active.cancel();
    if (frame) frame.maximized = !frame.maximized;
  }
  function setMaximized(id: string, desired: boolean) {
    const frame = frames.get(id);
    if (!frame) return;
    if (active?.id === id) active.cancel();
    frame.minimized = false;
    frame.maximized = desired;
    frame.zone = undefined;
    if (front.value?.id !== id) frame.z = ++layer;
  }
  function arrange(ids: readonly string[], layout: ArrangeLayout): SavedFrame[] {
    const valid = ids.filter(id => frames.has(id));
    if (!valid.length) return [];
    const saved: SavedFrame[] = valid.map(id => {
      const f = frames.get(id)!;
      return { id, minimized: f.minimized, maximized: f.maximized, z: f.z, free: { ...f.free }, zone: f.zone };
    });
    const size = area.value.width > 0 && area.value.height > 0
      ? area.value
      : { width: Math.max(640, window.innerWidth), height: Math.max(480, window.innerHeight - 80) };
    const pad = 12;
    const gap = 12;
    const availW = Math.max(320, size.width - pad * 2);
    const availH = Math.max(240, size.height - pad * 2);
    valid.forEach((id, index) => {
      const frame = frames.get(id)!;
      if (active?.id === id) active.cancel();
      frame.minimized = false;
      frame.maximized = false;
      frame.zone = undefined;
      frame.z = ++layer;
      if (layout === "cascade") {
        const w = Math.min(920, Math.round(availW * 0.72));
        const h = Math.min(680, Math.round(availH * 0.76));
        const step = 32;
        frame.free = {
          left: pad + Math.min(index * step, Math.max(0, availW - w)),
          top: pad + Math.min(index * step, Math.max(0, availH - h)),
          width: w, height: h,
        };
      } else if (layout === "grid") {
        const cols = Math.ceil(Math.sqrt(valid.length));
        const rows = Math.ceil(valid.length / cols);
        const cellW = Math.floor((availW - gap * (cols - 1)) / cols);
        const cellH = Math.floor((availH - gap * (rows - 1)) / rows);
        const col = index % cols;
        const row = Math.floor(index / cols);
        frame.free = {
          left: pad + col * (cellW + gap),
          top: pad + row * (cellH + gap),
          width: cellW, height: cellH,
        };
      } else if (layout === "focus-split" && valid.length >= 2) {
        const leftW = Math.floor((availW - gap) * 0.62);
        const rightW = availW - gap - leftW;
        if (index === 0) {
          frame.free = { left: pad, top: pad, width: leftW, height: availH };
        } else {
          const rightCount = valid.length - 1;
          const cellH = Math.floor((availH - gap * (rightCount - 1)) / rightCount);
          frame.free = {
            left: pad + leftW + gap,
            top: pad + (index - 1) * (cellH + gap),
            width: rightW, height: cellH,
          };
        }
      } else {
        const cellW = Math.floor((availW - gap * (valid.length - 1)) / valid.length);
        frame.free = {
          left: pad + index * (cellW + gap),
          top: pad, width: cellW, height: availH,
        };
      }
    });
    return saved;
  }
  function restoreFrames(saved: readonly SavedFrame[]) {
    for (const item of saved) {
      const frame = frames.get(item.id);
      if (!frame) continue;
      if (active?.id === item.id) active.cancel();
      frame.minimized = item.minimized;
      frame.maximized = item.maximized;
      frame.z = item.z;
      frame.free = { ...item.free };
      frame.zone = item.zone;
    }
  }
  // 移动中仅渲染草稿。贴靠和最大化都保留自由窗口尺寸。
  function begin(id: string, x: number, y: number, cleanup: () => void, edge?: Edge) {
    const frame = frames.get(id), root = stage.value, size = area.value;
    if (!frame || !root || size.width <= 620 || (edge && frame.maximized)) return;
    active?.cancel();
    const bounds = root.getBoundingClientRect();
    const start = rect(frame);
    const restore = frame.maximized || !!frame.zone;
    const free = restore ? frame.free : start;
    const anchor = (x - bounds.left - start.left) / start.width;
    const peers = Array.from(frames.values())
      .filter(other => other.id !== id && !other.minimized && !other.maximized).map(rect);
    let zone: Zone | undefined;
    const update = (clientX: number, clientY: number) => {
      const dx = clientX - x, dy = clientY - y;
      if (!frame.draft && Math.hypot(dx, dy) < (edge ? 1 : 4)) return;
      if (edge) {
        frame.draft = resize(start, edge, dx, dy, size);
        return;
      }
      const localX = clientX - bounds.left, localY = clientY - bounds.top;
      const left = restore ? localX - anchor * Math.min(size.width, free.width) : start.left + dx;
      frame.draft = move({ ...free, left, top: start.top + dy }, size, peers);
      zone = hitZone(localX, localY, size);
      preview.value = zone && tile(zone, size);
    };
    const finish = (reason: "release" | "interrupt" | "cancel") => {
      if (active?.cancel !== cancel) return;
      active = undefined;
      cleanup();
      preview.value = undefined;
      const draft = frame.draft;
      frame.draft = undefined;
      if (!draft || reason === "cancel") return;
      const target = reason === "release" ? zone : undefined;
      frame.maximized = target === "n";
      frame.zone = target === "n" ? undefined : target;
      if (!target) frame.free = draft;
    };
    const cancel = () => finish("cancel");
    active = { id, cancel };
    return { update, finish, cancel };
  }
  watch(windows, list => {
    const ids = new Set(list.map(win => win.id));
    if (active && !ids.has(active.id)) active.cancel();
    for (const id of frames.keys()) if (!ids.has(id)) frames.delete(id);
    for (const { id, entry } of list) {
      if (frames.has(id)) continue;
      const w = stage.value?.clientWidth ?? window.innerWidth;
      const h = stage.value?.clientHeight ?? window.innerHeight;
      const compact = entry === preferences;
      const width = Math.min(compact ? 660 : 1180, w * 0.92);
      const height = Math.min(compact ? 640 : 860, h * 0.92);
      const offset = (frames.size % 4) * 18;
      frames.set(id, {
        id, minimized: false, maximized: false, z: ++layer,
        free: { width, height,
          left: Math.min((w - width) / 2 + offset, w - width),
          top: Math.min((h - height) / 2 + offset, h - height),
        },
      });
    }
  }, { immediate: true });

  const visible = readonly(frames);
  return { lookup: (id: string) => visible.get(id), stage, front: computed(() => front.value?.id),
    restore(id: string, frame: Frame) {
      frames.set(id, { id, free: { ...frame.free }, zone: frame.zone, minimized: frame.minimized,
        maximized: frame.maximized, z: frame.z });
    },
    raise, focus, minimize, maximize, setMaximized, arrange, restoreFrames, begin, rect, preview };
}

export function geometry({ width, height, top, left }: Rect) {
  return { width: width + "px", height: height + "px", left: left + "px", top: top + "px" };
}
