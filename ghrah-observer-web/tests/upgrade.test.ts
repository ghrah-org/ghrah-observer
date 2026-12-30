// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { readPlan, openWindows } from "../src/desktop/upgrade.ts";
import type { DesktopSnapshot } from "../src/desktop/topology.ts";

const operation = "a".repeat(64);
const plan = { operation, windows: ["mei-store", "browser", "text-editor", "system-settings/connections"],
  stage: "confirmed" };

test("升级交接限定已知窗口标识和最终回执，商店排在最后", () => {
  assert.deepEqual(readPlan(plan)?.windows, ["browser", "text-editor", "system-settings/connections", "mei-store"]);
  assert.deepEqual(readPlan({ ...plan, windows: [], stage: "restored" })?.windows, ["mei-store"]);
  for (const invalid of [{ stage: "before-stop" }, { stage: "constructor" }, { operation: "abc" },
    { windows: ["/tmp/file"] }, { windows: ["system-settings", "system-settings/connections"] },
    { windows: ["mei-store", "mei-store"] }, { windows: ["unknown"] }, { draft: "内容" }]) {
    assert.equal(readPlan({ ...plan, ...invalid }), undefined);
  }
});

test("从真实挂载意图提取应用名，排除停放、冒名和新增授权", () => {
  const nodes = [
    ["text-editor", "text-editor", "editor"], ["browser", "browser.files", "browser"],
    ["system-settings", "system.settings", "settings"], ["mei-store", "mei.store", "store"],
  ].map(([component, id, file], i) => ({ component, id, publication: String(i), slot: "main", owner: "domain",
    module: "/components/" + component + "/" + file + "-" + operation + ".js" }));
  const applications = new Map(nodes.map(n => [n.publication, { entry: n.publication, title: "私有标题", tabs: false, files: false }]));
  const windows = nodes.slice(0, 3).map((n, i) => ({ entry: n.publication, id: "private" + i, native: false, single: true, tabs: [] }));
  const snapshot = { nodes, applications, windows } as unknown as DesktopSnapshot;
  assert.deepEqual(openWindows(snapshot, "agentconf-client/connections"), ["text-editor", "browser", "system-settings/connections"]);
  nodes[0]!.module = "/components/text-editor/unrelated.js";
  nodes[1]!.id = "other.page";
  assert.deepEqual(openWindows(snapshot, "other/connections"), ["system-settings"]);
  applications.get("2")!.files = true;
  assert.deepEqual(openWindows(snapshot), []);
});
