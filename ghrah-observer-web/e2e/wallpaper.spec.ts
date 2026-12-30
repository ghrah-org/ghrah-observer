// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const background = (page: Page) => page.locator("img.obs-wallpaper");
const file = (page: Page) => page.locator(".wp-library input[type=file]");
const selected = (page: Page, name: string) => expect(button(page, name)).toHaveAttribute("aria-pressed", "true");
async function open(page: Page, url: string) {
  await page.goto(url);
  await page.locator("#obs-dock").getByRole("button", { name: url.includes("lang=en") ? "Desktop settings" : "桌面设置" }).click();
  await expect(page.locator(".wp-reset")).toBeEnabled();
}
async function upload(page: Page, color: string, name = "image.png") {
  const content = await page.evaluate(color => {
    const canvas = document.createElement("canvas");
    canvas.width = 500;
    canvas.height = 850;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 500, 850);
    return canvas.toDataURL().split(",")[1];
  }, color);
  await file(page).setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from(content, "base64") });
  await expect(page.getByRole("dialog", { name: "预览壁纸" })).toBeVisible();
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

test("个人照片先预览，取消无副作用，重复复用，同名并存，按图恢复和移除", async ({ page, desktop }) => {
  await open(page, desktop);
  const sends: string[] = [];
  page.on("request", req => { if (req.method() !== "GET") sends.push(req.url()); });
  await upload(page, "teal");
  await button(page, "取消").click();
  await expect(page.locator(".wp-personal .wp-tile")).toHaveCount(0);
  await upload(page, "teal");
  await page.locator(".wp-dialog").getByText("完整显示").click();
  await button(page, "设为壁纸").click();
  await selected(page, "照片 1");
  await upload(page, "teal", "duplicate.png");
  await button(page, "设为壁纸").click();
  await expect(page.locator(".wp-dialog")).toHaveCount(0);
  await expect(page.locator(".wp-personal .wp-tile")).toHaveCount(1);
  await upload(page, "pink");
  await button(page, "设为壁纸").click();
  await selected(page, "照片 2");
  await expect(background(page)).toHaveCSS("object-fit", "cover");
  await button(page, "恢复默认").click();
  await selected(page, "蓝境");
  await button(page, "照片 1").click();
  await selected(page, "照片 1");
  await open(page, desktop);
  await selected(page, "照片 1");
  await expect(background(page)).toHaveCSS("object-fit", "contain");
  await expect(background(page)).toHaveAttribute("src", /^data:image\/jpeg/);
  for (const n of [2, 1]) {
    page.once("dialog", async dialog => { await dialog.accept(); });
    await button(page, "从图库移除照片 " + n).click();
    await expect(page.locator(".wp-personal .wp-tile")).toHaveCount(n - 1);
    await selected(page, n === 2 ? "照片 1" : "蓝境");
  }
  await open(page, desktop);
  await expect(page.locator(".wp-personal .wp-tile")).toHaveCount(0);
  expect(sends).toEqual([]);
});

test("图片损坏、空间不足均保留旧选择，缺图逐级回退", async ({ page, desktop }) => {
  await open(page, desktop);
  await button(page, "繁星").click();
  await selected(page, "繁星");
  await file(page).setInputFiles({ name: "test.jpg", mimeType: "image/jpeg", buffer: Buffer.from("<svg></svg>") });
  await expect(page.locator(".wp-library [role=alert]")).toContainText("静态");
  await upload(page, "teal");
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args) {
      if (args[1] === "readwrite") throw new DOMException("", "QuotaExceededError");
      return original.apply(this, args);
    };
  });
  await button(page, "设为壁纸").click();
  await expect(page.locator(".wp-dialog [role=alert]")).toContainText("可用空间");
  await button(page, "取消").click();
  await selected(page, "繁星");
  await page.route("**/wall-i-see-stars.webp", route => route.abort());
  await open(page, desktop);
  await selected(page, "蓝境");
  await page.route("**/wall-blue-mystic.webp", route => route.abort());
  await open(page, desktop);
  await selected(page, "晨雾");
  await page.unrouteAll();
  await open(page, desktop);
  await selected(page, "繁星");
});

test.describe("窄屏触控", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  test("双列图库、竖屏预览和英文宽屏", async ({ page, desktop }) => {
    await open(page, desktop);
    const grid = page.locator(".wp-grid");
    expect(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(2);
    await button(page, "海上清晨").tap();
    await selected(page, "海上清晨");
    await page.screenshot({ path: test.info().outputPath("mobile.png") });
    await upload(page, "teal");
    const preview = (await page.locator(".wp-dialog img").boundingBox())!;
    expect(preview.width / preview.height).toBeCloseTo(390 / 844, 2);
    await button(page, "取消").tap();
    await page.setViewportSize({ width: 2560, height: 1080 });
    await open(page, desktop + "?lang=en");
    await selected(page, "Morning at Sea");
    await page.screenshot({ path: test.info().outputPath("wide.png") });
  });
});

test("迟到的图片不覆盖后选的背景，存储被禁用时仅本页可用", async ({ page, desktop }) => {
  await page.addInitScript(() => Object.defineProperty(window, "indexedDB", {
    get() { throw Error("disabled"); },
  }));
  await open(page, desktop);
  await expect(button(page, "上传图片")).toBeDisabled();
  await expect(page.locator(".wp-library")).toContainText("仅在当前页面生效");
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route("**/wall-pink-house.webp", async route => {
    await promise;
    await route.continue();
  });
  const started = page.waitForRequest("**/wall-pink-house.webp");
  const finished = page.waitForResponse("**/wall-pink-house.webp");
  await button(page, "粉霞灯塔").click();
  await started;
  await button(page, "繁星").click();
  await selected(page, "繁星");
  resolve();
  await (await finished).finished();
  await page.evaluate(async () => {
    const img = new Image();
    img.src = "/shell/wall-pink-house.webp";
    await img.decode();
  });
  await selected(page, "繁星");
  await open(page, desktop);
  await selected(page, "蓝境");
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

test("静态 WebP 允许预览，Esc 取消后不留图库记录，跨窗口修改不覆盖", async ({ page, context, desktop }) => {
  await open(page, desktop);
  await file(page).setInputFiles("dist/wall-nature-mirror-small.webp");
  await expect(page.locator(".wp-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".wp-dialog")).toHaveCount(0);
  await expect(page.locator(".wp-personal .wp-tile")).toHaveCount(0);
  const other = await context.newPage();
  await open(other, desktop);
  await button(page, "繁星").click();
  await selected(page, "繁星");
  await button(other, "自然之镜").click();
  await expect(other.locator(".wp-library [role=alert]")).toContainText("重新打开");
  await open(other, desktop);
  await selected(other, "繁星");
  await other.close();
});
