// SPDX-License-Identifier: Apache-2.0
import { h, type VNode } from "vue";
import { preferences } from "./protocol.ts";
import type { Entry } from "./entries.ts";

interface Artwork {
  top: string;
  bottom: string;
  draw: () => VNode[];
}

function shape(d: string, fill = "white") {
  return h("path", { d, fill, "fill-rule": "evenodd" });
}

function line(d: string, stroke: string, width = 2.5) {
  return h("path", { d, stroke, "stroke-width": width, fill: "none" });
}

// 只用壳内的矢量图形。按登记的根构件选择，启动前无需加载应用模块。
const artwork = new Map<string, Artwork>([
  ["subject", { top: "#42e2bd", bottom: "#008178", draw: () => [
    shape("M4 18C4 10 10 5 20 5S36 10 36 18 30 31 20 31H17L8 36 9 28Q4 24 4 18"),
    shape("M20 8Q21 17 30 18 21 19 20 28 19 19 10 18 19 17 20 8", "#09a593"),
  ] }],
  ["browser", { top: "#59ceff", bottom: "#1865d9", draw: () => [
    shape("M4 11Q4 8 7 8H15L19 12H32Q35 12 35 15V29H4Z", "#ffcf61"),
    shape("M7 14H32V26H7Z", "#fff3c6"),
    shape("M3 19Q3 17 6 17H34Q37 17 37 20L35 30Q34.7 32 32 32H8Q5.3 32 5 30Z"),
    line("M15 22H25", "#51a4ee"),
  ] }],
  ["text-editor", { top: "#9285ff", bottom: "#4c41c8", draw: () => [
    shape("M10 5H26Q29 5 29 8V32Q29 35 26 35H10Q7 35 7 32V8Q7 5 10 5"),
    line("M12 12H23M12 18H19M12 24H15", "#8676e3"),
    shape("M19 24L31 12 36 17 24 29 17 31Z", "#ffcb58"),
    shape("M19 24L24 29 17 31Z", "#a35b3e"),
    shape("M31 12L33 10Q34 9 35 10L38 13Q39 14 38 15L36 17Z", "#ff8c79"),
  ] }],
  ["mei-store", { top: "#ff9876", bottom: "#d92761", draw: () => [
    line("M13 15V12A7 7 0 0 1 27 12V15", "white", 3),
    shape("M7 15Q7 13 10 13H30Q33 13 33 15L35 31Q35 34 32 34H8Q5 34 5 31Z"),
    ...[0, 72, 144, 216, 288].map(angle => h("ellipse", {
      cx: 20, cy: 19, rx: 3, ry: 3.7, fill: "#ef5068", transform: "rotate(" + angle + " 20 24)",
    })),
    h("circle", { cx: 20, cy: 24, r: 2, fill: "#ffa12e" }),
  ] }],
  ["system-settings", { top: "#a6b9ca", bottom: "#354664", draw: () => [
    shape("M17 4H23L24 8 26 9 30 7 33 10 31 14 32 16 36 17V23L32 24 31 26 33 30 30 33 26 31 24 32 23 36H17L16 32 14 31 10 33 7 30 9 26 8 24 4 23V17L8 16 9 14 7 10 10 7 14 9 16 8Z M13 20A7 7 0 1 0 27 20 7 7 0 1 0 13 20"),
    h("circle", { cx: 20, cy: 20, r: 4, fill: "#cbebff" }),
  ] }],
  [preferences, { top: "#659aff", bottom: "#303ca0", draw: () => [
    line("M14 34H26M20 29V34", "white", 3),
    shape("M4 10Q4 6 8 6H32Q36 6 36 10V26Q36 30 32 30H8Q4 30 4 26Z"),
    shape("M7 10Q7 9 8 9H32Q33 9 33 10V26H7Z", "#83dbfb"),
    shape("M7 24L15 15 24 26H7Z", "#377bd9"),
    shape("M15 26L26 13 33 21V26Z", "#3852b6"),
  ] }],
  ["agentconf-client", { top: "#d486ff", bottom: "#8033c6", draw: () => [
    line("M6 11H34M6 20H34M6 29H34", "white", 3),
    ...[14, 26, 17].map((cx, i) => h("circle", {
      cx, cy: 11 + i * 9, r: 3.5, fill: "#9c4eda", stroke: "white", "stroke-width": 2.5,
    })),
  ] }],
  ["core-abilities", { top: "#ffca52", bottom: "#e66713", draw: () => [
    shape("M23 3L7 23H18L16 37 33 16H22Z"),
  ] }],
  ["room", { top: "#46ccf0", bottom: "#19659e", draw: () => [
    line("M16 6L11 34M29 6L24 34M7 15H34M6 25H33", "white", 4),
  ] }],
]);

const scene: Artwork = { top: "#ffab46", bottom: "#dd4d18", draw: () => [
  shape("M20 4L35 12 20 20 5 12Z"),
  shape("M5 15L18.5 22V36L5 28Z", "#ffe3b5"),
  shape("M35 15L21.5 22V36L35 28Z", "#903b38"),
] };

export function badge(item: Entry) {
  // 宿主自带程序没有构件，只有程序目录里的 Blender 使用场景图标。
  const art = item.node ? artwork.get(item.node.component)
    : item.key === preferences ? artwork.get(preferences) : item.title === "Blender" ? scene : undefined;
  if (art) {
    return h("span", { class: "obs-badge", "aria-hidden": "true",
      style: { background: `linear-gradient(155deg, ${art.top}, ${art.bottom})` } }, [
      h("svg", { viewBox: "0 0 40 40", "stroke-linecap": "round", "stroke-linejoin": "round" }, art.draw()),
    ]);
  }
  const name = item.node?.component ?? item.title;
  const hue = [...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
  return h("span", { class: "obs-badge", style: { "--hue": hue }, "aria-hidden": "true" },
    [...item.title.trim()][0]?.toUpperCase() ?? "?");
}
