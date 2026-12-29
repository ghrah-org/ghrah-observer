import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import demo, { application, minimumHost, optionalEntries } from "./demo.js";

const sample = JSON.parse(readFileSync(new URL("./publication.json", import.meta.url)));
assert.equal(sample.host, minimumHost);
assert.deepEqual(sample.desktop_applications.probe, application);
assert.equal(sample.configuration.observer_publication.descriptor.module, "demo.js");
const unavailable = () => assert.fail("不应调用宿主能力");
const host = {
  request: unavailable, upload: unavailable,
  connection: { url: "/events", connect: unavailable, disconnect: unavailable, subscribe: unavailable },
};
assert.equal(demo({ host }), "只读预览");
assert.equal(demo({ host: { ...host, hosting: true } }), "只读预览");
assert.equal(demo({ host: { ...host, quote: unavailable } }), "只读预览");
assert.equal(demo({ host: { ...host, hosting: true, quote: unavailable } }), "可引用选区");

// 类型导入会在编译后消失，运行时不能绕过宿主加载壳或 Vue。
for (const name of ["@ghrah/observer-web", "@ghrah/observer-web/host"]) {
  assert.throws(() => import.meta.resolve(name), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
}

assert.equal(optionalEntries(host).assistant, undefined);
assert.equal(optionalEntries({ ...host, session: { enabled: false, user: null } }).user, undefined);
let opened = 0;
const entries = optionalEntries({
  ...host, session: { enabled: true, user: { display_name: "测试用户" } },
  desktop: { openAssistant() { opened++; } },
});
assert.equal(entries.user, "测试用户");
entries.assistant();
assert.equal(opened, 1);
