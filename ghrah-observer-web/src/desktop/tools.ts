// SPDX-License-Identifier: Apache-2.0
import { defineComponent, h, onUnmounted, ref, watch, type PropType } from "vue";
import { language } from "./locale.ts";
import { useWidgetLayout } from "./widget-layout.ts";
import type { WidgetLayout, WidgetRect } from "./widget-geometry.ts";
import { focusDuration, minimum, noteLimit, readyTimer, timeLeft, toggleTimer, type Timer, type Tool } from "./widget-state.ts";

const en = language === "en";
export const toolNames = { focus: en ? "Focus" : "专注计时", note: en ? "Note" : "便签" };
const two = (n: number) => String(n).padStart(2, "0");

const FocusTimer = defineComponent({
  props: {
    timer: { type: Object as PropType<Timer>, required: true },
    update: { type: Function as PropType<(timer: Timer) => void>, required: true },
  },
  setup(props) {
    const remaining = ref(0);
    let tick: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(tick);
      remaining.value = timeLeft(props.timer, Date.now());
      if (props.timer.until && remaining.value) {
        tick = setTimeout(refresh, remaining.value % 1000 || 1000);
      }
    }
    watch(() => props.timer, refresh, { immediate: true });
    document.addEventListener("visibilitychange", refresh);
    onUnmounted(() => {
      clearTimeout(tick);
      document.removeEventListener("visibilitychange", refresh);
    });
    return () => {
      const left = Math.ceil(remaining.value / 1000);
      const running = !!props.timer.until && !!left;
      const action = running ? (en ? "Pause" : "暂停") : !left ? (en ? "Start again" : "再来一次")
        : remaining.value < focusDuration ? (en ? "Resume" : "继续") : (en ? "Start" : "开始");
      const reset = en ? "Reset timer" : "重置计时";
      return h("div", { class: "focus-body" }, [
        h("div", { class: "focus-controls" }, [
          h("time", { role: "timer" }, two(Math.floor(left / 60)) + ":" + two(left % 60)),
          h("button", { class: "focus-action", onClick: () => props.update(toggleTimer(props.timer, Date.now())) }, action),
          h("button", { class: "focus-reset", title: reset, "aria-label": reset,
            onClick: () => props.update(readyTimer) }, "↺"),
        ]),
        left ? h("progress", { max: focusDuration, value: focusDuration - remaining.value, "aria-label": toolNames.focus })
          : h("small", { role: "status" }, en ? "Focus complete" : "专注完成"),
      ]);
    };
  },
});

export const ToolWidget = defineComponent({
  props: {
    tool: { type: String as PropType<Tool>, required: true },
    area: { type: Object as PropType<WidgetRect>, required: true },
    layout: { type: Object as PropType<WidgetLayout>, required: true },
    change: { type: Function as PropType<(layout: WidgetLayout) => void>, required: true },
    timer: { type: Object as PropType<Timer>, required: true },
    update: { type: Function as PropType<(timer: Timer) => void>, required: true },
    text: { type: String, required: true },
    write: { type: Function as PropType<(text: string) => void>, required: true },
    warning: String,
  },
  setup(props) {
    const name = toolNames[props.tool];
    const { style, handle, dragging } = useWidgetLayout(props, minimum[props.tool]);
    const move = en ? "Move " + name : "移动" + name;
    return () => h("section", {
      class: ["obs-tool", "obs-" + props.tool, { dragging: dragging.value }],
      style: style.value, "aria-label": name,
    }, [
      h("header", { ...handle("move", move) }, [
        h("strong", name),
        props.warning && h("small", { role: "alert" }, props.warning),
      ]),
      props.tool === "focus" ? h(FocusTimer, { timer: props.timer, update: props.update })
        : h("textarea", {
          value: props.text, maxlength: noteLimit, "aria-label": name,
          placeholder: en ? "Write a note…" : "记点什么…",
          onInput: (e: Event) => props.write((e.target as HTMLTextAreaElement).value),
        }),
      ...(["sw", "se"] as const).map(edge => {
        const side = edge === "sw" ? (en ? "left" : "左") : (en ? "right" : "右");
        const label = en ? "Resize " + name + " from bottom " + side : "从" + side + "下角调整" + name + "大小";
        return h("div", { class: "cal-resize " + edge, ...handle(edge, label) });
      }),
    ]);
  },
});
