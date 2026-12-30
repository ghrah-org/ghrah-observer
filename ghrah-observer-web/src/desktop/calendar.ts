// SPDX-License-Identifier: Apache-2.0
import { defineComponent, h, onUnmounted, ref, type PropType } from "vue";
import { language } from "./locale.ts";
import { calendarMin, type WidgetLayout, type WidgetRect } from "./widget-geometry.ts";
import { useWidgetLayout } from "./widget-layout.ts";

const en = language === "en";
export const calendarName = en ? "Calendar" : "月历";
const todayLabel = en ? "Today" : "今天";
const week = en ? ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] : Array.from("一二三四五六日");
const monthFormat = new Intl.DateTimeFormat(en ? "en-US" : "zh-CN", { month: "long", year: "numeric" });

export const Calendar = defineComponent({
  props: {
    area: { type: Object as PropType<WidgetRect>, required: true },
    layout: { type: Object as PropType<WidgetLayout>, required: true },
    change: { type: Function as PropType<(layout: WidgetLayout) => void>, required: true },
  },
  setup(props) {
    const { style, handle, dragging } = useWidgetLayout(props, calendarMin);
    const today = ref(new Date());
    const selected = ref<Date>();
    function refresh() {
      const now = new Date();
      if (today.value.toDateString() !== now.toDateString()) today.value = now;
    }
    const timer = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    onUnmounted(() => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    });

    function turn(delta: number) {
      const base = selected.value ?? today.value;
      selected.value = new Date(base.getFullYear(), base.getMonth() + delta, 1);
    }
    function button(label: string, text: string, onClick: () => void) {
      return h("button", { type: "button", "aria-label": label, title: label, onClick }, text);
    }
    return () => {
      const now = today.value;
      const base = selected.value ?? now;
      const year = base.getFullYear(), month = base.getMonth();
      const start = (new Date(year, month, 1).getDay() + 6) % 7;
      const count = new Date(year, month + 1, 0).getDate();
      const current = year === now.getFullYear() && month === now.getMonth();
      const heading = monthFormat.format(base);
      return h("section", { class: ["obs-calendar", { dragging: dragging.value }],
        style: style.value, "aria-label": calendarName }, [
        h("header", [
          h("div", { class: "cal-move", ...handle("move", en ? "Move calendar" : "移动月历") }, [
            h("strong", { "aria-live": "polite", title: heading }, heading),
          ]),
          button(en ? "Previous month" : "上个月", "‹", () => turn(-1)),
          button(todayLabel, todayLabel, () => { refresh(); selected.value = undefined; }),
          button(en ? "Next month" : "下个月", "›", () => turn(1)),
        ]),
        h("div", { class: "cal-month", style: { gridTemplateRows: "repeat(" + (1 + Math.ceil((start + count) / 7)) + ", 1fr)" } }, [
          ...week.map((name, i) => h("small", { class: { weekend: i > 4 } }, name)),
          ...Array.from({ length: count }, (_, i) => h("span", {
            class: { weekend: (start + i) % 7 > 4 },
            style: i === 0 ? { gridColumnStart: start + 1 } : undefined,
            "aria-current": current && now.getDate() === i + 1 ? "date" : undefined,
          }, String(i + 1))),
        ]),
        h("div", { class: "cal-resize sw", ...handle("sw", en ? "Resize calendar from bottom left" : "从左下角调整月历大小") }),
        h("div", { class: "cal-resize se", ...handle("se", en ? "Resize calendar from bottom right" : "从右下角调整月历大小") }),
      ]);
    };
  },
});
