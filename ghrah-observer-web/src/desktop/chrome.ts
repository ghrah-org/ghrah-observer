// SPDX-License-Identifier: Apache-2.0
import { h, nextTick, onMounted, onUnmounted, ref } from "vue";
import { icon } from "./art.ts";
import { language } from "./locale.ts";

const edges = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
type Action = "attach" | "integrate" | "detach" | "drag" | "state" | "toggle" | "minimize"
  | "close" | "retry" | "browser" | `resize-${typeof edges[number]}`;
interface NativeWindow extends Window {
  __GHRAH_CHROME__?: number;
  __TAURI_INTERNALS__?: {
    invoke(command: string, args: { action: Action; token?: string }): Promise<{
      token: string; maximized: boolean; integrated: boolean;
    }>;
  };
}

const en = language === "en";
// 新旧桌面可能同一轮卸载和挂载，装饰切换必须保持先后顺序。
let transition = Promise.resolve();

export function useWindowChrome() {
  const host = window as NativeWindow;
  const bridge = host.__TAURI_INTERNALS__;
  // 旧宿主的 attach 会立即隐藏系统栏，不能用来探测新版命令。
  const supported = host.__GHRAH_CHROME__ === 2 && typeof bridge?.invoke === "function"
    && window.top === window && location.pathname === "/desktop";
  const ready = ref(false), maximized = ref(false), integrated = ref(false);
  let press: MouseEvent | undefined;
  let timer = 0, mounted = false, token: string | undefined;
  async function send(action: Action) {
    if (!supported || !bridge || (action === "attach" ? !mounted : !token)) return;
    const current = token;
    try {
      const state = await bridge.invoke("desktop_window", { action, token });
      if (!state || typeof state.token !== "string" || !state.token ||
          typeof state.maximized !== "boolean" || typeof state.integrated !== "boolean") {
        throw new Error("宿主返回了未知的窗口状态");
      }
      if (action === "attach") {
        token = state.token;
        ready.value = mounted;
      } else if (token !== current || state.token !== current || action === "detach") return;
      maximized.value = state.maximized;
      integrated.value = state.integrated;
      if (action === "attach") {
        await nextTick();
        if (mounted) await send("integrate");
      }
    } catch (error) {
      console.warn("桌面窗口操作失败", action, error);
    } finally {
      if (action === "detach") token = undefined;
    }
  }
  function refresh() {
    if (!ready.value) return;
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
    mounted = ready.value = integrated.value = false;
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

  function blank(e: MouseEvent) {
    return ready.value && e.target === e.currentTarget;
  }
  function commands(dismiss: () => void, more: boolean, expand: () => void) {
    if (!ready.value) return null;
    const button = (action: Action, label: string, glyph?: Parameters<typeof icon>[0]) =>
      h("button", { type: "button", onClick() { dismiss(); void send(action); } },
        [glyph && icon(glyph), label]);
    return h("footer", { class: "obs-system" }, [
      more && h("div", { class: "obs-more" }, [
        button("retry", en ? "Connect to local instance" : "连接本机实例"),
        button("browser", en ? "Open in browser" : "在浏览器打开"),
      ]),
      button("minimize", en ? "Minimize Jiuxia" : "最小化九夏", "minimize"),
      maximized.value
        ? button("toggle", en ? "Restore Jiuxia" : "还原九夏", "restore")
        : button("toggle", en ? "Maximize Jiuxia" : "最大化九夏", "maximize"),
      h("button", { type: "button", "aria-expanded": more, onClick: expand }, en ? "More" : "更多操作"),
      button("close", en ? "Exit desktop…" : "退出桌面…", "exit"),
    ]);
  }
  return {
    commands,
    borders: () => integrated.value && ready.value && !maximized.value && edges.map(edge =>
      h("div", { class: "obs-edge", "data-edge": edge, "aria-hidden": true,
        onPointerdown(e: PointerEvent) {
          if (!e.isPrimary || e.button !== 0) return;
          e.preventDefault();
          void send(`resize-${edge}`);
        },
      })),
    attrs: (context: (e: MouseEvent) => void) => ({
      "data-chrome": ready.value ? "desktop" : undefined,
      onContextmenu(e: MouseEvent) {
        if (blank(e)) { e.preventDefault(); context(e); }
      },
      onPointerdown(e: PointerEvent) {
        if (!e.isPrimary || !blank(e)) return;
        // 顶栏空白处不能获得焦点。保留原编辑位置，供菜单取消时恢复。
        if (e.button === 2) e.preventDefault();
        if (e.button !== 0) return;
        press = e;
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
      },
      // Wayland 在移动窗口时会接管松键。WebKitGTK 可能只向下一次按下发送
      // mousedown 和 pointermove，不能把悬停经过顶栏当成新的按下。
      onMousedown(e: MouseEvent) {
        if (!press && e.button === 0 && blank(e)) press = e;
      },
      onPointerleave() {
        if (!(press instanceof PointerEvent)) press = undefined;
      },
      onPointerup() { press = undefined; },
      onPointercancel() { press = undefined; },
      onPointermove(e: PointerEvent) {
        if (!press || !(e.buttons & 1)) return;
        if (press instanceof PointerEvent ? press.pointerId !== e.pointerId : e.pointerType !== "mouse") return;
        if (Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) < 3) return;
        press = undefined;
        const bar = e.currentTarget as Element;
        if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId);
        void send("drag");
      },
      onLostpointercapture(e: PointerEvent) {
        if (press instanceof PointerEvent && press.pointerId === e.pointerId) press = undefined;
      },
      onDblclick(e: MouseEvent) {
        if (e.button === 0 && blank(e)) void send("toggle");
      },
    }),
  };
}
