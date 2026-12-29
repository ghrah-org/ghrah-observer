// SPDX-License-Identifier: Apache-2.0
import { h } from "vue";

export function panorama(index: number, prefix: string) {
  const polar = index === 3;
  const sand = index === 4;
  const colors = polar ? ["#080f38", "#184776", "#5cdbbf", "#327288", "#203962", "#111935", "#080f23"]
    : sand ? ["#593959", "#ef8971", "#ffe5ae", "#ec9261", "#c65747", "#823748", "#3f243e"]
    : ["#075681", "#22a8ba", "#acf5de", "#4dd5cc", "#1499ac", "#0d608c", "#102b5a"];
  const fill = (i: number) => "url(#" + prefix + i + ")";
  const ridges = polar ? [
    "M0 540L200 405 270 427 395 309 592 490 713 418 870 527 1100 380 1280 524 1450 392 1600 460",
    "M0 440L300 574 485 512 680 598 890 544 1040 580 1390 441 1600 552",
    "M0 554L310 635 580 615 970 713 1390 569 1600 612",
    "M0 680L400 699 760 756 1210 720 1600 624",
  ] : sand ? [
    "M0 510Q400 300 770 480T1600 381", "M0 420C510 430 736 763 1600 461",
    "M0 707C570 718 855 384 1600 575", "M0 615Q430 578 801 737T1600 672",
  ] : [
    "M0 570C430 687 870 107 1600 305", "M0 445C405 195 900 880 1600 352",
    "M0 800C702 915 1040 173 1600 545", "M0 560C800 426 852 1080 1600 614",
  ];
  return h("svg", { class: "obs-landscape", viewBox: "0 0 1600 900", preserveAspectRatio: "xMidYMid slice", "aria-hidden": true }, [
    h("defs", colors.slice(0, 5).map((_, i) => h("linearGradient", {
      id: prefix + i, x1: i % 2, x2: i ? 1 - i % 2 : 0, y2: 1,
    }, colors.slice(i ? i + 1 : 0, i ? i + 3 : 3).map((color, j) =>
      h("stop", { offset: j / (i ? 1 : 2), "stop-color": color }))))),
    h("rect", { width: 1600, height: 620, fill: fill(0) }),
    polar && h("g", { fill: "white" }, Array.from({ length: 165 }, (_, i) =>
      h("circle", { cx: i * 7919 % 1600, cy: i * i * 31 % 401, r: 0.6 + i % 4 * .32, opacity: .25 + i % 6 * .11 }))),
    polar && h("g", { fill: "none", "stroke-width": 4 }, Array.from({ length: 74 }, (_, i) =>
      h("path", { d: "M-50 30C500 670 870 -150 1660 250", transform: "translate(0 " + (i * 3 - 110) + ")",
        stroke: i < 35 ? "#9485ff" : "#54ffcb", opacity: .015 + .32 * (i / 74) ** 3 }))),
    sand && h("circle", { cx: 1035, cy: 337, r: 101, fill: "#fff1c8" }),
    ...ridges.map((d, i) => h("path", { d: d + "V900H0Z", fill: fill(i + 1) })),
    !sand && !polar && h("g", { fill: "none", stroke: "#eaffff", opacity: .26 },
      Array.from({ length: 28 }, (_, i) => h("path", { d: ridges[2], transform: "translate(0 " + i * 6 + ")" }))),
  ]);
}
