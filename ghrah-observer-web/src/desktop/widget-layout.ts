// SPDX-License-Identifier: Apache-2.0
import { computed, onUnmounted, ref, watch, type Ref } from "vue";
import { geometry } from "./windows.ts";
import {
  adjustWidget, widgetRect, WIDGET_RESIZE_LARGE_STEP, WIDGET_RESIZE_STEP,
  type WidgetHandle, type WidgetLayout, type WidgetRect, type WidgetSize,
} from "./widget-geometry.ts";

/** 在窗口工作区内再避开快捷方式和底部 Dock。浮层显隐不改变窗口和小组件的位置。 */
export function useWidgetArea(stage: Ref<HTMLElement | undefined>, enabled: Ref<boolean>) {
  const shelf = ref<HTMLElement>();
  const shortcuts = ref<HTMLElement>();
  const area = ref<WidgetRect>({ left: 0, top: 0, width: 0, height: 0 });
  watch([stage, shortcuts, shelf, enabled], ([root, icons, dock, visible], _, cleanup) => {
    if (!root || !dock || !visible) return;
    const measure = () => {
      const bounds = root.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, dock.getBoundingClientRect().top);
      const left = icons ? icons.offsetLeft + icons.offsetWidth + 10 : 16;
      const top = 16;
      const width = Math.max(0, Math.floor(bounds.width - left - 16));
      const height = Math.max(0, Math.floor(bottom - bounds.top - top - 12));
      const last = area.value;
      if (last.left !== left || last.width !== width || last.height !== height) {
        area.value = { left, top, width, height };
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      cleanup(() => window.removeEventListener("resize", measure));
      return;
    }
    const observer = new ResizeObserver(measure);
    for (const el of [root, icons, dock]) if (el) observer.observe(el);
    cleanup(() => observer.disconnect());
  }, { flush: "post" });
  return { area, shelf, shortcuts };
}

interface Options {
  readonly area: WidgetRect;
  readonly layout: WidgetLayout;
  readonly change: (value: WidgetLayout) => void;
}

export function useWidgetLayout(props: Options, minimum: WidgetSize) {
  const draft = ref<WidgetLayout>();
  const style = computed(() => {
    const { area } = props;
    const rect = widgetRect(draft.value ?? props.layout, area);
    return geometry({ ...rect, left: rect.left + area.left, top: rect.top + area.top });
  });
  let cancel: (() => void) | undefined;
  watch([() => props.area, () => props.layout], () => cancel?.());
  onUnmounted(() => cancel?.());

  function begin(event: PointerEvent, handle: WidgetHandle) {
    if (cancel || !event.isPrimary || event.button !== 0 || (event.target as Element).closest("button")) return;
    const el = event.currentTarget as HTMLElement;
    const id = event.pointerId;
    try { el.setPointerCapture(id); } catch { return; }
    const { area, layout } = props;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    function update(e: PointerEvent) {
      if (e.pointerId !== id) return;
      draft.value = adjustWidget(layout, area, minimum, handle, e.clientX - event.clientX, e.clientY - event.clientY);
    }
    function stop() {
      listeners.abort();
      cancel = undefined;
      draft.value = undefined;
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    }
    cancel = stop;
    el.addEventListener("pointermove", update, options);
    el.addEventListener("pointerup", e => {
      if (e.pointerId !== id) return;
      update(e);
      const next = draft.value;
      stop();
      if (next && (e.clientX !== event.clientX || e.clientY !== event.clientY)) props.change(next);
    }, options);
    for (const name of ["pointercancel", "lostpointercapture"] as const) {
      el.addEventListener(name, e => { if (e.pointerId === id) stop(); }, options);
    }
    window.addEventListener("blur", stop, { signal: listeners.signal });
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      stop();
    }, options);
  }

  function handle(kind: WidgetHandle, label: string) {
    return {
      tabindex: 0, role: "group", title: label, "aria-label": label,
      onPointerdown: (e: PointerEvent) => begin(e, kind),
      onKeydown(e: KeyboardEvent) {
        if (cancel || e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return;
        const step = e.shiftKey ? WIDGET_RESIZE_LARGE_STEP : WIDGET_RESIZE_STEP;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        props.change(adjustWidget(props.layout, props.area, minimum, kind, dx, dy));
      },
    };
  }
  return { handle, style, dragging: computed(() => !!draft.value) };
}
