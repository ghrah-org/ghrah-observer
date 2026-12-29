// SPDX-License-Identifier: Apache-2.0
import { test as base } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { root } from "./observer-runtime.ts";

// 使用独立后端的真实桌面设置，无需安装任何业务应用。
export const test = base.extend<{ desktop: string }>({
  desktop: async ({ page }, use) => {
    const child = spawn(join(root, ".venv/bin/python"), ["ghrah-observer-backend/tests/fixture_native.py"],
      { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
    const stopped = once(child, "exit");
    try {
      const lines = createInterface({ input: child.stdout });
      const [url] = await Promise.race([once(lines, "line"), stopped.then(() => { throw Error("测试服务提前结束"); })]);
      await use(url);
    } finally {
      await page.close();
      child.stdin.end();
      await stopped;
    }
  },
});
