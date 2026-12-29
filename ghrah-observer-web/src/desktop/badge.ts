// SPDX-License-Identifier: Apache-2.0
import { defineComponent, h, ref } from "vue";
import { preferences } from "./protocol.ts";
import type { Entry } from "./entries.ts";

function fallback(item: Entry) {
  const name = item.node?.component ?? item.title;
  const hue = [...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
  return h("span", { class: "obs-badge", style: { "--hue": hue }, "aria-hidden": "true" },
    [...item.title.trim()][0]?.toUpperCase() ?? "?");
}

// 只接受当前发布号，包内路径、标题和模块地址均不参与 URL 拼接。
const PackageIcon = defineComponent((props: { item: Entry }) => {
  const failed = ref(false);
  return () => failed.value ? fallback(props.item) :
    h("span", { class: "obs-badge packaged", "aria-hidden": "true" }, [
      h("img", { src: "/observer/desktop/icons/" + props.item.key, alt: "", draggable: false,
        onError: () => { failed.value = true; } }),
    ]);
}, { props: ["item"] });

export function badge(item: Entry) {
  if (item.key === preferences) {
    // 桌面设置随壳交付。
    return h("span", { class: "obs-badge settings", "aria-hidden": "true" }, [
      h("svg", { viewBox: "0 0 40 40", fill: "white" }, [
        h("path", { d: "M14 34H26M20 29V34", stroke: "white", "stroke-width": 3, "stroke-linecap": "round" }),
        h("rect", { x: 4, y: 6, width: 32, height: 24, rx: 4 }),
        h("path", { d: "M7 10Q7 9 8 9H32Q33 9 33 10V26H7Z", fill: "#83dbfb" }),
        h("path", { d: "M7 24L15 15 24 26H7Z", fill: "#377bd9" }),
        h("path", { d: "M15 26L26 13 33 21V26Z", fill: "#3852b6" }),
      ]),
    ]);
  }
  return item.icon ? h(PackageIcon, { key: item.key, item }) : fallback(item);
}
