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
    return h("span", { class: "obs-badge settings", "aria-hidden": "true" });
  }
  return item.icon ? h(PackageIcon, { key: item.key, item }) : fallback(item);
}
