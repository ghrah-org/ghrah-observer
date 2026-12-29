import { nextTick, onUnmounted, ref, type Ref } from "vue";

type Menu = "approval" | "model" | "voice" | "location" | "project";

/** 用浏览器顶层展示菜单，避免浮层、滚动容器或侧栏裁切。 */
export function useComposerMenu() {
  const menu = ref<Menu>();
  const popup = ref<HTMLElement>();
  let trigger: HTMLElement | undefined;

  function place() {
    const box = popup.value;
    if (!box || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    const above = rect.top - 16;
    const below = innerHeight - rect.bottom - 16;
    const up = above >= Math.min(330, box.scrollHeight) || above >= below;
    box.style.maxHeight = Math.max(84, up ? above : below) + "px";
    box.style.top = up ? "auto" : rect.bottom + 6 + "px";
    box.style.bottom = up ? innerHeight - rect.top + 6 + "px" : "auto";
    const left = menu.value === "approval" || menu.value === "location" || menu.value === "project"
      ? rect.left : rect.right - box.offsetWidth;
    box.style.left = Math.max(8, Math.min(left, innerWidth - box.offsetWidth - 8)) + "px";
  }

  function dismiss(restore = false) {
    if (!menu.value) return;
    menu.value = undefined;
    popup.value?.hidePopover();
    window.removeEventListener("resize", place);
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
    document.removeEventListener("keydown", onEscape, true);
    if (restore) trigger?.focus({ preventScroll: true });
    trigger = undefined;
  }
  function onEscape(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.isComposing || !menu.value) return;
    e.preventDefault();
    e.stopPropagation();
    dismiss(true);
  }
  function outside(e: Event) {
    if (e.target instanceof Node && !popup.value?.contains(e.target) && !trigger?.contains(e.target)) dismiss();
  }
  async function show(id: Menu, el: HTMLElement) {
    if (menu.value === id) { dismiss(true); return; }
    dismiss();
    trigger = el;
    menu.value = id;
    await nextTick();
    const box = popup.value;
    if (!box || menu.value !== id) return;
    box.showPopover();
    place();
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", onEscape, true);
    (box.querySelector<HTMLElement>("input:checked, [aria-checked=true], input[type=text]:not(:disabled)") ??
      box.querySelector<HTMLElement>("button:not(:disabled), summary") ?? box).focus({ preventScroll: true });
  }
  onUnmounted(() => dismiss());
  return { menu, popup, show, dismiss };
}

interface Recognition {
  lang: string;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: (e: { error: string }) => void;
  onend: () => void;
  abort(): void;
  start(): void;
  stop(): void;
}
type RecognitionClass = new () => Recognition;

/** 用户主动开始听写，只写入草稿。 */
export function useDictation(draft: Ref<string>, error: Ref<string>, focus: () => void) {
  const browser = window as Window & { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const listening = ref(false);
  let speech: Recognition | undefined;
  function cancel() {
    const session = speech;
    speech = undefined;
    listening.value = false;
    session?.abort();
  }
  function start() {
    if (!Speech || speech) return;
    const session = new Speech();
    speech = session;
    error.value = "";
    session.lang = "zh-CN";
    session.onresult = e => {
      if (speech === session) draft.value += e.results[0]?.[0]?.transcript ?? "";
    };
    session.onerror = e => {
      if (speech === session) error.value = e.error === "not-allowed"
        ? "未获麦克风权限，请检查浏览器设置。" : "听写未成功，请重试或使用系统听写。";
    };
    session.onend = () => {
      if (speech !== session) return;
      speech = undefined;
      listening.value = false;
      focus();
    };
    try { session.start(); listening.value = true; }
    catch { cancel(); error.value = "浏览器未能启动听写。"; }
  }
  onUnmounted(cancel);
  return { supported: !!Speech, listening, start, cancel, finish: () => speech?.stop() };
}
