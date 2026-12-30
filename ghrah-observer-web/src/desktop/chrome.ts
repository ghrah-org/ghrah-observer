// SPDX-License-Identifier: Apache-2.0
import { h, onMounted, onUnmounted, ref } from "vue";
import { icon } from "./art.ts";
import { language, t } from "./locale.ts";

type Action = "attach" | "detach" | "drag" | "menu" | "state" | "toggle" | "minimize" | "close";
interface NativeWindow extends Window {
  __GHRAH_CHROME__?: "mac" | "custom";
  __TAURI_INTERNALS__?: { invoke(command: string, args: { action: Action }): Promise<boolean> };
}

// 新旧桌面可能同一轮卸载和挂载，装饰切换必须保持先后顺序。
let transition = Promise.resolve();

export function useWindowChrome() {
  const host = window as NativeWindow;
  const platform = host.__GHRAH_CHROME__, bridge = host.__TAURI_INTERNALS__;
  const supported = (platform === "mac" || platform === "custom")
    && typeof bridge?.invoke === "function" && window.top === window && location.pathname === "/desktop";
  const ready = ref(false), maximized = ref(false);
  let press: PointerEvent | undefined;
  let timer = 0, mounted = false, attached = false;
  async function send(action: Action) {
    if (!supported || !bridge) return;
    if (action === "attach" ? !mounted : !attached) return;
    try {
      const state = await bridge.invoke("desktop_window", { action });
      if (typeof state !== "boolean") throw new Error("宿主返回了未知的窗口状态");
      if (action === "attach") {
        attached = true;
        ready.value = mounted;
      }
      if (["state", "toggle", "attach"].includes(action)) maximized.value = state;
    } catch (error) {
      console.warn("桌面窗口操作失败", action, error);
    } finally {
      if (action === "detach") attached = false;
    }
  }
  function refresh() {
    if (!ready.value || platform !== "custom") return;
    clearTimeout(timer);
    timer = window.setTimeout(() => void send("state"), 100);
  }
  function attach() {
    if (!supported || mounted) return;
    mounted = true;
    transition = transition.then(() => send("attach"));
    window.addEventListener("resize", refresh);
  }
  function detach() {
    if (!mounted) return;
    press = undefined;
    mounted = ready.value = false;
    clearTimeout(timer);
    window.removeEventListener("resize", refresh);
    transition = transition.then(() => send("detach"));
  }
  onMounted(() => {
    if (!supported) return;
    attach();
    window.addEventListener("pagehide", detach);
    window.addEventListener("pageshow", attach);
  });
  onUnmounted(() => {
    detach();
    window.removeEventListener("pagehide", detach);
    window.removeEventListener("pageshow", attach);
  });

  function draggable(e: MouseEvent) {
    return ready.value && e.button === 0 &&
      !(e.target as Element).closest("button, input, select, a, .obs-popup, [contenteditable]");
  }
  function button(action: Action, name: Parameters<typeof icon>[0], label: string) {
    return h("button", {
      type: "button", "aria-label": label, title: label, onClick: () => void send(action),
    }, [icon(name)]);
  }
  return {
    attrs: () => ({
      "data-chrome": ready.value ? platform : undefined,
      // GTK 开始移动窗口后会接管鼠标，等到指针确实移动再交给宿主，保留双击。
      onPointerdown(e: PointerEvent) {
        if (!e.isPrimary || !draggable(e)) return;
        press = e;
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
      },
      onPointermove(e: PointerEvent) {
        if (press?.pointerId !== e.pointerId || !(e.buttons & 1)) return;
        if (Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) < 3) return;
        press = undefined;
        (e.currentTarget as Element).releasePointerCapture(e.pointerId);
        void send("drag");
      },
      onLostpointercapture(e: PointerEvent) {
        if (press?.pointerId === e.pointerId) press = undefined;
      },
      onDblclick(e: MouseEvent) {
        if (draggable(e)) void send("toggle");
      },
    }),
    buttons() {
      if (!ready.value || platform !== "custom") return null;
      const prefix = language === "en" ? "Desktop: " : "桌面主窗口 · ";
      return h("div", { class: "obs-window-controls" }, [
        button("menu", "menu", language === "en" ? "Desktop menu" : "桌面菜单"),
        button("minimize", "minimize", prefix + t.minimize),
        button("toggle", maximized.value ? "restore" : "maximize", prefix + (maximized.value ? t.restore : t.maximize)),
        button("close", "close", prefix + t.closeWindow),
      ]);
    },
  };
}
