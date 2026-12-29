// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { createHost } from "../src/host.ts";
import type { ObserverDesktopAppControl, ObserverUser } from "../src/host-contract.ts";
import { viewHost } from "../src/view-host.ts";

const connection = { url: "/events", subscribe: () => () => {}, connect() {}, disconnect() {} };
const user = { user_id: "1", username: "summer", display_name: "小夏", is_admin: false, preferences: {} };

test("旧壳、无账号和无桌面桥接都能独立挂载", async () => {
  const legacy = viewHost(createHost(connection));
  assert.equal(legacy.host.desktop, undefined);
  assert.equal(legacy.host.session, undefined);
  const anonymous = viewHost(createHost(connection, { session: {
    enabled: false, user: null, subscribe: () => () => {}, lookupUser: async () => assert.fail(),
  } }));
  assert.equal(anonymous.host.desktop, undefined);
  assert.equal(await anonymous.host.session!.lookupUser("summer"), null);
  assert.equal(anonymous.host.session!.user, null);
});

test("只有根挂载得到接口，撤回注册与订阅，丢弃迟到查询和旧回调", async () => {
  let release = 0, opened = 0, sent = 0, calls = 0, notices = 0;
  let report!: (value: ObserverUser | null) => void;
  let app!: ObserverDesktopAppControl;
  const base = createHost(connection, {
    session: {
      enabled: true, user,
      subscribe(listener) { report = listener; return () => { release++; }; },
      lookupUser: async () => user,
    },
    desktop: {
      registerApp(value) { app = value; return () => { release++; }; },
      sendContext() { sent++; },
      openAssistant() { opened++; },
    },
  });
  const child = viewHost(base, false);
  assert.equal(child.host.desktop, undefined);
  assert.equal(child.host.session, undefined);
  const { host, dispose } = viewHost(base);
  const session = host.session!, desktop = host.desktop!;
  assert.equal(session.user, user);
  assert.ok(Object.isFrozen(desktop));
  const stop = session.subscribe(() => { notices++; });
  report(user);
  const item = { sourceApp: "demo", sourceTitle: "编辑器", label: "选区", text: "示例" };
  const unregister = desktop.registerApp({
    appId: "demo", title: "示例", actions: [], getState: () => ({ ready: true }),
    invoke() { calls++; return { ok: true, summary: "完成" }; },
  });
  assert.equal((await app.invoke("demo", {})).ok, true);
  desktop.openAssistant();
  desktop.sendContext(item);
  const pending = session.lookupUser("summer");
  dispose();
  stop();
  unregister();
  report(user);
  desktop.openAssistant();
  desktop.sendContext(item);
  assert.deepEqual(app.getState(), {});
  assert.equal((await app.invoke("demo", {})).ok, false);
  assert.equal(await pending, null);
  assert.equal(session.user, null);
  assert.equal(session.enabled, false);
  assert.deepEqual([release, opened, sent, calls, notices], [2, 1, 1, 1, 1]);
});
