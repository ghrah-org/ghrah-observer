// SPDX-License-Identifier: Apache-2.0
import { h, onMounted, onUnmounted, ref } from "vue";
import { icon } from "./art.ts";
import { language, t } from "./locale.ts";

type Action = "attach" | "detach" | "drag" | "menu" | "state" | "toggle" | "minimize" | "close";
interface NativeWindow extends Window {
  __GHRAH_CHROME__?: "mac" | "custom";
  __TAURI_INTERNALS__?: { invoke(command: string, args: { action: Action }): Promise<boolean> };
}

// 锁屏和切换用户时旧壳卸载与新壳挂载可能在同一轮更新，必须按顺序切换装饰。
let transition = Promise.resolve();

export function useWindowChrome() {
  const host = window as NativeWindow;
  const platform = host.__GHRAH_CHROME__, bridge = host.__TAURI_INTERNALS__;
  const ready = ref(false), maximized = ref(false);
  let timer = 0, mounted = false;
  async function send(action: Action) {
    if (!platform || !bridge || window.top !== window) return;
    try {
      const state = await bridge.invoke("desktop_window", { action });
      if (action === "attach") ready.value = mounted;
      if (["state", "toggle", "attach"].includes(action)) maximized.value = state;
    } catch (error) {
      console.warn("桌面窗口操作失败", action, error);
    }
  }
  function refresh() {
    if (!ready.value || platform !== "custom") return;
    clearTimeout(timer);
    timer = window.setTimeout(() => void send("state"), 100);
  }
  onMounted(() => {
    mounted = true;
    transition = transition.then(() => send("attach"));
    window.addEventListener("resize", refresh);
  });
  onUnmounted(() => {
    mounted = false;
    clearTimeout(timer);
    window.removeEventListener("resize", refresh);
    transition = transition.then(() => send("detach"));
  });

  function draggable(e: MouseEvent) {
    return ready.value && e.button === 0 &&
      !(e.target as Element).closest("button, input, select, a, .obs-popup, .obs-os-user-menu-root");
  }
  function button(action: Action, name: Parameters<typeof icon>[0], label: string) {
    return h("button", {
      type: "button", "aria-label": label, title: label, onClick: () => void send(action),
    }, [icon(name)]);
  }
  return {
    attrs: () => ({
      "data-chrome": ready.value ? platform : undefined,
      onMousedown(e: MouseEvent) {
        if (!draggable(e)) return;
        e.preventDefault();
        if (e.detail === 2) void send("toggle");
        else void send("drag");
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
