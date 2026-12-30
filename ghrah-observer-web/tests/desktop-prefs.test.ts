// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { buildStorageKey, normalizePrefs, openPreferences } from "../src/desktop/desktop-prefs.ts";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem(key: string) { return data.get(key) ?? null; },
    setItem(key: string, value: string) { data.set(key, value); },
  };
}
const key = buildStorageKey();
const defaults = { calendarVisible: false, calendarLayout: { x: 1, y: 0, width: 264, height: 264 },
  autoHide: true, compact: false, shortcuts: true, unpinned: [], scene: "dawn" };

test("匿名分区与具名分区互不冲突", () => {
  assert.equal(key, "observer:desktop-prefs:v1:anon");
  assert.notEqual(key, buildStorageKey("anon"));
  assert.equal(buildStorageKey(" a:b "), "observer:desktop-prefs:v1:user:a%3Ab");
});

test("逐项校验和去重，旧背景索引只能选择本壳实际提供的场景", () => {
  assert.deepEqual(normalizePrefs(null), defaults);
  assert.deepEqual(normalizePrefs({ compact: 1, autoHide: 0, shortcuts: "false", scene: 5 }), defaults);
  assert.deepEqual(normalizePrefs({ unpinned: [1, "", " gui", "gui", "editor"], scene: 2, compact: true }),
    { ...defaults, unpinned: ["gui", "editor"], scene: "night", compact: true });
});

test("只迁移缺少的 Dock 值，新值优先，保留未来版本字段", async () => {
  const env = { localStorage: memory(), sessionStorage: memory() };
  env.sessionStorage.setItem("observer.dock.compact", "true");
  env.sessionStorage.setItem("observer.dock.autoHide", "false");
  env.localStorage.setItem(key, JSON.stringify({ compact: false, widgets: 4 }));
  const prefs = await openPreferences(env);
  assert.deepEqual(prefs.initial, { ...defaults, autoHide: false });
  assert.deepEqual(JSON.parse(env.localStorage.getItem(key)!), { compact: false, autoHide: false, widgets: 4 });
  await prefs.save({ autoHide: true });
  assert.equal((await openPreferences(env)).initial.autoHide, true);
});

test("并行打开的两个页面分别改变背景与紧凑模式，相互保留", async () => {
  const env = { localStorage: memory(), sessionStorage: memory() };
  const first = await openPreferences(env), second = await openPreferences(env);
  await first.save({ scene: "sunset" });
  await second.save({ compact: true });
  assert.deepEqual((await openPreferences(env)).initial, { ...defaults, scene: "sunset", compact: true });
});

test("损坏的 JSON 不阻塞打开，存储不足后下次操作重试未保存的改动", async () => {
  const localStorage = memory();
  localStorage.setItem(key, "{");
  const env = { localStorage, sessionStorage: memory() };
  const prefs = await openPreferences(env);
  assert.deepEqual(prefs.initial, defaults);
  const write = localStorage.setItem;
  localStorage.setItem = () => { throw Error("quota"); };
  assert.equal(await prefs.save({ compact: true }), false);
  localStorage.setItem = write;
  assert.equal(await prefs.save({ shortcuts: false }), true);
  assert.deepEqual((await openPreferences(env)).initial, { ...defaults, compact: true, shortcuts: false });
});

test("禁用存储时读取、写入失败均可感知", async () => {
  const prefs = await openPreferences({
    get localStorage(): never { throw Error("denied"); },
    get sessionStorage(): never { throw Error("denied"); },
  });
  assert.deepEqual(prefs.initial, defaults);
  assert.equal(prefs.failed, true);
  assert.equal(await prefs.save({ autoHide: false }), false);
});

test("旧宿主只保留标签页 Dock，新宿主读写失败不回落到端口分区", async () => {
  const env = { localStorage: memory(), sessionStorage: memory(), __GHRAH_EDITOR__: true };
  env.localStorage.setItem(key, JSON.stringify({ scene: "night" }));
  const first = await openPreferences(env);
  assert.equal(first.legacy, true);
  await first.save({ compact: true });
  assert.equal((await openPreferences(env)).initial.compact, true);
  const next = await openPreferences({ ...env, __GHRAH_DESKTOP_PREFS__: 1 });
  assert.equal(next.failed, true);
  assert.equal(next.initial.scene, "dawn");
  assert.equal(await next.save({ scene: "sunset" }), false);
  assert.deepEqual(JSON.parse(env.localStorage.getItem(key)!), { scene: "night" });
});

test("原生接口按交互顺序提交，旧操作的迟到回执不会覆盖新值", async () => {
  const calls: unknown[] = [];
  let release!: () => void;
  const env = { localStorage: memory(), sessionStorage: memory(), __GHRAH_DESKTOP_PREFS__: 1,
    __TAURI_INTERNALS__: {
      async invoke(command: string, args: { patch: unknown }) {
        assert.equal(command, "desktop_preferences");
        calls.push(args.patch);
        if (calls.length === 2) await new Promise<void>(done => { release = done; });
        return { autoHide: false };
      },
    },
  };
  const prefs = await openPreferences(env);
  assert.equal(prefs.initial.autoHide, false);
  const first = prefs.save({ compact: true });
  const second = prefs.save({ compact: false });
  await Promise.resolve();
  assert.equal(calls.length, 2);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(calls, [null, { compact: true }, { compact: false }]);
  assert.equal(env.localStorage.getItem(key), null);
});

test("已安装程序和 Web 应用换发布标识后仍用原来的固定偏好", async () => {
  const { pinKey } = await import("../src/desktop/launcher.ts");
  const program = { key: "old", title: "Blender" };
  assert.equal(pinKey(program), pinKey({ ...program, key: "new" }));
  const node = { id: "main", component: "editor", publication: "old", owner: "domain", module: "", slot: "main" };
  const entry = { ...program, node };
  assert.equal(pinKey(entry), pinKey({ key: "new", title: "编辑器", node: { ...node, publication: "new" } }));
  assert.notEqual(pinKey(entry), pinKey({ ...entry, node: { ...node, component: "browser" } }));
  assert.notEqual(pinKey(entry), pinKey(program));
});

test("旧宿主临时使用月历，新宿主只写本实例，浏览器的布局不受影响", async () => {
  const calls: unknown[] = [];
  const layout = { x: .125, y: .75, width: 240, height: 300 };
  const env = { localStorage: memory(), sessionStorage: memory(), __GHRAH_DESKTOP_PREFS__: 1,
    __TAURI_INTERNALS__: { async invoke(_: string, { patch }: { patch: unknown }) {
      calls.push(patch);
      return {};
    } },
  };
  env.localStorage.setItem(key, JSON.stringify({ calendarVisible: true, calendarLayout: layout }));
  const old = await openPreferences(env);
  assert.equal(old.initial.calendarVisible, false);
  assert.equal(old.temporaryWidgets, true);
  await old.save({ calendarVisible: true });
  await old.save({ compact: true, calendarLayout: layout });
  assert.deepEqual(calls, [null, { compact: true }]);
  const current = await openPreferences({ ...env, __GHRAH_WIDGETS__: 1 });
  assert.equal(current.temporaryWidgets, false);
  await current.save({ calendarLayout: layout });
  assert.deepEqual(calls.at(-1), { calendarLayout: layout });
  assert.deepEqual(JSON.parse(env.localStorage.getItem(key)!), { calendarVisible: true, calendarLayout: layout });
});
