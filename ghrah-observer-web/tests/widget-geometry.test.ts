// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getWidgetMinSize,
  pointFromRect,
  resizeAnchoredWidget,
  resizeFlowWidget,
  WIDGET_MIN_SIZES,
} from "../src/desktop/widget-geometry.ts";

describe("widget-geometry", () => {
  it("provides content-based minimum sizes for all three widgets with fallback", () => {
    assert.deepEqual(getWidgetMinSize(0), WIDGET_MIN_SIZES[0]);
    assert.deepEqual(getWidgetMinSize(1), WIDGET_MIN_SIZES[1]);
    assert.deepEqual(getWidgetMinSize(2), WIDGET_MIN_SIZES[2]);
    assert.ok(getWidgetMinSize(0).height > getWidgetMinSize(1).height);
    assert.ok(getWidgetMinSize(2).height > getWidgetMinSize(1).height);
    assert.ok(getWidgetMinSize(99).width > 0);
    assert.ok(getWidgetMinSize(99).height > 0);
  });

  it("keeps top-left anchor stable and respects min/max bounds for anchored widgets", () => {
    const area = { width: 1000, height: 600 };
    const rect = { left: 160, top: 90, width: 228, height: 140 };
    const minSize = getWidgetMinSize(2);

    const grown = resizeAnchoredWidget(rect, 92, 80, minSize, area);
    assert.deepEqual(grown.size, { width: 320, height: 220 });
    assert.ok(Math.abs(grown.point.x * (area.width - grown.size.width) - rect.left) < 1e-6);
    assert.ok(Math.abs(grown.point.y * (area.height - grown.size.height) - rect.top) < 1e-6);

    const shrunk = resizeAnchoredWidget(rect, -200, -200, minSize, area);
    assert.deepEqual(shrunk.size, minSize);
    assert.ok(Math.abs(shrunk.point.x * (area.width - shrunk.size.width) - rect.left) < 1e-6);
    assert.ok(Math.abs(shrunk.point.y * (area.height - shrunk.size.height) - rect.top) < 1e-6);

    const clamped = resizeAnchoredWidget(rect, 1500, 1500, minSize, area);
    assert.deepEqual(clamped.size, { width: area.width - rect.left, height: area.height - rect.top });
    assert.equal(clamped.point.x, 1);
    assert.equal(clamped.point.y, 1);
    assert.ok(Math.abs(clamped.point.x * (area.width - clamped.size.width) - rect.left) < 1e-6);
    assert.ok(Math.abs(clamped.point.y * (area.height - clamped.size.height) - rect.top) < 1e-6);
  });

  it("clamps flow and narrow-viewport resizes within available workspace area", () => {
    const minCalendar = getWidgetMinSize(0);
    assert.deepEqual(
      resizeFlowWidget({ width: 228, height: 240 }, 72, 60, minCalendar, { width: 900, height: 600 }),
      { width: 300, height: 300 },
    );
    assert.deepEqual(
      resizeFlowWidget({ width: 228, height: 140, top: 360 }, 40, 400, getWidgetMinSize(2), { width: 900, height: 600 }),
      { width: 268, height: 240 },
    );
    assert.deepEqual(
      resizeFlowWidget({ width: 228, height: 240 }, -150, -150, minCalendar, { width: 900, height: 600 }),
      minCalendar,
    );
    assert.deepEqual(
      resizeFlowWidget({ width: 180, height: 180 }, 100, 100, minCalendar, { width: 190, height: 200 }),
      { width: 190, height: 200 },
    );
    const narrowAnchored = resizeAnchoredWidget(
      { left: 50, top: 40, width: 180, height: 180 },
      100,
      100,
      minCalendar,
      { width: 190, height: 200 },
    );
    assert.deepEqual(narrowAnchored.size, { width: 190, height: 200 });
    assert.deepEqual(narrowAnchored.point, { x: 0, y: 0 });
    assert.deepEqual(pointFromRect(0, 0, 200, 200, { width: 200, height: 200 }), { x: 0, y: 0 });
  });
});
