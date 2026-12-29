// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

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

/** 返回指定索引小组件的最小尺寸。 */
export function getWidgetMinSize(index: number): WidgetSize {
  return WIDGET_MIN_SIZES[index] ?? FALLBACK_MIN_SIZE;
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
