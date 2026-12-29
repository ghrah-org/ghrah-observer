// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const background = (page: Page) => page.locator("img.obs-wallpaper");
const selected = (page: Page, name: string) => expect(button(page, name)).toHaveAttribute("aria-pressed", "true");
async function open(page: Page, url: string) {
  await page.goto(url);
  await page.locator("#obs-dock").getByRole("button", { name: url.includes("lang=en") ? "Desktop settings" : "桌面设置" }).click();
  await expect(page.locator(".wp-reset")).toBeEnabled();
}
test("内置壁纸离线切换，只按需读全图，重开恢复选择和独立的 Dock 偏好", async ({ page, desktop }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const urls: string[] = [];
  page.on("request", req => { if (req.url().startsWith("http")) urls.push(req.url()); });
  await page.goto(desktop);
  await expect(background(page)).toHaveAttribute("src", "/shell/wall-blue-mystic.webp");
  expect(new Set(urls.filter(url => url.endsWith(".webp"))).size).toBe(1);
  await page.locator("#obs-dock").getByRole("button", { name: "桌面设置" }).click();
  await selected(page, "蓝境");
  await page.screenshot({ path: test.info().outputPath("gallery.png") });
  const tiles = page.locator(".wp-grid button");
  await expect(tiles).toHaveCount(6);
  for (const tile of await tiles.all()) {
    const path = (await tile.locator("img").getAttribute("src"))!.replace("-small", "");
    await tile.press("Enter");
    await expect(tile).toHaveAttribute("aria-pressed", "true");
    await expect(background(page)).toHaveAttribute("src", path);
    await expect.poll(() => background(page).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(3840);
  }
  await page.getByText("壁纸来源").click();
  await expect(page.locator(".wp-sources")).toContainText("Clyde He");
  await page.getByRole("checkbox", { name: "紧凑 Dock" }).check();
  await button(page, "繁星").click();
  await selected(page, "繁星");
  await open(page, desktop);
  await selected(page, "繁星");
  await button(page, "恢复默认").click();
  await selected(page, "蓝境");
  await expect(page.getByRole("checkbox", { name: "紧凑 Dock" })).toBeChecked();
  expect(urls.filter(url => new URL(url).origin !== new URL(desktop).origin)).toEqual([]);
});

test("原有背景继续显示，未知选择安全回退", async ({ page, desktop }) => {
  await page.addInitScript(() => localStorage.setItem("observer:desktop-prefs:v1:anon", JSON.stringify({ scene: "night" })));
  await open(page, desktop);
  await selected(page, "月夜");
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const db = indexedDB.open("observer:wallpapers:v1:anon");
    db.onsuccess = () => {
      const tx = db.result.transaction("gallery", "readwrite");
      tx.objectStore("gallery").put({ version: 1, current: "missing", fits: {}, ids: [] }, "index");
      tx.oncomplete = () => { db.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }));
  await open(page, desktop);
  await selected(page, "蓝境");
  await expect(page.locator(".wp-library [role=alert]")).toContainText("无法加载");
});
