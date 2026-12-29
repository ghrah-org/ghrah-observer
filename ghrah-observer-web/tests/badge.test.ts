// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderToString } from "vue/server-renderer";
import { badge } from "../src/desktop/badge.ts";
import { useEntries } from "../src/desktop/entries.ts";
import { decodeTopology } from "../src/desktop/topology.ts";

const sample = JSON.parse(readFileSync(new URL("../../contracts/observer/desktop-loan.json", import.meta.url), "utf8"));
const entry = sample.directory.nodes[0].publication;
const decode = (icons?: unknown) => decodeTopology(JSON.stringify({ ...sample, icons }));

test("新应用按发布号取包内图标，组件名和显示语言不参与选图", async () => {
  const state = decode([entry])!;
  const items = useEntries(() => state, () => undefined).value;
  const item = items.find(i => i.key === entry)!;
  const html = await renderToString(badge(item));
  assert.ok(html.includes('src="/observer/desktop/icons/' + entry + '"'));
  assert.match(html, /aria-hidden="true"/);
  assert.equal(await renderToString(badge({ ...item, title: "Other" })), html);
  assert.equal(items.filter(i => i.icon).length, 1);
});

test("图标只认当前根发布，拒绝外链、重复项、过期发布和保留入口", () => {
  for (const icons of ["icon", null, ["https://invalid.test/a"], [entry, entry], ["d".repeat(32)], ["@preferences"]]) {
    assert.equal(decode(icons), null);
  }
});

test("旧快照无需图标，首字回退保留完整码点，标题不能指定图标", async () => {
  const items = useEntries(() => decode(), () => undefined).value;
  for (const title of ["Blender", "📝记录"]) {
    const html = await renderToString(badge({ ...items[0]!, title }));
    assert.ok(html.endsWith(">" + [...title][0] + "</span>"));
    assert.doesNotMatch(html, /<img|<svg/);
  }
});
