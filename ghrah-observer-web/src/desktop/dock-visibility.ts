// SPDX-License-Identifier: Apache-2.0
import { computed, nextTick, onScopeDispose, ref, watch } from "vue";

/** 仅控制 Dock 的可见性。工作区尺寸只随用户设置改变。 */
export function useDockVisibility(canHide: () => boolean, launcherOpen: () => boolean) {
  const element = ref<HTMLElement>();
  const visible = ref(true);
  const available = computed(canHide);
  const held = ref(false);
  const keyboard = ref(false);
  const hover = ref(false);
  const required = computed(() =>
    !available.value || launcherOpen() || held.value || keyboard.value || hover.value);
  let reveal: ReturnType<typeof setTimeout> | undefined;
  let hide: ReturnType<typeof setTimeout> | undefined;

  function cancelReveal() {
    clearTimeout(reveal);
    reveal = undefined;
  }
  function leave() {
    cancelReveal();
    hover.value = false;
  }
  function reset() {
    leave();
    held.value = keyboard.value = false;
  }
  watch(available, active => { if (!active) reset(); });
  watch(required, keep => {
    clearTimeout(hide);
    if (keep) {
      cancelReveal();
      visible.value = true;
    } else {
      hide = setTimeout(() => { visible.value = false; }, 350);
    }
  }, { immediate: true });
  onScopeDispose(() => { cancelReveal(); clearTimeout(hide); });

  // 在桌面上观察指针，底边没有会吞掉点击或拖动的透明元素。
  function move(event: PointerEvent) {
    const dock = element.value;
    if (!dock || event.pointerType === "touch" || event.buttons) return leave();
    const desktop = event.currentTarget as HTMLElement;
    const distance = desktop.getBoundingClientRect().bottom - event.clientY;
    if (distance < 0 || (!visible.value && distance > 4)) return leave();
    const box = dock.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX >= box.right) return leave();
    if (visible.value) {
      hover.value = event.clientY >= box.top || distance <= 4;
      if (hover.value) held.value = false;
    } else if (reveal === undefined) {
      reveal = setTimeout(() => {
        reveal = undefined;
        hover.value = true;
      }, 120);
    }
  }

  function close() {
    reset();
    if (available.value) visible.value = false;
  }
  function toggle(event: MouseEvent) {
    if (visible.value) return close();
    held.value = true;
    if (!event.detail) void nextTick(() => element.value?.querySelector("button")?.focus({ preventScroll: true }));
  }
  function focus(event: FocusEvent) {
    keyboard.value = (event.target as Element).matches(":focus-visible");
    if (keyboard.value) held.value = false;
  }
  return {
    available, visible, move, leave, reset, close, toggle,
    attrs: () => ({
      id: "obs-dock", ref: element, inert: !visible.value,
      onPointerdown: () => { held.value = keyboard.value = false; },
      onFocusin: focus, onFocusout: () => { keyboard.value = false; },
    }),
  };
}
