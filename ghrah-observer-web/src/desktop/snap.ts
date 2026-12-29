// SPDX-License-Identifier: Apache-2.0
/** 所有尺寸均以工作区内的 CSS 像素计，排除顶栏、Dock 和助手。 */
export interface Size { width: number; height: number }
export interface Rect extends Size { left: number; top: number }
export const edges = ["n", "s", "w", "e", "nw", "ne", "sw", "se"] as const;
export type Edge = typeof edges[number];
export type Zone = Exclude<Edge, "s">;

export function hitZone(x: number, y: number, { width, height }: Size): Zone | undefined {
  const side = x <= 22 ? "w" : x >= width - 22 ? "e" : undefined;
  if (!side) return y <= 16 ? "n" : undefined;
  if (height >= 440) {
    if (y <= 44) return side === "w" ? "nw" : "ne";
    if (y >= height - 44) return side === "w" ? "sw" : "se";
  }
  return side;
}

export function tile(zone: Zone, { width, height }: Size): Rect {
  if (zone === "n") return { left: 0, top: 0, width, height };
  const half = Math.floor(width / 2);
  const split = zone.length === 2 ? Math.floor(height / 2) : height;
  const left = zone.includes("e") ? half : 0;
  const top = zone.includes("s") ? split : 0;
  return { left, top, width: left ? width - left : half, height: top ? height - top : split };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function resize(rect: Rect, edge: Edge, dx: number, dy: number, area: Size): Rect {
  let { left, top } = rect;
  let right = left + rect.width, bottom = top + rect.height;
  // 已贴靠或受工作区限制的窄窗口，首次拉伸时不得跳变。
  const minW = Math.min(360, rect.width), minH = Math.min(220, rect.height);
  if (edge.includes("w")) left = clamp(left + dx, 0, right - minW);
  if (edge.includes("e")) right = clamp(right + dx, left + minW, area.width);
  if (edge.includes("n")) top = clamp(top + dy, 0, bottom - minH);
  if (edge.includes("s")) bottom = clamp(bottom + dy, top + minH, area.height);
  return { left, top, width: right - left, height: bottom - top };
}

export function move(rect: Rect, area: Size, others: Rect[]): Rect {
  const width = Math.min(rect.width, area.width), height = Math.min(rect.height, area.height);
  const { left, top } = rect;
  const xs = [0, area.width - width], ys = [0, area.height - height];
  for (const other of others) {
    if (top < other.top + other.height && top + height > other.top)
      xs.push(other.left - width, other.left + other.width);
    if (left < other.left + other.width && left + width > other.left)
      ys.push(other.top - height, other.top + other.height);
  }
  function nearest(value: number, targets: number[], limit: number) {
    let gap = 9, result = value;
    for (const target of targets) {
      const distance = Math.abs(target - value);
      if (distance <= 8 && distance < gap && target >= 0 && target <= limit) {
        result = target;
        gap = distance;
      }
    }
    return clamp(result, 0, limit);
  }
  return { left: nearest(left, xs, area.width - width), top: nearest(top, ys, area.height - height), width, height };
}
