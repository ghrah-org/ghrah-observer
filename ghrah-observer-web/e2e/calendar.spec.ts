// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

test.use({ viewport: { width: 1366, height: 768 } });
const calendar = (page: Page) => page.locator(".obs-calendar");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const toggle = (page: Page) => page.getByRole("checkbox", { name: "月历" });
const rect = async (page: Page) => (await calendar(page).boundingBox())!;
async function settings(page: Page) {
  await page.locator("#obs-dock").getByRole("button", { name: "桌面设置" }).click();
  await expect(toggle(page)).toBeAttached();
}
async function close(page: Page) {
  await button(page, "关闭窗口").click();
  await expect(page.locator(".obs-settings:visible")).toHaveCount(0);
}
async function enable(page: Page, desktop: string) {
  await page.goto(desktop);
  await settings(page);
  await expect(toggle(page)).not.toBeChecked();
  await toggle(page).check();
  await close(page);
  await expect(calendar(page)).toBeVisible();
}
async function drag(page: Page, selector: string, dx: number, dy: number, release = true) {
  const r = (await calendar(page).locator(selector).boundingBox())!;
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  if (release) await page.mouse.up();
}

test("月历按需显示，拖动和两侧缩放后重开，隐藏不会丢布局", async ({ page, desktop }) => {
  await enable(page, desktop);
  const before = await rect(page);
  await page.screenshot({ path: test.info().outputPath("desktop.png") });
  await drag(page, ".sw", -40, 30);
  const enlarged = { ...before, x: before.x - 40, width: before.width + 40, height: before.height + 30 };
  await expect.poll(() => rect(page)).toEqual(enlarged);
  await drag(page, ".cal-move", -270, 115);
  await drag(page, ".se", 36, 12);
  const moved = { x: enlarged.x - 270, y: enlarged.y + 115, width: enlarged.width + 36, height: enlarged.height + 12 };
  await expect.poll(() => rect(page)).toEqual(moved);
  await page.reload();
  await expect(calendar(page)).toBeVisible();
  await expect.poll(() => rect(page)).toEqual(moved);
  await settings(page);
  await toggle(page).uncheck();
  await expect(calendar(page)).toHaveCount(0);
  await page.reload();
  await settings(page);
  await expect(toggle(page)).not.toBeChecked();
  await toggle(page).check();
  await toggle(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("settings.png") });
  await close(page);
  await expect.poll(() => rect(page)).toEqual(moved);
  await page.screenshot({ path: test.info().outputPath("moved.png") });
});

test("更换月份与今天，闰日、跨年和六周能完整显示", async ({ page, desktop }) => {
  await page.clock.setFixedTime(new Date(2028, 1, 29, 12));
  await enable(page, desktop);
  const dates = calendar(page).locator(".cal-month span");
  await expect(dates).toHaveCount(29);
  await expect(calendar(page).locator('[aria-current="date"]')).toHaveText("29");
  await button(page, "上个月").click();
  await expect(dates).toHaveCount(31);
  await expect(calendar(page).locator(".cal-move")).toContainText("2028年1月");
  await button(page, "上个月").click();
  await expect(calendar(page).locator(".cal-move")).toContainText("2027年12月");
  await button(page, "下个月").click();
  await expect(calendar(page).locator('[aria-current="date"]')).toHaveCount(0);
  await drag(page, ".sw", 60, -44);
  await expect.poll(async () => (await rect(page)).width).toBe(204);
  await expect(dates.last()).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("minimum.png") });
  await button(page, "今天").click();
  await expect(calendar(page).locator('[aria-current="date"]')).toHaveText("29");
});

test("键盘调整，恢复位置和尺寸相互独立，切换月份不受影响", async ({ page, desktop }) => {
  await enable(page, desktop);
  const before = await rect(page);
  await button(page, "下个月").click();
  const heading = await page.locator(".cal-move").textContent();
  await page.locator(".cal-move").press("Shift+ArrowLeft");
  await page.locator(".cal-move").press("ArrowDown");
  await page.locator(".cal-resize.se").press("ArrowRight");
  await page.locator(".cal-resize.se").press("ArrowDown");
  const moved = { x: before.x - 32, y: before.y + 16, width: before.width + 16, height: before.height + 16 };
  await expect.poll(() => rect(page)).toEqual(moved);
  await settings(page);
  await button(page, "恢复位置").click();
  await expect.poll(() => rect(page)).toEqual({ ...moved, x: before.x - 16, y: before.y });
  await button(page, "恢复尺寸").click();
  await close(page);
  await expect.poll(() => rect(page)).toEqual(before);
  await expect(page.locator(".cal-move")).toHaveText(heading!);
  await page.reload();
  await expect(calendar(page)).toBeVisible();
  await expect.poll(() => rect(page)).toEqual(before);
});

test("取消拖动、失焦或工作区变化时撤回草稿，侧栏与窄屏不覆盖原布局", async ({ page, desktop }) => {
  await enable(page, desktop);
  const initial = await rect(page);
  for (const key of ["Escape", "blur", "resize"]) {
    await drag(page, ".sw", -63, 45, false);
    await expect.poll(async () => (await rect(page)).width).toBe(initial.width + 63);
    if (key === "Escape") await page.keyboard.press(key);
    if (key === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    if (key === "resize") await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".obs-calendar.dragging")).toHaveCount(0);
    await page.mouse.up();
    if (key === "resize") {
      await expect.poll(async () => (await rect(page)).width).toBeLessThan(initial.width);
      await page.screenshot({ path: test.info().outputPath("mobile.png") });
      await page.setViewportSize({ width: 1366, height: 768 });
    }
    await expect.poll(() => rect(page)).toEqual(initial);
  }
  await page.locator(".obs-desktop").evaluate(el => (el as HTMLElement).style.setProperty("--obs-sidebar-width", "321px"));
  await expect.poll(async () => (await rect(page)).x).toBe(initial.x - 321);
  await page.reload();
  await expect(calendar(page)).toBeVisible();
  await expect.poll(() => rect(page)).toEqual(initial);
});

test("月历避让快捷方式和常驻或浮动 Dock，窗口始终在前面", async ({ page, desktop }) => {
  await enable(page, desktop);
  await drag(page, ".cal-move", -1080, 490);
  const checkBounds = async () => {
    const r = await rect(page);
    const icons = (await page.locator(".obs-shortcuts").boundingBox())!;
    const shelf = (await page.locator(".obs-shelf").boundingBox())!;
    expect(r.x).toBeGreaterThan(icons.x + icons.width);
    expect(r.y + r.height).toBeLessThanOrEqual(shelf.y);
  };
  await checkBounds();
  await settings(page);
  await page.getByRole("checkbox", { name: "自动收起 Dock" }).uncheck();
  await page.getByRole("checkbox", { name: "紧凑 Dock" }).check();
  await close(page);
  await checkBounds();
  await settings(page);
  await button(page, "最大化").click();
  await expect.poll(() => calendar(page).evaluate(node => {
    const r = node.getBoundingClientRect();
    return !!document.elementFromPoint(r.left + 20, r.top + 20)?.closest(".obs-window");
  })).toBe(true);
});

test.describe("触控", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("在窄屏用触控移位、调高后再次打开", async ({ page, desktop }) => {
    await enable(page, desktop);
    const before = await rect(page);
    const session = await page.context().newCDPSession(page);
    async function swipe(selector: string, dy: number) {
      const bounds = (await page.locator(selector).boundingBox())!;
      const x = Math.floor(bounds.x + bounds.width / 2), y = Math.floor(bounds.y + bounds.height / 2);
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + dy }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await swipe(".cal-move", 105);
    await expect.poll(async () => (await rect(page)).y).toBe(before.y + 105);
    await swipe(".cal-resize.se", 65);
    await expect.poll(async () => (await rect(page)).height).toBe(before.height + 65);
    await page.reload();
    await expect(calendar(page)).toBeVisible();
    await expect.poll(() => rect(page)).toEqual({ ...before, y: before.y + 105, height: before.height + 65 });
  });
});

test("存储受限仍能使用月历，有明确提示", async ({ page, desktop }) => {
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", {
    get() { throw Error("disabled"); },
  }));
  await enable(page, desktop);
  await drag(page, ".cal-move", -60, 80);
  await settings(page);
  await expect(page.locator(".obs-settings [role=status]")).toContainText("仅在当前页面生效");
  await page.reload();
  await settings(page);
  await expect(toggle(page)).not.toBeChecked();
});

test("英文长月份和损坏的布局字段能在窄屏恢复", async ({ page, desktop }) => {
  await page.clock.setFixedTime(new Date(2026, 8, 17, 12));
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => localStorage.setItem("observer:desktop-prefs:v1:anon", JSON.stringify({
    calendarVisible: true, calendarLayout: { x: 7, y: -4, width: "bad", height: 1 },
  })));
  await page.goto(desktop + "?lang=en");
  await expect(calendar(page)).toBeVisible();
  await expect(page.locator(".cal-move")).toContainText("September 2026");
  await button(page, "Next month").click();
  await button(page, "Today").click();
  await expect(page.locator(".cal-move")).toContainText("September 2026");
  await page.screenshot({ path: test.info().outputPath("narrow-en.png") });
  const r = await rect(page);
  expect(r.x + r.width).toBeLessThanOrEqual(320);
  expect(r.height).toBe(220);
  expect(await page.locator(".cal-move").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
