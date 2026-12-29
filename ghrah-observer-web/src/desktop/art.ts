import { panorama } from "./panorama.ts";
import { h } from "vue";

const glyphs = {
  menu: "M4 6h16M4 12h16M4 18h16",
  launcher: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  tray: "M3 14l3-9h12l3 9v5H3z M3 14h5l2 2h4l2-2h5",
  pin: "M9 4h10l-1 3-2 1-1 5 2 2H6l2-2 2-6z M11 15l-2 6",
  sliders: "M4 7h5m6 0h5M4 17h9m6 0h1M12 4a3 3 0 1 0 .01 6A3 3 0 0 0 12 4M16 14a3 3 0 1 0 .01 6A3 3 0 0 0 16 14",
  close: "M6 6l12 12M6 18L18 6",
  minimize: "M5 17h14",
  newWindow: "M3 4h18v16H3z M3 8h18 M9 14h6 M12 11v6",
  maximize: "M5 5h14v14H5z",
  restore: "M4 8h12v12H4z M8 8V4h12v12h-4",
  logo: "M2 18 9 5l4 7 3-5 6 11H2z M9 18l4-6",
  search: "M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0z M15 15l6 6",
  exit: "M10 4H4v16h6M10 12h11m-4-4 4 4-4 4",
  window: "M3 4h18v16H3z M3 9h18",
  panel: "M3 4h18v16H3z M9 4v16",
  collapse: "M4 10h6V4 M20 14h-6v6 M3 3l7 7 M21 21l-7-7",
  spark: "M12 3l1.9 5.3L19.2 10l-5.3 1.9L12 17.2l-1.9-5.3L4.8 10l5.3-1.9L12 3z M18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z",
  send: "M12 19V5 M6 11l6-6 6 6",
  plus: "M12 4v16 M4 12h16",
  mic: "M8 6a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0z M4.5 11a7.5 7.5 0 0 0 15 0 M12 19v3",
  history: "M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2",
  expand: "M14 4h6v6 M20 4l-7 7 M4 14v6h6 M4 20l7-7",
  refresh: "M20 10a8 8 0 1 0-1 7 M20 4v6h-6",
  check: "M5 12.5l4.5 4.5L19 7.5",
  undo: "M9 14L4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  folder: "M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2l1.8 2h8A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-10Z",
  folderPlus: "M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2l1.8 2h8A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-10Z M12 11v5 M9.5 13.5h5",
  folderUp: "M12 17V8 M8 12l4-4 4 4",
  file: "M6 3h8l4 4v14H6z M14 3v4h4 M9 12h6 M9 16h4",
  shield: "M12 3l7 3v5c0 5-3 8.5-7 10-4-1.5-7-5-7-10V6z",
  external: "M14 4h6v6 M10 14L20 4 M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6",
  paperclip: "M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 1 1 5.7 5.7l-9.2 9.2a2 2 0 1 1-2.8-2.8l8.5-8.5",
  pause: "M8 5h3v14H8z M14 5h3v14h-3z",
  play: "M7 5l12 7-12 7z",
  compress: "M4 14h6v6 M20 10h-6V4 M14 10l7-7 M10 14l-7 7",
  chatNew: "M12 5v14 M5 12h14",
  trash: "M4 7h16 M9 7V4h6v3 M7 7l1 13h8l1-13",
  laptop: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9H4z M2 18h20",
  copy: "M10 4h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z M5 8v10a2 2 0 0 0 2 2h8",
  chevronLeft: "M15 6l-6 6 6 6",
  chevronRight: "M9 6l6 6-6 6",
  chevronDown: "M6 9l6 6 6-6",
  eye: "M2 12s3.8-6 10-6 10 6 10 6-3.8 6-10 6-10-6-10-6Z M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z",
  arrowRight: "M5 12h14 M13 6l6 6-6 6",
  arrowDown: "M12 5v14 M6 13l6 6 6-6",
  fork: "M14.5 20V5 M11 8.5L14.5 5 18 8.5 M14.5 16.5C14.5 13.5 12.2 12 9 12H5.5 M8.5 9L5.5 12l3 3",
  helpCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M9.5 9.5a2.5 2.5 0 0 1 4.8.9c0 1.6-2.3 2-2.3 3.1 M12 17h.01",
  alertCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 8v5 M12 16.5h.01",
  gitBranch: "M6 3v12 M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a9 9 0 0 1-9 9",
  pencil: "M16.5 4.5l3 3L8 19l-4 1 1-4 11.5-11.5Z",
};

export function icon(name: keyof typeof glyphs) {
  return h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, fill: "none",
    "aria-hidden": "true", stroke: "currentColor", "stroke-width": 1.8,
    "stroke-linecap": "round", "stroke-linejoin": "round" }, [h("path", { d: glyphs[name] })]);
}

function gradient(id: string, colors: string[]) {
  return h("linearGradient", { id, x2: 0, y2: 1 }, colors.map((color, i) =>
    h("stop", { offset: i / (colors.length - 1), "stop-color": color })));
}

const scenes = [
  ["#225977", "#92c5ca", "#ffcf9e", "#4f8391", "#236076", "#153f59", "#112b43"],
  ["#454378", "#c293b6", "#ffc496", "#a65d7e", "#654576", "#3c3156", "#211f3e"],
  ["#071a36", "#245582", "#87b4ba", "#345679", "#183757", "#112947", "#081b2c"],
] as const;

function trees(fill: string, start: number, end: number, base: number, slope: number) {
  const shapes = [];
  for (let x = start; x < end; x += 8) {
    const y = base + (x - start) * slope;
    const height = 18 + Math.abs(Math.sin(x * 1.74) * Math.cos(x * .038)) * 58;
    shapes.push("M" + x + " " + (y - height) + "l-11 " + (height + 10) + "h22Z");
  }
  return h("path", { d: shapes.join(" "), fill });
}

export function landscape(index: number, prefix = "obs-") {
  if (index >= 3) return panorama(index, prefix);
  const [sky, haze, dusk, far, mid, near, shore] = scenes[index] ?? scenes[0];
  const path = (d: string, fill: string) => h("path", { d, fill });
  const sun = index === 2 ? "#ecfffb" : "#fff2c1";
  return h("svg", { class: "obs-landscape", viewBox: "0 0 1600 900",
    preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true" }, [
    h("defs", [
      gradient(prefix + "sky", [sky, haze, dusk]), gradient(prefix + "lake", [dusk, mid, near]),
      gradient(prefix + "far", [far, haze]), gradient(prefix + "mid", [mid, far]),
    ]),
    h("rect", { width: 1600, height: 520, fill: "url(#" + prefix + "sky)" }),
    ...[156, 109, 68].map(r => h("circle", { cx: 986, cy: 346, r, fill: sun, opacity: r === 68 ? 1 : .09 })),
    path("M0 274L176 347 248 329 402 406 560 360 614 388 677 379 788 428 856 416 991 469 1217 369 1321 382 1490 292 1600 326V530H0Z", "url(#" + prefix + "far)"),
    path("M0 289L175 308 293 371 435 396 622 457 763 473 841 508 974 488 1108 479 1240 426 1330 436 1600 331V536H0Z", "url(#" + prefix + "mid)"),
    h("rect", { y: 518, width: 1600, height: 382, fill: "url(#" + prefix + "lake)" }),
    ...Array.from({ length: 41 }, (_, i) => h("ellipse", {
      cx: 986 + Math.sin(i * 13) * (i + 8), cy: 520 + i * i / 7, rx: 4 + (i * 37) % 79,
      ry: 1.2, fill: sun, opacity: .54 - i / 75,
    })),
    path("M0 349Q270 476 427 481L556 508 757 531 227 548 0 575ZM1600 400L1415 464 1348 470 1258 509 1080 531 1600 559Z", near),
    path("M0 437L130 497 181 503 293 554 532 606 0 672ZM1600 508L1458 552 1380 597 1277 618 1182 666 1600 727Z", shore),
    path("M0 576L231 636 365 698 552 740 657 798 821 842 1313 789 1448 694 1600 625V900H0Z", shore),
    trees(shore, 0, 120, 437, .46),
    trees(shore, 1458, 1600, 552, -.31),
    trees(shore, 0, 231, 576, .26),
    trees(shore, 1448, 1600, 694, -.45),
    h("g", { stroke: near, fill: "none", "stroke-width": 2.5 }, [
      h("path", { d: "M698 245q13 0 20 8 6-11 23-14M762 217q10 0 14 6 6-9 18-10M670 207q8 1 12 6 4-8 14-9" }),
    ]),
  ]);
}
