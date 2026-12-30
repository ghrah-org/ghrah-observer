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

export interface WidgetLayout extends WidgetPoint, WidgetSize {}
export const calendarDefault: WidgetLayout = { x: 1, y: 0, width: 264, height: 264 };
export const calendarMin = getWidgetMinSize(0);

export function readLayout(value: unknown, defaults: WidgetLayout, minimum: WidgetSize): WidgetLayout {
  const data = value && typeof value === "object" ? value as Partial<WidgetLayout> : {};
  function unit(key: keyof WidgetPoint) {
    const n = data[key];
    return typeof n === "number" && Number.isFinite(n) ? clampUnit(n) : defaults[key];
  }
  function pixels(key: keyof WidgetSize) {
    const n = data[key];
    return typeof n === "number" && n > 0 && n <= 65535 ? Math.max(minimum[key], Math.round(n)) : defaults[key];
  }
  return { x: unit("x"), y: unit("y"), width: pixels("width"), height: pixels("height") };
}

/** 适配小屏时只裁定显示矩形，不回写用户在大屏上选定的尺寸。 */
export function widgetRect(layout: WidgetLayout, area: WidgetArea): WidgetRect {
  const width = Math.min(layout.width, area.width);
  const height = Math.min(layout.height, area.height);
  return {
    width, height,
    left: Math.round(layout.x * (area.width - width)),
    top: Math.round(layout.y * (area.height - height)),
  };
}

export type WidgetHandle = "move" | "sw" | "se";

export function adjustWidget(layout: WidgetLayout, area: WidgetArea, min: WidgetSize,
  handle: WidgetHandle, dx: number, dy: number): WidgetLayout {
  const rect = widgetRect(layout, area);
  dx = Math.round(dx);
  dy = Math.round(dy);
  if (handle === "move") {
    const { x, y } = pointFromRect(rect.left + dx, rect.top + dy, rect.width, rect.height, area);
    return { ...layout,
      x: dx && rect.width < area.width ? x : layout.x,
      y: dy && rect.height < area.height ? y : layout.y,
    };
  }
  // 左侧手柄在镜像坐标中缩放，使右上角固定。靠右摆放时也能向左拉宽。
  const left = handle === "sw" ? area.width - rect.left - rect.width : rect.left;
  const { size, point } = resizeAnchoredWidget({ ...rect, left }, handle === "sw" ? -dx : dx, dy, min, area);
  return {
    x: size.width === rect.width ? layout.x : handle === "sw" ? 1 - point.x : point.x,
    y: size.height === rect.height ? layout.y : point.y,
    width: size.width === rect.width ? layout.width : size.width,
    height: size.height === rect.height ? layout.height : size.height,
  };
}

export function resetWidgetSize(layout: WidgetLayout, defaults: WidgetSize, area: WidgetArea): WidgetLayout {
  const rect = widgetRect(layout, area);
  const width = Math.min(defaults.width, area.width);
  const height = Math.min(defaults.height, area.height);
  const point = pointFromRect(rect.left, rect.top, width, height, area);
  return { width: defaults.width, height: defaults.height,
    x: width === area.width || layout.x === 1 ? layout.x : point.x,
    y: height === area.height || layout.y === 1 ? layout.y : point.y,
  };
}
