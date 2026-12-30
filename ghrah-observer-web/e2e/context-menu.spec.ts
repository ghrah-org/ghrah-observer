// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0
import { expect, type Locator } from "@playwright/test";
import { test } from "./desktop-fixture.ts";
import { revealDock } from "./observer-runtime.ts";

const right = { button: "right" } as const;

function prevented(target: Locator) {
  return target.evaluate(node => !node.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, button: 2,
  })));
}

test("桌面边缘的菜单可用键盘操作，开关与桌面设置共用偏好", async ({ page, desktop }) => {
  await page.setViewportSize({ width: 390, height: 660 });
  await page.goto(desktop);
  const menu = page.getByRole("menu");
  await expect(page.locator(".obs-shortcuts")).toBeVisible();
  await page.mouse.click(388, 658, right);
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(660);
  await expect(menu.getByRole("menuitem", { name: "桌面设置" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const show = menu.getByRole("menuitemcheckbox", { name: "显示桌面快捷方式" });
  await expect(show).toBeFocused();
  await expect(show).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(page.locator(".obs-shortcuts")).toHaveCount(0);
  await expect(menu).toHaveCount(0);
  await page.mouse.click(175, 160, right);
  await expect(show).not.toBeChecked();
  await menu.getByRole("menuitem", { name: "桌面设置" }).click();
  await expect(page.getByRole("checkbox", { name: "显示桌面快捷方式" })).not.toBeChecked();
});

test("Dock 和快捷方式共享固定与窗口状态，右键不会触发左键动作", async ({ page, desktop }) => {
  await page.goto(desktop + "?lang=en");
  const dock = page.locator("#obs-dock");
  const gui = dock.getByRole("button", { name: "Gui" });
  const settings = dock.getByRole("button", { name: "Desktop settings" });
  const menu = page.getByRole("menu");
  await gui.click(right);
  await expect(menu.getByRole("menuitem", { name: "Launch app" })).toBeVisible();
  await menu.getByText("Unpin from Dock").click();
  await expect(gui).toHaveCount(0);
  await page.locator(".obs-shortcuts").getByText("Gui").click(right);
  await menu.getByText("Pin to Dock").click();
  await expect(gui).toBeVisible();
  await settings.focus();
  await settings.press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
  await expect(page.locator(".obs-window")).toHaveCount(0);
  await settings.click(right);
  await menu.getByText("Launch app").click();
  const win = page.locator(".obs-window");
  await expect(win).toBeVisible();
  const id = await win.getAttribute("data-window");
  await revealDock(page);
  await settings.click(right);
  const popup = (await menu.boundingBox())!;
  expect(popup.y + popup.height).toBeLessThan((await dock.boundingBox())!.y);
  await menu.hover();
  await expect(win).toBeVisible();
  await menu.getByText("Minimize").click();
  await expect(win).toBeHidden();
  await settings.click(right);
  await menu.getByText("Show window").click();
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-window", id!);
});

test("桌面拦截原生导航，保留编辑、选区复制和应用自己的菜单", async ({ page, desktop }) => {
  await page.goto(desktop);
  const dock = page.locator("#obs-dock");
  await dock.getByRole("button", { name: "程序启动器" }).click();
  const input = page.getByRole("textbox");
  await input.fill("草稿");
  expect(await prevented(input)).toBe(false);
  await expect(input).toHaveValue("草稿");
  expect(await input.evaluate(node => ["F5", "ctrl", "meta"].map(key =>
    !node.dispatchEvent(new KeyboardEvent("keydown", {
      key: key === "F5" ? key : "R", ctrlKey: key === "ctrl", metaKey: key === "meta",
      shiftKey: true, bubbles: true, cancelable: true,
    }))))).toEqual([true, true, true]);
  await page.mouse.click(160, 100, right);
  await expect(page.locator("#obs-launcher")).toHaveCount(0);
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await page.mouse.click(120, 60);
  await expect(menu).toHaveCount(0);
  expect(await prevented(page.locator(".obs-bar"))).toBe(true);
  await dock.getByRole("button", { name: "桌面设置" }).click();
  const win = page.locator(".obs-window");
  await expect(win).toBeVisible();
  expect(await prevented(win.locator(".obs-title"))).toBe(true);
  await win.getByRole("checkbox", { name: "便签" }).check();
  expect(await prevented(page.locator(".obs-widgets textarea"))).toBe(false);
  const text = win.locator(".obs-settings h2").first();
  await text.scrollIntoViewIfNeeded();
  expect(await text.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const rect = range.getBoundingClientRect();
    return node.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: rect.left + 2, clientY: rect.top + 2,
    }));
  })).toBe(true);
  expect(await prevented(win.locator(".obs-title"))).toBe(true);
  await text.evaluate(node => node.addEventListener("contextmenu", e => {
    if (!e.defaultPrevented) node.setAttribute("data-handled", "true");
    e.preventDefault();
  }));
  expect(await prevented(text)).toBe(true);
  await expect(text).toHaveAttribute("data-handled", "true");
  await expect(menu).toHaveCount(0);
});
