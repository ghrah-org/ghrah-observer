// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

import { buildStorageKey } from "./desktop-prefs.ts";

export interface WidgetPoint {
  readonly x: number;
  readonly y: number;
}

export interface WidgetSize {
  readonly width: number;
  readonly height: number;
}

export interface WidgetArea {
  readonly width: number;
  readonly height: number;
}

export interface WidgetRect extends WidgetSize {
  readonly left: number;
  readonly top: number;
}

export type WidgetStorageReader = Pick<Storage, "getItem">;
export type WidgetStorageWriter = Pick<Storage, "setItem">;

/** 各小组件按内容确定的最小尺寸（0: 月历，1: 专注，2: 便签）。 */
export const WIDGET_MIN_SIZES: readonly WidgetSize[] = [
  { width: 204, height: 220 },
  { width: 192, height: 104 },
  { width: 192, height: 120 },
];

const FALLBACK_MIN_SIZE: WidgetSize = { width: 192, height: 104 };

/** 键盘调整小组件尺寸的常规与大步进（CSS 像素）。 */
export const WIDGET_RESIZE_STEP = 16;
export const WIDGET_RESIZE_LARGE_STEP = 32;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const clampUnit = (value: number) => clamp(value, 0, 1);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 返回指定索引小组件的最小尺寸。 */
export function getWidgetMinSize(index: number): WidgetSize {
  return WIDGET_MIN_SIZES[index] ?? FALLBACK_MIN_SIZE;
}

/** 构建按账号隔离的小组件位置存储键，保持与既有键名完全一致。 */
export function buildWidgetPositionsKey(userId: string | undefined): string {
  return `${buildStorageKey(userId)}:positions`;
}

/** 构建按账号隔离的小组件尺寸存储键。 */
export function buildWidgetSizesKey(userId: string | undefined): string {
  return `${buildStorageKey(userId)}:sizes`;
}

/** 读取已保存的小组件位置记录，忽略非法条目并兼容历史数据。 */
export function loadWidgetPositions(
  userId: string | undefined,
  count: number,
  storage: WidgetStorageReader,
): Record<number, WidgetPoint> {
  const result: Record<number, WidgetPoint> = {};
  try {
    const raw = storage.getItem(buildWidgetPositionsKey(userId));
    if (typeof raw !== "string") return result;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return result;
    for (let i = 0; i < count; i += 1) {
      const entry = parsed[String(i)];
      if (!isRecord(entry)) continue;
      const x = entry["x"];
      const y = entry["y"];
      if (typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)) {
        result[i] = { x: clampUnit(x), y: clampUnit(y) };
      }
    }
  } catch {
    return {};
  }
  return result;
}

/** 保存小组件位置记录；存储不可用时返回 false。 */
export function saveWidgetPositions(
  userId: string | undefined,
  positions: Readonly<Record<number, WidgetPoint>>,
  storage: WidgetStorageWriter,
): boolean {
  try {
    const normalized: Record<string, WidgetPoint> = {};
    for (const [key, point] of Object.entries(positions)) {
      if (!point) continue;
      if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
        normalized[key] = { x: clampUnit(point.x), y: clampUnit(point.y) };
      }
    }
    storage.setItem(buildWidgetPositionsKey(userId), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

/** 读取已保存的小组件尺寸记录，按组件最小尺寸校正下限并忽略非法条目。 */
export function loadWidgetSizes(
  userId: string | undefined,
  count: number,
  storage: WidgetStorageReader,
): Record<number, WidgetSize> {
  const result: Record<number, WidgetSize> = {};
  try {
    const raw = storage.getItem(buildWidgetSizesKey(userId));
    if (typeof raw !== "string") return result;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return result;
    for (let i = 0; i < count; i += 1) {
      const entry = parsed[String(i)];
      if (!isRecord(entry)) continue;
      const width = entry["width"];
      const height = entry["height"];
      if (
        typeof width === "number" && Number.isFinite(width) && width > 0
        && typeof height === "number" && Number.isFinite(height) && height > 0
      ) {
        const minSize = getWidgetMinSize(i);
        result[i] = {
          width: Math.max(minSize.width, Math.round(width)),
          height: Math.max(minSize.height, Math.round(height)),
        };
      }
    }
  } catch {
    return {};
  }
  return result;
}

/** 保存小组件尺寸记录；存储不可用时返回 false。 */
export function saveWidgetSizes(
  userId: string | undefined,
  sizes: Readonly<Record<number, WidgetSize>>,
  storage: WidgetStorageWriter,
): boolean {
  try {
    const normalized: Record<string, WidgetSize> = {};
    for (const [key, size] of Object.entries(sizes)) {
      if (!size) continue;
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0) continue;
      if (Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0) {
        const minSize = getWidgetMinSize(index);
        normalized[key] = {
          width: Math.max(minSize.width, Math.round(size.width)),
          height: Math.max(minSize.height, Math.round(size.height)),
        };
      }
    }
    storage.setItem(buildWidgetSizesKey(userId), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

/** 将工作区内的左上角像素坐标转换为归一化比例坐标。 */
export function pointFromRect(
  left: number,
  top: number,
  width: number,
  height: number,
  area: WidgetArea,
): WidgetPoint {
  const maxX = area.width - width;
  const maxY = area.height - height;
  return {
    x: maxX > 0 ? clampUnit(left / maxX) : 0,
    y: maxY > 0 ? clampUnit(top / maxY) : 0,
  };
}

/**
 * 缩放已定位的小组件：保持左上角位置稳定，同时受限于组件最小尺寸和工作区右/下边界。
 * 返回新尺寸及对应的归一化位置，避免百分比定位导致左上角漂移。
 */
export function resizeAnchoredWidget(
  rect: WidgetRect,
  dx: number,
  dy: number,
  minSize: WidgetSize,
  area: WidgetArea,
): { size: WidgetSize; point: WidgetPoint } {
  const safeAreaW = Math.max(1, area.width);
  const safeAreaH = Math.max(1, area.height);
  const minW = Math.min(minSize.width, safeAreaW);
  const minH = Math.min(minSize.height, safeAreaH);
  const anchorLeft = clamp(rect.left, 0, Math.max(0, safeAreaW - minW));
  const anchorTop = clamp(rect.top, 0, Math.max(0, safeAreaH - minH));
  const maxW = Math.max(minW, safeAreaW - anchorLeft);
  const maxH = Math.max(minH, safeAreaH - anchorTop);
  const width = Math.round(clamp(rect.width + dx, minW, Math.min(maxW, safeAreaW)));
  const height = Math.round(clamp(rect.height + dy, minH, Math.min(maxH, safeAreaH)));
  return {
    size: { width, height },
    point: pointFromRect(anchorLeft, anchorTop, width, height, { width: safeAreaW, height: safeAreaH }),
  };
}

/**
 * 缩放处于默认排列流中的小组件：只调整宽高，不超出当前工作区且不低于有效最小尺寸；
 * 提供 top 时限制底边不超过工作区下沿，避免拖拽中途因折列而突然跳位。
 */
export function resizeFlowWidget(
  current: WidgetSize & { readonly top?: number },
  dx: number,
  dy: number,
  minSize: WidgetSize,
  area: WidgetArea,
): WidgetSize {
  const safeAreaW = Math.max(1, area.width);
  const safeAreaH = Math.max(1, area.height);
  const minW = Math.min(minSize.width, safeAreaW);
  const minH = Math.min(minSize.height, safeAreaH);
  const startTop = typeof current.top === "number" && Number.isFinite(current.top)
    ? clamp(current.top, 0, Math.max(0, safeAreaH - minH))
    : 0;
  const maxH = Math.max(minH, Math.min(safeAreaH, safeAreaH - startTop));
  return {
    width: Math.round(clamp(current.width + dx, minW, safeAreaW)),
    height: Math.round(clamp(current.height + dy, minH, maxH)),
  };
}
