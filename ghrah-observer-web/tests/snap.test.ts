// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { hitZone, move, resize, tile } from "../src/desktop/snap.ts";

const area = { width: 1001, height: 701 };
const rect = { left: 100, top: 100, width: 400, height: 250 };

test("拖动中对齐邻窗的相接边，只吸附投影相交且距离不超过 8 像素的窗口", () => {
  const other = { ...rect, left: 508 };
  assert.equal(move(rect, area, [other]).left, 108);
  assert.equal(move(rect, area, [{ ...other, left: 509 }]).left, 100);
  assert.equal(move(rect, area, [{ ...other, top: 450 }]).left, 100);
  assert.equal(move(rect, area, [{ ...rect, top: 346 }]).top, 96);
  assert.equal(move(rect, area, [other, { ...other, left: 498 }]).left, 98);
});

test("四角贴靠无缝覆盖奇数尺寸，过矮时保持半屏", () => {
  const points = [[1, 1], [1000, 1], [1, 700], [1000, 700]] as const;
  assert.deepEqual(points.map(([x, y]) => hitZone(x, y, area)), ["nw", "ne", "sw", "se"]);
  assert.deepEqual(tile("se", area), { left: 500, top: 350, width: 501, height: 351 });
  assert.equal(hitZone(1, 1, { width: 800, height: 400 }), "w");
  assert.equal(hitZone(600, 700, area), undefined);
});

test("反向拉伸保留对边，最小尺寸和工作区边界同时生效", () => {
  assert.deepEqual(resize(rect, "nw", 800, 600, area), { left: 140, top: 130, width: 360, height: 220 });
  assert.deepEqual(resize(rect, "se", 900, 700, area), { ...rect, width: 901, height: 601 });
  assert.deepEqual(resize(rect, "nw", -700, -600, area), { left: 0, top: 0, width: 500, height: 350 });
});
