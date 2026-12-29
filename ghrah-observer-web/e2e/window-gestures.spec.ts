// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

test.use({ viewport: { width: 1200, height: 800 } });

async function settings(page: Page, url: string) {
  await page.goto(url);
  await page.locator("#obs-dock").getByRole("button", { name: "桌面设置" }).click();
  const win = page.locator(".obs-window");
  await expect(win.locator(".obs-settings")).toBeVisible();
  return win;
}

test("八向缩放、贴靠预览、拖出还原、最大化和工作区变化", async ({ page, desktop }) => {
  const win = await settings(page, desktop);
  const box = async () => (await win.boundingBox())!;
  const drag = async (selector: string, x: number, y: number) => {
    await win.locator(selector).hover();
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 4 });
  };
  for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
    const before = await box();
    const selector = '[data-edge="' + edge + '"]';
    const r = (await win.locator(selector).boundingBox())!;
    await drag(selector, r.x + r.width / 2 + (edge.includes("e") ? 10 : edge.includes("w") ? -10 : 0),
      r.y + r.height / 2 + (edge.includes("s") ? 10 : edge.includes("n") ? -10 : 0));
    await page.mouse.up();
    expect(await box()).toEqual({
      x: before.x - (edge.includes("w") ? 10 : 0), y: before.y - (edge.includes("n") ? 10 : 0),
      width: before.width + (/[ew]/.test(edge) ? 10 : 0), height: before.height + (/[ns]/.test(edge) ? 10 : 0),
    });
  }
  const free = await box();
  await drag(".obs-title", 1, 355);
  const preview = page.locator(".obs-snap-preview");
  await expect(preview).toBeVisible();
  const target = await preview.boundingBox();
  await page.screenshot({ path: test.info().outputPath("snap-preview.png") });
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  expect(await box()).toEqual(target);
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(async () => (await box()).width).toBe(550);
  await drag(".obs-title", 540, 260);
  await page.mouse.up();
  expect(await box()).toMatchObject({ width: free.width, height: free.height });
  await drag(".obs-title", 1099, 45);
  await page.mouse.up();
  expect(await box()).toMatchObject({ x: 550, width: 550, height: 382 });
  await drag(".obs-title", 500, 10);
  await page.mouse.up();
  await expect(win).toHaveClass(/maximized/);
  await expect(win.locator(".obs-resize")).toHaveCount(0);
  await win.getByRole("button", { name: "还原" }).click();
  expect((await box()).width).toBe(free.width);
});

test("按住拖动即贴边，Esc 撤回预览与位置，不抢占窄屏", async ({ page, desktop }) => {
  const win = await settings(page, desktop);
  const before = (await win.boundingBox())!;
  const header = win.locator(".obs-title");
  await header.hover();
  await page.mouse.down();
  await page.mouse.move(before.width / 2 + 6, 270);
  expect((await win.boundingBox())!.x).toBe(0);
  await expect(page.locator(".obs-snap-preview")).toHaveCount(0);
  await page.mouse.move(5, 270);
  await expect(page.locator(".obs-snap-preview")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 300);
  await page.mouse.up();
  await expect(page.locator(".obs-snap-preview")).toHaveCount(0);
  expect(await win.boundingBox()).toEqual(before);
  await page.setViewportSize({ width: 540, height: 750 });
  await expect(win.locator(".obs-grip")).toBeHidden();
  await expect.poll(async () => (await win.boundingBox())?.width).toBe(540);
});

test("松手事件被拦截或捕获提前丢失时，保留最后的移动与缩放结果", async ({ page, desktop }) => {
  const win = await settings(page, desktop);
  const box = async () => (await win.boundingBox())!;
  await page.evaluate(() => {
    window.addEventListener("pointerup", event => event.stopPropagation(), true);
  });
  for (const selector of [".obs-title", '[data-edge="se"]']) {
    const before = await box();
    const handle = win.locator(selector);
    const pos = (await handle.boundingBox())!;
    await handle.hover();
    await page.mouse.down();
    await page.mouse.move(pos.x + pos.width / 2 + 70, pos.y + pos.height / 2 + 45, { steps: 8 });
    const during = await box();
    expect(during).not.toEqual(before);
    await page.mouse.up();
    await page.mouse.move(350, 280);
    expect(await box()).toEqual(during);
  }
});

test("意外丢失指针捕获不回滚，未松手也不误触发半屏", async ({ page, desktop }) => {
  const win = await settings(page, desktop);
  const header = win.locator(".obs-title");
  await header.hover();
  await page.mouse.down();
  await page.mouse.move(4, 300, { steps: 6 });
  const during = await win.boundingBox();
  await header.evaluate(el => el.releasePointerCapture(1));
  await page.mouse.move(8, 304);
  await page.mouse.up();
  await expect(page.locator(".obs-snap-preview")).toHaveCount(0);
  expect(await win.boundingBox()).toEqual(during);
});

test("从输入控件拖走焦点后仍能贴靠，常驻 Dock 与侧栏只占用实际尺寸", async ({ page, desktop }) => {
  const win = await settings(page, desktop);
  const dock = win.getByRole("checkbox", { name: "自动收起 Dock" });
  await dock.focus();
  await win.locator(".obs-title").hover();
  await page.mouse.down();
  await page.mouse.move(1199, 310, { steps: 4 });
  await expect(page.locator(".obs-snap-preview")).toBeVisible();
  await page.mouse.up();
  const stage = page.locator(".obs-stage");
  const rightHalf = async () => {
    const { width, height, x, y } = (await stage.boundingBox())!;
    const left = Math.floor(width / 2);
    await expect.poll(() => win.boundingBox()).toEqual({ x: x + left, y, width: width - left, height });
  };
  await rightHalf();
  await dock.uncheck();
  await expect.poll(async () => (await stage.boundingBox())!.height).toBeLessThan(764);
  await rightHalf();
  await stage.evaluate(node => node.style.setProperty("--obs-sidebar-width", "241px"));
  await expect(stage).toHaveCSS("width", "959px");
  await rightHalf();
  const before = await win.boundingBox();
  await win.getByRole("button", { name: "最大化" }).click();
  expect(await win.boundingBox()).toEqual(await stage.boundingBox());
  await win.getByRole("button", { name: "还原" }).click();
  expect(await win.boundingBox()).toEqual(before);
  await page.setViewportSize({ width: 810, height: 760 });
  await expect(win.locator(".obs-grip")).toBeHidden();
  await expect.poll(() => win.boundingBox()).toEqual(await stage.boundingBox());
  await page.setViewportSize({ width: 1200, height: 800 });
  await rightHalf();
});

test("拖动期间失焦、取消缩放或改变工作区时撤销草稿，继续操作不受影响", async ({ page, desktop }) => {
  const win = await settings(page, desktop);
  const before = await win.boundingBox();
  const preview = page.locator(".obs-snap-preview");
  await win.locator(".obs-title").hover();
  await page.mouse.down();
  await page.mouse.move(2, 320);
  await expect(preview).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  expect(await win.boundingBox()).toEqual(before);
  await win.locator(".obs-grip").hover();
  await page.mouse.down();
  await page.mouse.move(1180, 740);
  expect(await win.boundingBox()).not.toEqual(before);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await win.boundingBox()).toEqual(before);
  await win.locator(".obs-title").hover();
  await page.mouse.down();
  await page.mouse.move(2, 320);
  await expect(preview).toBeVisible();
  await page.setViewportSize({ width: 1190, height: 800 });
  await expect(preview).toHaveCount(0);
  await page.mouse.up();
  expect(await win.boundingBox()).toEqual(before);
  await win.locator(".obs-title").dblclick();
  await expect(win).toHaveClass(/maximized/);
  await win.locator(".obs-title").hover();
  await page.mouse.down();
  await page.mouse.move(750, 225, { steps: 5 });
  await page.mouse.up();
  await expect(win).not.toHaveClass(/maximized/);
  expect(await win.boundingBox()).toMatchObject({ width: before!.width, height: before!.height });
});
