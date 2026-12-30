// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareExit } from "../src/desktop/exit.ts";
import { vote } from "../src/desktop/recovery.ts";

test("关窗依次检查命令回执、应用与设置草稿、旧版离页监听", () => {
  const page = new EventTarget();
  page.addEventListener("beforeunload", event => event.preventDefault(), { once: true });
  assert.equal(prepareExit(() => assert.fail("命令尚未确认"), page, true), "pending");
  assert.equal(prepareExit(() => vote([], "unsaved"), page, false), "unsaved");
  assert.equal(prepareExit(() => vote([{ requestLeave: () => "pending" }]), page, false), "pending");
  assert.equal(prepareExit(() => vote([]), page, false), "unsaved");
  assert.equal(prepareExit(() => vote([]), page, false), "ready");
});
