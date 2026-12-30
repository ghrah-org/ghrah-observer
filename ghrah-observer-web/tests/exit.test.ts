// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { vote } from "../src/desktop/exit.ts";

test("关窗检查覆盖隐藏应用、写入、异常与旧版 beforeunload", () => {
  const page = new EventTarget();
  const dirty = { requestLeave: () => "unsaved" as const };
  assert.equal(vote([{}, { requestLeave: () => "ready" }], page), "ready");
  assert.equal(vote([dirty, {}], page), "unsaved");
  assert.equal(vote([dirty, { requestLeave: () => "pending" }], page), "pending");
  assert.equal(vote([{ requestLeave() { throw Error(); } }], page), "pending");
  page.addEventListener("beforeunload", event => event.preventDefault(), { once: true });
  assert.equal(vote([], page), "unsaved");
  assert.equal(vote([], page), "ready");
});
