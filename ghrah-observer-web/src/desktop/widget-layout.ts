// SPDX-License-Identifier: Apache-2.0
import { computed, h, nextTick, onUnmounted, ref, type Ref, type VNodeChild } from "vue";
import { language } from "./locale.ts";
import {
  getWidgetMinSize,
  loadWidgetPositions,
  loadWidgetSizes,
  pointFromRect,
  resizeAnchoredWidget,
  resizeFlowWidget,
  saveWidgetPositions,
  saveWidgetSizes,
  WIDGET_RESIZE_LARGE_STEP,
  WIDGET_RESIZE_STEP,
  type WidgetPoint,
  type WidgetSize,
} from "./widget-geometry.ts";

const en = language === "en";

interface KeyboardResizeSession {
  readonly index: number;
  readonly hadPos: boolean;
  readonly beforePos: WidgetPoint | undefined;
  readonly beforeSize: WidgetSize | undefined;
}

export function useWidgetLayout(userId: string | undefined, mask: Ref<number>, names: string[]) {
  // 延迟访问 localStorage，兼容浏览器禁用存储时 getter 抛错的情况。
  const storage = {
    getItem: (key: string) => window.localStorage.getItem(key),
    setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  };
  const posFailed = ref(false);
  const sizeFailed = ref(false);
  const failed = computed(() => posFailed.value || sizeFailed.value);
  const positions = ref<Record<number, WidgetPoint>>(loadWidgetPositions(userId, names.length, storage));
  const sizes = ref<Record<number, WidgetSize>>(loadWidgetSizes(userId, names.length, storage));
  const slotHeights = ref<Record<number, number>>({});
  const cardElements = new Map<number, HTMLElement>();
  let layoutGeneration = 0;

  function persistPositions(): boolean {
    const ok = saveWidgetPositions(userId, positions.value, storage);
    posFailed.value = !ok;
    return ok;
  }

  function persistSizes(): boolean {
    const ok = saveWidgetSizes(userId, sizes.value, storage);
    sizeFailed.value = !ok;
    return ok;
  }

  function persistLayout(includePositions: boolean) {
    persistSizes();
    if (includePositions) persistPositions();
  }

  const active = ref(-1);
  const moving = ref(-1);
  const resizing = ref(-1);
  let finishActive: ((reason: "interrupt" | "undo") => void) | undefined;
  let kbResize: KeyboardResizeSession | undefined;

  onUnmounted(() => {
    finishActive?.("interrupt");
    kbResize = undefined;
  });

  function readGeometry(card: HTMLElement) {
    const area = card.closest("aside")!.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    return {
      area: { width: area.width, height: area.height },
      rect: {
        left: box.left - area.left,
        top: box.top - area.top,
        width: box.width,
        height: box.height,
      },
    };
  }

  function isPrimaryActivation(event: PointerEvent): boolean {
    if (!event.isPrimary) return false;
    return event.pointerType === "mouse" ? event.button === 0 : event.button <= 0;
  }

  // 按可移动距离的比例保存位置，工作区缩小时仍能看到整张卡片。
  function beginMove(event: PointerEvent, i: number) {
    if (!isPrimaryActivation(event) || finishActive) return;
    kbResize = undefined;
    active.value = i;
    const handle = event.currentTarget as HTMLElement;
    const card = handle.closest("section")!;
    const { area, rect: start } = readGeometry(card);
    const before = positions.value[i];
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let done = false;

    try { handle.setPointerCapture(event.pointerId); } catch { /* 合成事件或受限环境降级到 window 监听。 */ }
    handle.focus({ preventScroll: true });

    function apply(e: PointerEvent) {
      if (e.pointerId !== event.pointerId) return;
      const dx = e.clientX - event.clientX;
      const dy = e.clientY - event.clientY;
      if (moving.value < 0 && Math.hypot(dx, dy) < 3) return;
      if (moving.value < 0 && slotHeights.value[i] === undefined) {
        slotHeights.value[i] = Math.round(start.height);
      }
      moving.value = i;
      positions.value[i] = pointFromRect(start.left + dx, start.top + dy, start.width, start.height, area);
    }

    function finish(reason: "release" | "interrupt" | "undo") {
      if (done) return;
      done = true;
      listeners.abort();
      try {
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      } catch { /* 忽略捕获释放异常。 */ }
      if (reason === "undo") {
        if (before) positions.value[i] = before;
        else {
          delete positions.value[i];
          delete slotHeights.value[i];
        }
      } else if (moving.value === i) {
        persistPositions();
      }
      moving.value = -1;
      finishActive = undefined;
    }

    finishActive = reason => finish(reason);
    window.addEventListener("pointermove", apply, options);
    window.addEventListener("pointerup", e => {
      if (e.pointerId !== event.pointerId) return;
      apply(e);
      finish("release");
    }, options);
    const interrupt = (e: PointerEvent) => {
      if (e.pointerId === event.pointerId) finish("interrupt");
    };
    window.addEventListener("pointercancel", interrupt, options);
    handle.addEventListener("lostpointercapture", interrupt, { signal: listeners.signal });
    window.addEventListener("blur", () => finish("interrupt"), options);
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      finish("undo");
    }, options);
  }

  // 通过右下角手柄调整卡片尺寸；已定位卡片保持左上角稳定，捕获丢失时保留最后结果不回弹。
  function beginResize(event: PointerEvent, i: number) {
    if (!isPrimaryActivation(event) || finishActive) return;
    event.preventDefault();
    event.stopPropagation();
    kbResize = undefined;
    active.value = i;
    const handle = event.currentTarget as HTMLElement;
    const card = handle.closest("section")!;
    const { area, rect: start } = readGeometry(card);
    const minSize = getWidgetMinSize(i);
    const beforeSize = sizes.value[i];
    const beforePos = positions.value[i];
    const wasPositioned = beforePos !== undefined;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let moved = false;
    let done = false;

    try { handle.setPointerCapture(event.pointerId); } catch { /* 合成事件或受限环境降级到 window 监听。 */ }
    handle.focus({ preventScroll: true });

    function apply(e: PointerEvent) {
      if (e.pointerId !== event.pointerId) return;
      const dx = e.clientX - event.clientX;
      const dy = e.clientY - event.clientY;
      if (!moved && Math.hypot(dx, dy) < 1) return;
      moved = true;
      resizing.value = i;
      if (wasPositioned) {
        const next = resizeAnchoredWidget(start, dx, dy, minSize, area);
        sizes.value[i] = next.size;
        positions.value[i] = next.point;
      } else {
        sizes.value[i] = resizeFlowWidget(start, dx, dy, minSize, area);
      }
    }

    function finish(reason: "release" | "interrupt" | "undo") {
      if (done) return;
      done = true;
      listeners.abort();
      try {
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      } catch { /* 忽略捕获释放异常。 */ }
      if (reason === "undo") {
        if (beforeSize) sizes.value[i] = beforeSize;
        else delete sizes.value[i];
        if (beforePos) positions.value[i] = beforePos;
        else delete positions.value[i];
      } else if (moved) {
        persistLayout(wasPositioned);
      }
      resizing.value = -1;
      finishActive = undefined;
    }

    finishActive = reason => finish(reason);
    window.addEventListener("pointermove", apply, options);
    window.addEventListener("pointerup", e => {
      if (e.pointerId !== event.pointerId) return;
      apply(e);
      finish("release");
    }, options);
    const interrupt = (e: PointerEvent) => {
      if (e.pointerId === event.pointerId) finish("interrupt");
    };
    window.addEventListener("pointercancel", interrupt, options);
    handle.addEventListener("lostpointercapture", interrupt, { signal: listeners.signal });
    window.addEventListener("blur", () => finish("interrupt"), options);
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      finish("undo");
    }, options);
  }

  function onResizeKeydown(event: KeyboardEvent, i: number) {
    if (event.isComposing || finishActive) return;
    if (event.key === "Escape") {
      if (!kbResize || kbResize.index !== i) return;
      event.preventDefault();
      event.stopPropagation();
      const session = kbResize;
      kbResize = undefined;
      if (session.beforeSize) sizes.value[i] = session.beforeSize;
      else delete sizes.value[i];
      if (session.beforePos) positions.value[i] = session.beforePos;
      else delete positions.value[i];
      persistLayout(session.hadPos);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const card = (event.currentTarget as HTMLElement).closest("section")!;
    const { area, rect } = readGeometry(card);
    const minSize = getWidgetMinSize(i);
    const step = event.shiftKey ? WIDGET_RESIZE_LARGE_STEP : WIDGET_RESIZE_STEP;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    const positioned = positions.value[i] !== undefined;
    if (!kbResize || kbResize.index !== i) {
      kbResize = {
        index: i,
        hadPos: positioned,
        beforePos: positions.value[i],
        beforeSize: sizes.value[i],
      };
    }
    if (positioned) {
      const next = resizeAnchoredWidget(rect, dx, dy, minSize, area);
      sizes.value[i] = next.size;
      positions.value[i] = next.point;
    } else {
      sizes.value[i] = resizeFlowWidget(rect, dx, dy, minSize, area);
    }
    persistLayout(positioned);
  }

  function onResizeBlur(i: number) {
    if (kbResize?.index === i) kbResize = undefined;
  }

  function card(i: number, children: VNodeChild[], title = names[i] ?? "") {
    const name = names[i] ?? "";
    const p = positions.value[i];
    const size = sizes.value[i];
    const x = p ? p.x * 100 + "%" : undefined;
    const y = p ? p.y * 100 + "%" : undefined;
    const close = (en ? "Hide " : "关闭") + name;
    const drag = (en ? "Move " : "移动") + name;
    const resizeLabel = en ? `Resize ${name}` : `调整${name}大小`;
    const slotStyle = p
      ? (slotHeights.value[i] !== undefined ? { height: slotHeights.value[i] + "px" } : undefined)
      : size
        ? { width: `min(${size.width}px, 100%)`, height: `min(${size.height}px, 100%)` }
        : undefined;
    // 拖出后保留原来的占位，避免其他卡片突然移到指针下方；缩放期间不撑大占位。
    return h("div", {
      key: i,
      class: ["obs-widget-slot", { "is-custom-size": !p && size !== undefined }],
      style: slotStyle,
    }, [h("section", {
      ref(el) {
        if (el instanceof HTMLElement) {
          cardElements.set(i, el);
          if (p && slotHeights.value[i] === undefined) {
            slotHeights.value[i] = el.offsetHeight;
          }
        } else {
          cardElements.delete(i);
        }
      },
      key: i,
      class: { "is-resizing": resizing.value === i, "is-custom-size": size !== undefined },
      "aria-label": name,
      "data-widget": i,
      onPointerdown: () => { active.value = i; },
      onFocusin: () => { active.value = i; },
      style: {
        zIndex: active.value === i ? 2 : p ? 1 : 0,
        position: p ? "absolute" : "relative",
        left: x,
        top: y,
        transform: p ? "translate(-" + x + ", -" + y + ")" : undefined,
        width: size ? (p ? `min(${size.width}px, 100%)` : "100%") : undefined,
        height: size ? (p ? `min(${size.height}px, 100%)` : "100%") : undefined,
      },
    }, [
      h("div", { class: "obs-widget-tools" }, [
        h("button", {
          type: "button",
          class: "obs-widget-move",
          title: drag,
          "aria-label": drag,
          onPointerdown: (e: PointerEvent) => beginMove(e, i),
          onKeydown(e: KeyboardEvent) {
            if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
            if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key) || finishActive) return;
            e.preventDefault();
            const el = (e.currentTarget as HTMLElement).closest("section")!;
            const { area, rect } = readGeometry(el);
            if (slotHeights.value[i] === undefined) slotHeights.value[i] = Math.round(rect.height);
            const dx = e.key === "ArrowLeft" ? -10 : e.key === "ArrowRight" ? 10 : 0;
            const dy = e.key === "ArrowUp" ? -10 : e.key === "ArrowDown" ? 10 : 0;
            positions.value[i] = pointFromRect(rect.left + dx, rect.top + dy, rect.width, rect.height, area);
            persistPositions();
          },
        }, [h("span", { "aria-hidden": true }, "⠿"), title]),
        h("button", {
          type: "button",
          class: "obs-widget-close",
          title: close,
          "aria-label": close,
          onClick: () => { mask.value &= ~(1 << i); },
        }, "×"),
      ]),
      h("div", { class: "obs-widget-body" }, children),
      h("button", {
        type: "button",
        class: "obs-widget-resize",
        "data-widget-resize": i,
        title: resizeLabel,
        "aria-label": resizeLabel,
        "aria-keyshortcuts": "ArrowLeft ArrowRight ArrowUp ArrowDown Escape",
        onPointerdown: (e: PointerEvent) => beginResize(e, i),
        onKeydown: (e: KeyboardEvent) => onResizeKeydown(e, i),
        onBlur: () => onResizeBlur(i),
      }),
    ])]);
  }

  function reset() {
    finishActive?.("undo");
    kbResize = undefined;
    layoutGeneration += 1;
    positions.value = {};
    slotHeights.value = {};
    persistPositions();
  }

  function resetSizes() {
    finishActive?.("undo");
    kbResize = undefined;
    const generation = ++layoutGeneration;
    const anchors = new Map<number, { left: number; top: number }>();
    for (const [key, size] of Object.entries(sizes.value)) {
      if (!size) continue;
      const index = Number(key);
      if (positions.value[index] === undefined) continue;
      const el = cardElements.get(index);
      if (!el?.closest("aside")) continue;
      const { rect } = readGeometry(el);
      anchors.set(index, { left: rect.left, top: rect.top });
    }
    sizes.value = {};
    persistSizes();
    if (anchors.size === 0) return;
    void nextTick(() => {
      if (generation !== layoutGeneration) return;
      let updated = false;
      for (const [index, anchor] of anchors) {
        if (positions.value[index] === undefined) continue;
        const el = cardElements.get(index);
        if (!el?.closest("aside")) continue;
        const { area, rect } = readGeometry(el);
        positions.value[index] = pointFromRect(anchor.left, anchor.top, rect.width, rect.height, area);
        updated = true;
      }
      if (updated) persistPositions();
    });
  }

  return { card, reset, resetSizes, failed };
}
