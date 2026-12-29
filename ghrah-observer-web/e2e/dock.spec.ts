// SPDX-License-Identifier: Apache-2.0
import { expect, test as base } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { revealDock, root } from "./observer-runtime.ts";

// 使用独立后端的真实桌面设置，无需安装任何业务应用。
const test = base.extend<{ desktop: string }>({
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

test("浮出和收起不改变窗口尺寸，隐藏时底边可点击，拖动不唤出", async ({ page, desktop }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(desktop);
  const dock = page.locator("#obs-dock");
  const win = page.locator(".obs-window");
  const stage = page.locator(".obs-stage");
  const auto = page.getByRole("checkbox", { name: "自动收起 Dock" });
  await dock.getByRole("button", { name: "桌面设置" }).click();
  await expect(auto).toBeChecked();
  await page.mouse.move(100, 120);
  await expect(dock).toHaveCSS("opacity", "0");
  await expect(page.getByRole("navigation", { name: "Dock" })).toHaveCount(0);
  await win.locator(".obs-title strong").hover();
  await page.mouse.down();
  await page.mouse.move(683, 767);
  await page.waitForTimeout(200);
  await expect(dock).toHaveJSProperty("inert", true);
  await page.mouse.up();
  await win.getByRole("button", { name: "最大化" }).click();
  const full = { x: 0, y: 36, width: 1366, height: 732 };
  expect(await win.boundingBox()).toEqual(full);
  expect(await stage.boundingBox()).toEqual(full);
  await page.screenshot({ path: test.info().outputPath("hidden.png") });
  await page.mouse.move(683, 767);
  await page.mouse.move(683, 500);
  await page.waitForTimeout(200);
  await expect(dock).toHaveJSProperty("inert", true);
  expect(await win.evaluate(node => node.contains(document.elementFromPoint(683, 767)))).toBe(true);
  await revealDock(page);
  expect(await win.boundingBox()).toEqual(full);
  expect(await stage.boundingBox()).toEqual(full);
  await page.screenshot({ path: test.info().outputPath("floating.png") });
  await dock.getByRole("button", { name: "程序启动器" }).click();
  await page.mouse.move(10, 400);
  const launcher = page.locator("#obs-launcher");
  await expect(launcher.getByRole("textbox")).toBeFocused();
  const menu = (await launcher.boundingBox())!;
  expect(menu.y).toBeGreaterThan(36);
  expect(menu.y + menu.height).toBeLessThan((await dock.boundingBox())!.y);
  await page.waitForTimeout(400);
  await expect(dock).toHaveJSProperty("inert", false);
  const pin = launcher.getByRole("button", { name: "从 Dock 取消固定 Gui" });
  await pin.click();
  await expect(dock.getByRole("button", { name: "Gui" })).toHaveCount(0);
  await launcher.getByRole("button", { name: "固定到 Dock Gui" }).click();
  await expect(dock.getByRole("button", { name: "Gui" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dock.getByRole("button", { name: "程序启动器" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(win).toBeFocused();
  await expect(dock).toHaveCSS("opacity", "0");
  expect(await win.boundingBox()).toEqual(full);
  await win.getByRole("button", { name: "最小化" }).click();
  await expect(dock).toHaveCSS("opacity", "1");
  await dock.getByRole("button", { name: "桌面设置" }).click();
  await expect(win).toBeVisible();
  expect(await win.boundingBox()).toEqual(full);
});

test("键盘能唤出 Dock，常驻模式与紧凑设置刷新后保留", async ({ page, desktop }) => {
  await page.goto(desktop + "?lang=en");
  const dock = page.locator("#obs-dock");
  await dock.getByRole("button", { name: "Desktop settings" }).click();
  await page.mouse.move(100, 100);
  const button = page.getByRole("button", { name: "Show Dock" });
  await expect(button).toBeVisible();
  await button.press("Enter");
  await expect(dock.getByRole("button", { name: "Launcher" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.waitForTimeout(400);
  await expect(dock.getByRole("button", { name: "Gui" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".obs-window")).toBeFocused();
  await page.getByRole("checkbox", { name: "Automatically hide Dock" }).uncheck();
  await expect(dock).toHaveCSS("opacity", "1");
  const stage = page.locator(".obs-stage");
  const normal = (await stage.boundingBox())!;
  await page.getByRole("checkbox", { name: "Compact Dock" }).check();
  expect((await stage.boundingBox())!.height).toBeGreaterThan(normal.height);
  await expect(dock.locator(".obs-badge").first()).toHaveCSS("width", "34px");
  await page.reload();
  await dock.getByRole("button", { name: "Desktop settings" }).click();
  await page.mouse.move(100, 100);
  const auto = page.getByRole("checkbox", { name: "Automatically hide Dock" });
  await expect(auto).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Compact Dock" })).toBeChecked();
  await page.getByRole("button", { name: "Maximize" }).click();
  const win = (await page.locator(".obs-window").boundingBox())!;
  expect(win.y + win.height).toBeLessThan((await dock.boundingBox())!.y);
  await auto.check();
  await expect(button).toBeVisible();
  expect((await stage.boundingBox())!.height).toEqual(page.viewportSize()!.height - 36);
});

test.describe("窄屏触控", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  test("关掉快捷方式后仍能从顶栏打开 Dock 并恢复应用", async ({ page, desktop }) => {
    await page.goto(desktop);
    const dock = page.locator("#obs-dock");
    const settings = dock.getByRole("button", { name: "桌面设置" });
    await settings.tap();
    await page.getByRole("checkbox", { name: "显示桌面快捷方式" }).tap();
    await expect(page.locator(".obs-shortcuts")).toHaveCount(0);
    await expect(dock).toHaveCSS("transition-duration", "0s");
    await page.getByRole("checkbox", { name: "紧凑 Dock" }).tap();
    const show = page.getByRole("button", { name: "显示 Dock" });
    await show.tap();
    await page.waitForTimeout(400);
    await expect(dock).toHaveCSS("opacity", "1");
    await expect(dock.locator(".obs-badge").first()).toHaveCSS("width", "30px");
    await page.screenshot({ path: test.info().outputPath("touch.png") });
    await page.locator(".obs-settings h2").tap();
    await expect(show).toBeVisible();
    await show.tap();
    await settings.tap();
    await expect(page.locator(".obs-window")).toBeHidden();
    await settings.tap();
    await expect(page.locator(".obs-window")).toBeVisible();
    await expect(show).toBeVisible();
    expect(await page.locator(".obs-window").boundingBox()).toEqual({ x: 0, y: 36, width: 390, height: 808 });
  });
});
