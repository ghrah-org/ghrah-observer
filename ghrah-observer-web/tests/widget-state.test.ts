// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { openPreferences, buildStorageKey } from "../src/desktop/desktop-prefs.ts";
import { calendarDefault, widgetRect } from "../src/desktop/widget-geometry.ts";
import { arrangeTools, focusDuration, readTools, readyTimer, timeLeft, toggleTimer } from "../src/desktop/widget-state.ts";

test("只记截止时间或暂停余量，反复暂停不补秒，过期状态可重新开始", () => {
  let now = 1_800_000_000_000;
  let timer = readyTimer;
  for (let i = 0; i < 10; i++) {
    timer = toggleTimer(timer, now);
    now += 140;
    timer = toggleTimer(timer, now);
    now += 100000;
  }
  assert.deepEqual(timer, { remaining: focusDuration - 1400, until: 0 });
  const running = toggleTimer(timer, now);
  assert.equal(timeLeft(running, now - 3600000), focusDuration);
  assert.equal(timeLeft(running, now + focusDuration), 0);
  assert.equal(timeLeft(toggleTimer(running, now + focusDuration), now + focusDuration), focusDuration);
});

test("字段独立校验，过长便签与异常计时不影响其他组件", () => {
  const tools = readTools({ focusVisible: true, noteVisible: 1, noteText: "🌻".repeat(2001),
    noteLayout: { width: 10, height: 10, auto: false, x: -1, y: 8 }, focusTimer: { until: 123, remaining: 555 } });
  assert.equal(tools.focusVisible, true);
  assert.equal(tools.noteVisible, false);
  assert.equal(tools.noteText, "");
  assert.deepEqual(tools.noteLayout, { x: 0, y: 1, width: 192, height: 120, auto: false });
  assert.deepEqual(tools.focusTimer, readyTimer);
  assert.equal(readTools({ noteText: "a".repeat(4000) }).noteText.length, 4000);
});

test("默认排布向左换列，手动摆放的组件优先，临时适配不改变保存尺寸", () => {
  const state = readTools({ focusVisible: true, noteVisible: true });
  const area = { width: 900, height: 450 };
  const placements = arrangeTools(state, area, calendarDefault);
  assert.deepEqual(widgetRect(placements.focus, area), { left: 636, top: 276, width: 264, height: 124 });
  assert.equal(widgetRect(placements.note, area).left, 360);
  state.noteLayout = { ...state.noteLayout, auto: false, x: 1, y: 0 };
  const next = arrangeTools(state, area);
  assert.equal(widgetRect(next.focus, area).top, 188);
  assert.deepEqual(next.note, state.noteLayout);
  assert.equal(state.noteLayout.height, 176);
});

function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
}

test("浏览器同源多窗口修改不同字段不会覆盖便签，嵌入桌面不自动显示或写回", async () => {
  const env = { localStorage: memory(), sessionStorage: memory() };
  const first = await openPreferences(env), second = await openPreferences(env);
  await first.tools.save({ noteText: "先写下这句话", noteVisible: true });
  await second.tools.save({ focusTimer: { until: 0, remaining: 150 } });
  const embedded = await openPreferences({ ...env, top: {} });
  assert.equal(embedded.tools.initial.noteText, "");
  assert.equal(await embedded.tools.save({ noteText: "无权覆盖" }), false);
  const restored = await openPreferences(env);
  assert.equal(restored.tools.initial.noteText, "先写下这句话");
  assert.equal(restored.tools.initial.focusTimer.remaining, 150);
});

test("旧宿主不读端口存储。新宿主合并连打输入，慢写和重试保留最后的正文", async () => {
  const calls: unknown[] = [];
  let release!: () => void;
  const env = {
    localStorage: memory(), sessionStorage: memory(), __GHRAH_DESKTOP_PREFS__: 1, __GHRAH_WIDGETS__: 1,
    __TAURI_INTERNALS__: { async invoke(command: string, args: { patch: unknown }) {
      if (command !== "desktop_widgets") return {};
      calls.push(args.patch);
      if (calls.length === 2) {
        await new Promise<void>(done => { release = done; });
        throw Error("busy");
      }
      return {};
    } },
  };
  env.localStorage.setItem(buildStorageKey() + ":widgets", JSON.stringify({ noteText: "非本实例" }));
  const old = await openPreferences(env);
  assert.equal(old.tools.initial.noteText, "");
  assert.equal(await old.tools.save({ noteVisible: true }), false);
  assert.deepEqual(calls, []);
  const { tools } = await openPreferences({ ...env, __GHRAH_FOCUS_NOTE__: 1 });
  const one = tools.save({ noteText: "一" });
  await Promise.resolve();
  const two = tools.save({ noteText: "一二" });
  const three = tools.save({ noteText: "一二三" });
  release();
  assert.deepEqual(await Promise.all([one, two, three]), [true, true, true]);
  assert.deepEqual(calls, [null, { noteText: "一" }, { noteText: "一二三" }]);
});
