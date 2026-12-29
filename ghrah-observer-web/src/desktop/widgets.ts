// SPDX-License-Identifier: Apache-2.0
import { h, ref, onUnmounted, type Ref } from "vue";
import { useWidgetLayout } from "./widget-layout.ts";
import { language, t } from "./locale.ts";
import { buildStorageKey } from "./desktop-prefs.ts";

const en = language === "en";
export const labels = en ? {
  scenes: ["Aurora", "Dunes", "Tide"], widgets: "Widgets", names: ["Calendar", "Focus", "Note"],
} : {
  scenes: ["极光", "沙丘", "潮汐"], widgets: "桌面小组件", names: ["月历", "专注", "便签"],
};

export function useWidgets(userId: string | undefined, mask: Ref<number>) {
  const { card, reset, resetSizes, failed } = useWidgetLayout(userId, mask, labels.names);
  const today = ref(new Date());
  const offset = ref(0);
  const dayTimer = setInterval(() => {
    const now = new Date();
    if (now.toDateString() !== today.value.toDateString()) today.value = now;
  }, 30000);
  function button(label: string, text: string, act: () => void) {
    return h("button", { title: label, "aria-label": label, onClick: act }, text);
  }
  function calendar() {
    const now = today.value;
    const start = new Date(now.getFullYear(), now.getMonth() + offset.value, 1);
    const count = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
    const month = start.toLocaleDateString(en ? "en-US" : "zh-CN", { month: "long", year: "numeric" });
    return card(0, [
      h("header", [
        button(en ? "Today" : "回到今天", month, () => { offset.value = 0; }),
        button(en ? "Previous month" : "上个月", "‹", () => offset.value--),
        button(en ? "Next month" : "下个月", "›", () => offset.value++),
      ]),
      h("div", { class: "obs-month" }, [
        ...Array.from(en ? "MTWTFSS" : "一二三四五六日", x => h("small", x)),
        ...Array.from({ length: count }, (_, i) => h("span", {
          style: i ? undefined : { gridColumnStart: (start.getDay() + 6) % 7 + 1 },
          "aria-current": !offset.value && now.getDate() === i + 1 ? "date" : undefined,
        }, String(i + 1))),
      ]),
    ]);
  }

  const note = ref("");
  const error = ref(false);
  const key = buildStorageKey(userId) + ":note";
  try { note.value = localStorage.getItem(key) ?? ""; } catch { error.value = true; }
  function write(event: Event) {
    note.value = (event.target as HTMLTextAreaElement).value;
    try {
      if (note.value) localStorage.setItem(key, note.value);
      else localStorage.removeItem(key);
      error.value = false;
    } catch { error.value = true; }
  }

  const left = ref(1500);
  const running = ref(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  function pause() {
    clearInterval(timer);
    running.value = false;
  }
  function toggle() {
    if (running.value) return pause();
    if (!left.value) left.value = 1500;
    running.value = true;
    const end = Date.now() + left.value * 1000;
    timer = setInterval(() => {
      left.value = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      if (!left.value) pause();
    }, 250);
  }
  onUnmounted(() => { clearInterval(dayTimer); pause(); });
  const two = (n: number) => String(n).padStart(2, "0");
  const render = () => mask.value ? h("aside", { class: "obs-widgets", "aria-label": labels.widgets }, [
    mask.value & 1 ? calendar() : null,
    mask.value & 2 ? card(1, [
      h("header", [
        h("time", two(Math.floor(left.value / 60)) + ":" + two(left.value % 60)),
        button(running.value ? (en ? "Pause" : "暂停") : (en ? "Start" : "开始"), running.value ? "Ⅱ" : "▶", toggle),
        button(en ? "Reset" : "重置", "↺", () => { pause(); left.value = 1500; }),
      ]),
      h("progress", { max: 1500, value: 1500 - left.value, "aria-label": labels.names[1] }),
    ], left.value ? labels.names[1] : (en ? "Complete" : "专注完成")) : null,
    mask.value & 4 ? card(2, [
      h("textarea", { value: note.value, onInput: write, maxlength: 4000, "aria-label": labels.names[2],
        placeholder: en ? "Write a note…" : "记点什么…" }),
      error.value && h("small", { role: "alert" }, en ? "Not saved" : "便签未保存"),
    ]) : null,
    failed.value ? h("small", { class: "obs-widgets-notice", role: "status" }, t.localFailed) : null,
  ]) : null;
  return { render, reset, resetSizes, failed };
}
