// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { renderToString } from "vue/server-renderer";
import { badge } from "../src/desktop/badge.ts";
import { preferences } from "../src/desktop/protocol.ts";

function render(component: string, title: string, key = "a".repeat(32)) {
  return renderToString(badge({ key, title, node: {
    id: "root", owner: "app", component, publication: key, slot: "main", module: "/components/" + component + "/app.js",
  } }));
}

test("各应用使用独立的本地图标，切换语言和重新发布不改变图标", async () => {
  const components = ["subject", "room", "browser", "text-editor", "mei-store",
    "system-settings", "agentconf-client", "core-abilities"];
  const icons = await Promise.all(components.map(name => render(name, "同名")));
  icons.push(await renderToString(badge({ key: preferences, title: "桌面设置" })),
    await renderToString(badge({ key: "c".repeat(32), title: "Blender" })));
  assert.equal(new Set(icons).size, icons.length);
  for (const icon of icons) {
    assert.match(icon, /aria-hidden="true"/);
    assert.match(icon, /<svg /);
    assert.doesNotMatch(icon, /href=|src=|url\(/);
  }
  assert.equal(await render("browser", "Browser", "b".repeat(32)), icons[2]);
});

test("未收录的应用不能通过标题冒用图标，首字回退保留完整码点", async () => {
  assert.match(await render("other", "Blender"), />B<\/span>/);
  assert.match(await render("constructor", "📝记录"), />📝<\/span>/);
  assert.match(await renderToString(badge({ key: "d".repeat(32), title: "notes" })), />N<\/span>/);
});
