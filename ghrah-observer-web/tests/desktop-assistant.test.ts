import assert from "node:assert/strict";
import test from "node:test";
import { shallowRef } from "vue";
import { useDesktopTakeover } from "../src/desktop/takeover.ts";
import { humanizeStep } from "../src/desktop/takeover-protocol.ts";

function desktop() {
  const front = shallowRef("a");
  const selected = new Map([["a", "one"], ["b", "two"]]);
  const windows = [...selected.keys()].map(id => ({ id, entry: "notes", tabs: [{ id: selected.get(id) }] }));
  const desk = useDesktopTakeover({
    entries: shallowRef([]), selected, wm: { front, lookup: () => null, raise() {} },
    session: { snapshot: shallowRef({ windows }) }, openAssistant() {},
  } as unknown as Parameters<typeof useDesktopTakeover>[0]);
  return { desk, front, selected };
}
const step = { target: "notes", action: "save", args: {}, reason: "" };
const notes = {
  appId: "notes", title: "便笺", getState() { throw Error("查询能力不应读取正文"); },
  actions: [{ name: "save", title: "保存便笺", description: "保存", risk: "write" as const }],
  invoke: () => ({ ok: true, summary: "已保存" }),
};

test("挂载、切换同类窗口、注销及重新注册后不复用旧目标", () => {
  const { desk, front } = desktop();
  const bridge = desk.createBridge("notes", "one");
  const remove = bridge.registerApp(notes);
  const removeOther = desk.createBridge("notes", "two").registerApp(notes);
  assert.equal(humanizeStep(step, desk.inspectDesktop().capabilities).actionLabel, "保存便笺");
  const validate = desk.captureTargets();
  validate(step);
  front.value = "b";
  assert.throws(() => validate(step), /已改变/);
  front.value = "a";
  remove();
  removeOther();
  assert.equal(desk.inspectDesktop().capabilities.notes, undefined);
  bridge.registerApp(notes);
  assert.throws(() => validate(step), /已改变/);
});

test("停止执行后不再派发后续动作", async t => {
  const { desk } = desktop();
  let count = 0;
  desk.createBridge("notes", "one").registerApp({ ...notes, invoke() {
    count++;
    desk.stopTakeover();
    return { ok: true, summary: "已写入第一步" };
  } });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: { setTimeout }, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const state = await desk.runPlan({ id: "cancel", steps: [step, step], summary: "保存", continueAfter: false }, "turn");
  assert.equal(count, 1);
  assert.deepEqual(state.steps.map(s => s.status), ["done", "skipped"]);
  assert.equal(desk.isRunning.value, false);
});
