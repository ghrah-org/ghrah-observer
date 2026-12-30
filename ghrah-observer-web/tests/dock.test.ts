// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { effectScope, nextTick, ref } from "vue";
import { useDockVisibility } from "../src/desktop/dock-visibility.ts";

test("空桌面、启动器和显式唤出取消收起，卸载后计时失效", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  const active = ref(false), launcher = ref(false);
  const dock = scope.run(() => useDockVisibility(() => active.value, () => launcher.value))!;
  const tick = async (ms: number) => {
    await nextTick();
    context.mock.timers.tick(ms);
    await nextTick();
  };
  await tick(500);
  assert.equal(dock.visible.value, true);
  active.value = true;
  await tick(349);
  launcher.value = true;
  await tick(500);
  assert.equal(dock.visible.value, true);
  launcher.value = false;
  await tick(350);
  assert.equal(dock.visible.value, false);
  dock.toggle({ detail: 1 } as MouseEvent);
  await tick(500);
  assert.equal(dock.visible.value, true);
  dock.reset();
  await tick(200);
  active.value = false;
  await tick(500);
  assert.equal(dock.visible.value, true);
  active.value = true;
  await tick(200);
  scope.stop();
  await tick(500);
  assert.equal(dock.visible.value, true);
});
