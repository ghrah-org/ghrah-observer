// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { recoveryState, vote } from "../src/desktop/recovery.ts";
import type { DesktopSnapshot } from "../src/desktop/topology.ts";

function snapshot(entry: string, id = "", visible = true, desktop = "one"): DesktopSnapshot {
  const node = { publication: entry, component: "system-settings", id: "system.settings", owner: "service-" + entry,
    module: `/components/system-settings/settings-${"a".repeat(64)}.js`, slot: "main" };
  const windows = visible && id ? [{ id: "frame-" + id, entry, native: false, single: true, tabs: [] }] : [];
  return { desktop, nodes: entry ? [node] : [], windows, revision: 1, catalog: 1, icons: new Set(), hosts: [], programs: [], lenders: [],
    applications: new Map([[entry, { entry, tabs: false, files: false, title: "设置" }]]),
    apps: id ? [{ id: "app-" + id, entry, windows, contents: [{ id, number: 1, source: null }], native: false }] : [],
  };
}
const layout = (id: string) => ({ id, free: { left: 22, top: 40, width: 960, height: 600 }, z: 3,
  minimized: true, maximized: true });

test("恢复同桌面新发布的窗口位置和草稿，旧挂载无法继续写入", () => {
  const cache = recoveryState();
  cache.reconcile(snapshot("a", "first"), layout);
  const old = cache.mount("first")!;
  const draft = { state: "unsaved" as const, draft: { name: "原稿" } };
  old.save(draft);
  draft.draft.name = "修改";
  cache.reconcile(snapshot(""), layout);
  assert.equal(old.load(), undefined);
  assert.equal(cache.target(snapshot("")), undefined);
  cache.reconcile(snapshot("b"), layout);
  assert.equal(cache.target(snapshot("b")), "b");
  assert.equal(cache.target(snapshot("b")), undefined);
  const plan = cache.reconcile(snapshot("b", "second"), layout);
  assert.deepEqual(plan, { window: "frame-second", frame: layout("frame-first") });
  old.clear();
  assert.deepEqual(cache.mount("second")!.load(), { state: "unsaved", draft: { name: "原稿" } });
  cache.reconcile(snapshot("b"), layout);
  assert.equal(cache.state(), "ready");
  assert.equal(cache.target(snapshot("b")), undefined);
});

test("收起不重开，取消恢复和新桌面都清除旧态", () => {
  for (const mode of ["parked", "discard", "different"]) {
    const cache = recoveryState();
    cache.reconcile(snapshot("a", "first", mode !== "parked"), layout);
    cache.mount("first")!.save({ state: "unsaved" });
    cache.reconcile(snapshot(""), layout);
    if (mode === "discard") cache.discard();
    const next = snapshot("b", "", true, mode === "different" ? "two" : "one");
    cache.reconcile(next, layout);
    assert.equal(cache.target(next), undefined);
    assert.equal(cache.state(), mode === "parked" ? "unsaved" : "ready");
  }
});

test("身份或许可变化时拒绝移交", () => {
  const cache = recoveryState();
  cache.reconcile(snapshot("a", "first"), layout);
  cache.mount("first")!.save({ state: "unsaved" });
  const changed = snapshot("b", "second");
  cache.reconcile({ ...changed, nodes: changed.nodes.map(node => ({ ...node, module: `/components/system-settings/settings-${"b".repeat(64)}.js` })) }, layout);
  assert.equal(cache.mount("second")?.load(), undefined);
  assert.equal(cache.state(), "ready");
});

test("多个应用退出取最严格结果，未决和失败不允许退出", () => {
  const busy = { requestLeave: () => "pending" as const };
  const dirty = { requestLeave: () => "unsaved" as const };
  assert.equal(vote([{}, dirty]), "unsaved");
  assert.equal(vote([busy, dirty]), "pending");
  assert.equal(vote([dirty, busy]), "pending");
  assert.equal(vote([{ requestLeave() { throw new Error(); } }]), "pending");
  assert.equal(vote([], "unsaved"), "unsaved");
  assert.equal(vote([{}, { requestLeave: () => "ready" }]), "ready");
});

test("子模块只接收同一制品的重新登记，撤回时不能把草稿交给新制品", () => {
  const cache = recoveryState();
  cache.reconcile(snapshot("a", "first"), layout);
  const child = { slot: "connections", component: "agentconf-client", owner: "domain:1",
    id: "agentconf.connections", publication: "one", module: `/components/agentconf-client/connections-${"a".repeat(64)}.js` };
  assert.equal(cache.connections([{ ...child, component: "other" }]), undefined);
  assert.equal(cache.connections([{ ...child, id: "other.connections" }]), undefined);
  assert.deepEqual(cache.connections([child]), child);
  assert.equal(cache.connections([]), undefined);
  const renewed = { ...child, owner: "domain:2", publication: "two" };
  assert.deepEqual(cache.connections([renewed]), renewed);
  assert.equal(cache.connections([{ ...renewed, module: `/components/agentconf-client/connections-${"b".repeat(64)}.js` }]), undefined);
});

test("即便重用内容编号，旧作用域也不能读写新一代", () => {
  const cache = recoveryState();
  cache.reconcile(snapshot("a", "same"), layout);
  const old = cache.mount("same")!;
  cache.reconcile(snapshot(""), layout);
  cache.reconcile(snapshot("b", "same"), layout);
  const current = cache.mount("same")!;
  current.save({ state: "pending" });
  old.clear();
  old.save({ state: "ready" });
  assert.equal(old.load(), undefined);
  assert.equal(current.load()?.state, "pending");
});
