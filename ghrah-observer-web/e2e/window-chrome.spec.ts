// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

test.use({ viewport: { width: 1200, height: 800 } });

const actions = (page: Page) => page.evaluate(() => Reflect.get(window, "actions"));

test("普通浏览器和未挂载的旧宿主沿用系统装饰", async ({ page, desktop }) => {
  await page.goto(desktop);
  const bar = page.locator(".obs-bar");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".obs-window-controls")).toHaveCount(0);
  await page.addInitScript(() => {
    Object.assign(window, { actions: [], __GHRAH_CHROME__: "custom", __TAURI_INTERNALS__: {
      async invoke(_: string, { action }: { action: string }) {
        Reflect.get(window, "actions").push(action);
        throw Error("unsupported");
      },
    } });
  });
  await page.reload();
  await expect.poll(() => actions(page)).toEqual(["attach"]);
  await bar.locator("strong").click();
  await expect(bar.locator(".obs-window-controls")).toHaveCount(0);
  expect(await actions(page)).toEqual(["attach"]);
});

test("挂载尚未完成时离开桌面，撤回后可重新挂载", async ({ page, desktop }) => {
  await page.addInitScript(() => {
    const actions: string[] = [];
    Object.assign(window, { actions, __GHRAH_CHROME__: "custom", __TAURI_INTERNALS__: {
      async invoke(_: string, { action }: { action: string }) {
        actions.push(action);
        if (actions.length === 1) await new Promise<void>(resolve => {
          window.addEventListener("ack", () => resolve(), { once: true });
        });
        return false;
      },
    } });
  });
  await page.goto(desktop);
  await expect.poll(() => actions(page)).toEqual(["attach"]);
  const controls = page.locator(".obs-window-controls");
  await expect(controls).toHaveCount(0);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("ack"));
  });
  await expect.poll(() => actions(page)).toEqual(["attach", "detach"]);
  await expect(controls).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(controls).toBeVisible();
  expect(await actions(page)).toEqual(["attach", "detach", "attach"]);
});

test("原生顶栏只在宿主响应后显示，按钮不触发拖动", async ({ page, desktop }) => {
  await page.addInitScript(() => {
    const actions: string[] = [];
    Object.assign(window, { actions, __GHRAH_CHROME__: "custom", __TAURI_INTERNALS__: {
      async invoke(command: string, { action }: { action: string }) {
        if (command !== "desktop_window") throw Error(command);
        actions.push(action);
        return action === "toggle" && actions.filter(a => a === "toggle").length % 2 === 1;
      },
    } });
  });
  await page.goto(desktop);
  const bar = page.locator(".obs-bar");
  await expect(bar.locator(".obs-window-controls")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("desktop-bar.png") });
  await bar.locator("strong").dblclick();
  await expect(bar.getByRole("button", { name: "桌面主窗口 · 还原" })).toBeVisible();
  await bar.getByRole("button", { name: "桌面主窗口 · 还原" }).click();
  await page.mouse.move(275, 16);
  await page.mouse.down();
  await page.mouse.move(300, 16, { steps: 5 });
  await page.mouse.up();
  await bar.getByRole("button", { name: "桌面主窗口 · 最大化" }).click();
  await expect(bar.getByRole("button", { name: "桌面主窗口 · 还原" })).toBeVisible();
  await bar.getByRole("button", { name: "桌面菜单" }).click();
  await bar.getByRole("button", { name: "桌面主窗口 · 最小化" }).click();
  await bar.getByRole("button", { name: "桌面主窗口 · 关闭窗口" }).click();
  expect(await actions(page)).toEqual(["attach", "toggle", "toggle", "drag", "toggle", "menu", "minimize", "close"]);
});
