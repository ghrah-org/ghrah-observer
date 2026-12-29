// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildWidgetPositionsKey,
  buildWidgetSizesKey,
  getWidgetMinSize,
  loadWidgetPositions,
  loadWidgetSizes,
  pointFromRect,
  resizeAnchoredWidget,
  resizeFlowWidget,
  saveWidgetPositions,
  saveWidgetSizes,
  WIDGET_MIN_SIZES,
  type WidgetStorageReader,
  type WidgetStorageWriter,
} from "../src/desktop/widget-geometry.ts";

interface MemoryStorage extends WidgetStorageReader, WidgetStorageWriter {
  readonly data: Map<string, string>;
}

function createMemoryStorage(initial?: Record<string, string>): MemoryStorage {
  const data = new Map<string, string>(initial ? Object.entries(initial) : undefined);
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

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

  it("isolates saved sizes and positions by account without collisions", () => {
    const storage = createMemoryStorage();

    assert.equal(saveWidgetSizes(undefined, { 0: { width: 320, height: 290 } }, storage), true);
    assert.equal(saveWidgetSizes("anon", { 0: { width: 260, height: 250 } }, storage), true);
    assert.equal(saveWidgetSizes("alice", { 2: { width: 340, height: 220 } }, storage), true);
    assert.equal(saveWidgetSizes("bob", { 1: { width: 280, height: 160 } }, storage), true);

    assert.deepEqual(loadWidgetSizes(undefined, 3, storage), { 0: { width: 320, height: 290 } });
    assert.deepEqual(loadWidgetSizes("   ", 3, storage), { 0: { width: 320, height: 290 } });
    assert.deepEqual(loadWidgetSizes("anon", 3, storage), { 0: { width: 260, height: 250 } });
    assert.deepEqual(loadWidgetSizes("alice", 3, storage), { 2: { width: 340, height: 220 } });
    assert.deepEqual(loadWidgetSizes("bob", 3, storage), { 1: { width: 280, height: 160 } });
  });

  it("stays compatible with legacy position-only storage and filters malformed entries", () => {
    const posKey = buildWidgetPositionsKey("alice");
    const sizeKey = buildWidgetSizesKey("alice");
    const storage = createMemoryStorage({
      [posKey]: JSON.stringify({
        0: { x: 0.25, y: 0.5, extra: "legacy-ok" },
        1: { x: "bad", y: 0.2 },
        2: { x: 1.5, y: -0.2 },
      }),
    });

    assert.deepEqual(loadWidgetPositions("alice", 3, storage), {
      0: { x: 0.25, y: 0.5 },
      2: { x: 1, y: 0 },
    });
    assert.deepEqual(loadWidgetSizes("alice", 3, storage), {});

    storage.data.set(
      sizeKey,
      JSON.stringify({
        0: { width: 120.4, height: 150.2 },
        1: { width: -10, height: 140 },
        2: { width: 300.6, height: 199.4 },
      }),
    );
    assert.deepEqual(loadWidgetSizes("alice", 3, storage), {
      0: getWidgetMinSize(0),
      2: { width: 301, height: 199 },
    });

    storage.data.set(sizeKey, "{broken-json");
    assert.deepEqual(loadWidgetSizes("alice", 3, storage), {});
  });

  it("handles storage read/write exceptions gracefully", () => {
    const throwingReader: WidgetStorageReader = {
      getItem(): string | null {
        throw new Error("storage disabled");
      },
    };
    const throwingWriter: WidgetStorageWriter = {
      setItem(): void {
        throw new Error("quota exceeded");
      },
    };

    assert.deepEqual(loadWidgetPositions("u1", 3, throwingReader), {});
    assert.deepEqual(loadWidgetSizes("u1", 3, throwingReader), {});
    assert.equal(saveWidgetPositions("u1", { 0: { x: 0.1, y: 0.2 } }, throwingWriter), false);
    assert.equal(saveWidgetSizes("u1", { 0: { width: 260, height: 250 } }, throwingWriter), false);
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
