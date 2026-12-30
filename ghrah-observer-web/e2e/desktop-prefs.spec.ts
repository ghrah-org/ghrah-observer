// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dock = (page: Page) => page.locator("#obs-dock");
const checkbox = (page: Page, name: string) => page.getByRole("checkbox", { name });
async function settings(page: Page, url: string) {
  await page.goto(url);
  await dock(page).getByRole("button", { name: "桌面设置" }).click();
  await expect(page.locator(".obs-settings")).toBeVisible();
}

test("关闭原标签再打开，桌面习惯和固定状态都能恢复", async ({ page, context, desktop }) => {
  await settings(page, desktop);
  await checkbox(page, "自动收起 Dock").uncheck();
  await checkbox(page, "紧凑 Dock").check();
  await checkbox(page, "显示桌面快捷方式").uncheck();
  await button(page, "月夜").click();
  await button(page, "程序启动器").click();
  await button(page, "从 Dock 取消固定 Gui").click();
  await expect(dock(page).getByRole("button", { name: "Gui" })).toHaveCount(0);
  await page.close();
  const next = await context.newPage();
  await settings(next, desktop);
  await expect(checkbox(next, "自动收起 Dock")).not.toBeChecked();
  await expect(checkbox(next, "紧凑 Dock")).toBeChecked();
  await expect(next.locator(".obs-shortcuts")).toHaveCount(0);
  await expect(button(next, "月夜")).toHaveAttribute("aria-pressed", "true");
  await expect(dock(next).getByRole("button", { name: "Gui" })).toHaveCount(0);
  await next.screenshot({ path: test.info().outputPath("reopened.png") });
  await button(next, "程序启动器").click();
  await button(next, "固定到 Dock Gui").click();
  await next.reload();
  await expect(dock(next).getByRole("button", { name: "Gui" })).toBeVisible();
  await next.close();
});

test("旧 Dock 配置只在缺项时迁移，运行中的应用临时出现不改变固定状态", async ({ page, desktop }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("observer.dock.autoHide", "false");
    sessionStorage.setItem("observer.dock.compact", "true");
  });
  await settings(page, desktop);
  await expect(checkbox(page, "紧凑 Dock")).toBeChecked();
  await expect(checkbox(page, "自动收起 Dock")).not.toBeChecked();
  await checkbox(page, "紧凑 Dock").uncheck();
  await button(page, "程序启动器").click();
  await button(page, "从 Dock 取消固定 桌面设置").click();
  await page.keyboard.press("Escape");
  await expect(dock(page).getByRole("button", { name: "桌面设置" })).toBeVisible();
  await page.reload();
  await expect(dock(page).getByRole("button", { name: "Gui" })).toBeVisible();
  await expect(dock(page).getByRole("button", { name: "桌面设置" })).toHaveCount(0);
  await button(page, "程序启动器").click();
  await page.locator("#obs-launcher").getByRole("button", { name: "桌面设置", exact: true }).click();
  await expect(checkbox(page, "紧凑 Dock")).not.toBeChecked();
});

test("存储被禁用时仍可切换背景、隐藏快捷方式和使用 Dock", async ({ page, desktop }) => {
  await page.addInitScript(() => {
    for (const name of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, name, { get() { throw Error("disabled"); } });
    }
  });
  await settings(page, desktop);
  await expect(page.locator(".obs-settings [role=status]")).toContainText("仅在当前页面生效");
  await button(page, "暮霞").click();
  await expect(button(page, "暮霞")).toHaveAttribute("aria-pressed", "true");
  await checkbox(page, "显示桌面快捷方式").uncheck();
  await checkbox(page, "自动收起 Dock").uncheck();
  await expect(dock(page)).toHaveCSS("opacity", "1");
  await expect(page.locator(".obs-shortcuts")).toHaveCount(0);
});

test("原生偏好读取无响应时照常启动，不从浏览器取其他实例的值", async ({ page, desktop }) => {
  await page.addInitScript(() => {
    localStorage.setItem("observer:desktop-prefs:v1:anon", JSON.stringify({ compact: true }));
    Object.assign(window, {
      __GHRAH_DESKTOP_PREFS__: 1,
      __TAURI_INTERNALS__: { invoke: () => new Promise(() => {}) },
    });
  });
  await settings(page, desktop);
  await expect(checkbox(page, "紧凑 Dock")).not.toBeChecked();
  await expect(page.locator(".obs-settings [role=status]")).toContainText("仅在当前页面生效");
});
