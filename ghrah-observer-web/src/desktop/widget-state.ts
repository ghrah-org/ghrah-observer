// SPDX-License-Identifier: Apache-2.0
import { getWidgetMinSize, pointFromRect, readLayout, widgetRect,
  type WidgetArea, type WidgetLayout, type WidgetRect } from "./widget-geometry.ts";

export const focusDuration = 25 * 60 * 1000;
export const noteLimit = 4000;
export interface Timer { until: number; remaining: number }
export const readyTimer: Timer = { until: 0, remaining: focusDuration };

// 运行时只保存结束时间。暂停时保存精确余量，避免反复暂停多出整秒。
export function timeLeft(timer: Timer, now: number): number {
  return timer.until ? Math.max(0, Math.min(focusDuration, timer.until - now)) : timer.remaining;
}

export function toggleTimer(timer: Timer, now: number): Timer {
  const left = timeLeft(timer, now);
  return timer.until && left ? { until: 0, remaining: left }
    : { until: now + (left || focusDuration), remaining: 0 };
}

function readTimer(raw: unknown): Timer {
  if (!raw || typeof raw !== "object") return readyTimer;
  const { until, remaining } = raw as Timer;
  if (!Number.isSafeInteger(until) || !Number.isSafeInteger(remaining)) return readyTimer;
  if (until > 0 && until <= 8.64e15 && remaining === 0) return { until, remaining };
  if (until === 0 && remaining >= 0 && remaining <= focusDuration) return { until, remaining };
  return readyTimer;
}

export type Tool = "focus" | "note";
export interface Placement extends WidgetLayout { auto: boolean }
export const defaults = {
  focus: { width: 264, height: 124, x: 1, y: 0, auto: true },
  note: { width: 264, height: 176, x: 1, y: 0, auto: true },
};
export const minimum = { focus: getWidgetMinSize(1), note: getWidgetMinSize(2) };

export function readTools(raw: Record<string, unknown>) {
  function placement(tool: Tool): Placement {
    const value = raw[tool + "Layout"];
    const auto = !value || typeof value !== "object" || (value as Placement).auto !== false;
    return { ...readLayout(value, defaults[tool], minimum[tool]), auto };
  }
  return {
    focusVisible: raw.focusVisible === true, noteVisible: raw.noteVisible === true,
    focusLayout: placement("focus"), noteLayout: placement("note"),
    noteText: typeof raw.noteText === "string" && raw.noteText.length <= noteLimit ? raw.noteText : "",
    focusTimer: readTimer(raw.focusTimer),
  };
}
export type ToolState = ReturnType<typeof readTools>;

// 自动排列优先沿右侧向下放置，避开已手动定位的卡片，再向左换列。
export function arrangeTools(state: ToolState, area: WidgetArea, calendar?: WidgetLayout) {
  const used: WidgetRect[] = calendar ? [widgetRect(calendar, area)] : [];
  const tools = ["focus", "note"] as const;
  const result: Record<Tool, WidgetLayout> = { focus: state.focusLayout, note: state.noteLayout };
  for (const key of tools) {
    if (state[`${key}Visible`] && !state[`${key}Layout`].auto) used.push(widgetRect(result[key], area));
  }
  const gap = 12;
  for (const key of tools) {
    const layout = state[`${key}Layout`];
    if (!state[`${key}Visible`] || !layout.auto) continue;
    const width = Math.min(layout.width, area.width);
    const height = Math.min(layout.height, area.height);
    const columns = [area.width - width, ...used.map(r => r.left - width - gap)].sort((a, b) => b - a);
    const rows = [0, ...used.map(r => r.top + r.height + gap)].sort((a, b) => a - b);
    let best: WidgetRect | undefined;
    for (const left of columns) {
      if (left < 0) continue;
      for (const top of rows) {
        let bottom = area.height;
        for (const r of used) {
          if (left >= r.left + r.width + gap || left + width + gap <= r.left || top >= r.top + r.height + gap) continue;
          bottom = Math.min(bottom, r.top - gap);
        }
        const available = Math.min(height, bottom - top);
        if (available > (best?.height ?? 0)) best = { left, top, width, height: available };
      }
    }
    const rect = best && best.height >= Math.min(minimum[key].height, area.height)
      ? best : { left: 0, top: area.height - height, width, height };
    result[key] = { width: layout.width, height: rect.height,
      ...pointFromRect(rect.left, rect.top, rect.width, rect.height, area) };
    used.push(rect);
  }
  return result;
}
