// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

test.use({ viewport: { width: 1366, height: 768 } });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const toggle = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
const note = (page: Page) => page.getByRole("textbox", { name: "便签" });
const timer = (page: Page) => page.getByRole("timer");
const text = "下午三点前整理会议记录\n确认演示环境和参会名单";
const key = "observer:desktop-prefs:v1:anon:widgets";

async function settings(page: Page) {
  await page.locator("#obs-dock").getByRole("button", { name: "桌面设置" }).click();
  await expect(toggle(page, "便签")).toBeAttached();
}
async function close(page: Page) {
  await button(page, "关闭窗口").click();
  await expect(page.locator(".obs-settings:visible")).toHaveCount(0);
}
async function enable(page: Page, desktop: string, calendar = false) {
  await page.goto(desktop);
  await settings(page);
  if (calendar) await toggle(page, "月历").check();
  for (const name of ["专注计时", "便签"]) {
    await expect(toggle(page, name)).not.toBeChecked();
    await toggle(page, name).check();
  }
  await close(page);
  await expect(timer(page)).toHaveText("25:00");
}
async function rect(page: Page, id: string) {
  return (await page.locator(".obs-" + id).boundingBox())!;
}

test("运行中隐藏、恢复布局和重开都不丢便签或计时，暂停时不走时", async ({ page, desktop }) => {
  await page.clock.install({ time: new Date(2026, 11, 29, 15, 0) });
  await enable(page, desktop, true);
  await note(page).fill(text);
  await button(page, "开始").click();
  await page.clock.fastForward(69000);
  await expect(timer(page)).toHaveText(/^23:(4[5-9]|5[01])$/);
  await page.screenshot({ path: test.info().outputPath("widgets.png") });
  await settings(page);
  for (const name of ["专注计时", "便签"]) {
    await button(page, "恢复" + name + "尺寸").click();
    await button(page, "恢复" + name + "位置").click();
    await toggle(page, name).uncheck();
  }
  await close(page);
  await expect(timer(page)).toHaveCount(0);
  await page.clock.fastForward(60000);
  await page.reload();
  await settings(page);
  await toggle(page, "专注计时").check();
  await toggle(page, "便签").check();
  await toggle(page, "专注计时").scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("settings.png") });
  await close(page);
  await expect(note(page)).toHaveValue(text);
  await expect(timer(page)).toHaveText(/^22:[45]\d$/);
  await button(page, "暂停").click();
  const paused = await timer(page).innerText();
  await page.clock.fastForward(1800000);
  await page.reload();
  await expect(timer(page)).toHaveText(paused);
  await button(page, "继续").click();
  await page.clock.fastForward(1800000);
  await expect(timer(page)).toHaveText("00:00");
  await expect(page.getByText("专注完成")).toBeVisible();
  await button(page, "再来一次").click();
  await button(page, "重置计时").click();
  await expect(timer(page)).toHaveText("25:00");
  await expect(note(page)).toHaveValue(text);
});

test("各自移动、缩放与恢复，便签选区和键盘输入不拖动卡片", async ({ page, desktop }) => {
  await enable(page, desktop, true);
  await note(page).fill(text);
  const original = await rect(page, "note");
  await note(page).press("ArrowLeft");
  await note(page).press("Shift+ArrowUp");
  expect(await rect(page, "note")).toEqual(original);
  const focus = await rect(page, "focus");
  await page.locator(".obs-focus header").press("Shift+ArrowLeft");
  await page.locator(".obs-focus .se").press("ArrowRight");
  await expect.poll(() => rect(page, "focus")).toEqual({ ...focus, x: focus.x - 32, width: focus.width + 16 });
  const move = (await page.locator(".obs-note header").boundingBox())!;
  await page.mouse.move(move.x + 45, move.y + 20);
  await page.mouse.down();
  await page.mouse.move(move.x - 275, move.y - 115, { steps: 4 });
  await page.mouse.up();
  await page.locator(".obs-note .se").press("Shift+ArrowRight");
  const moved = { ...original, x: original.x - 320, y: original.y - 135, width: original.width + 32 };
  await expect.poll(() => rect(page, "note")).toEqual(moved);
  await page.reload();
  await expect(note(page)).toHaveValue(text);
  await expect.poll(() => rect(page, "note")).toEqual(moved);
  await settings(page);
  await button(page, "恢复专注计时位置").click();
  await button(page, "恢复专注计时尺寸").click();
  await close(page);
  await expect.poll(() => rect(page, "note")).toEqual(moved);
  await expect.poll(() => rect(page, "focus")).toEqual(focus);
  await note(page).fill("");
  await page.reload();
  await expect(note(page)).toHaveValue("");
});

test("窄屏默认排布不重叠，单独关闭月历后专注与便签仍可用", async ({ page, desktop }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enable(page, desktop, true);
  await note(page).fill(text);
  await button(page, "开始").click();
  const a = await rect(page, "calendar"), b = await rect(page, "focus"), c = await rect(page, "note");
  expect(a.y + a.height).toBeLessThan(b.y);
  expect(b.y + b.height).toBeLessThan(c.y);
  expect(c.y + c.height).toBeLessThan((await page.locator(".obs-shelf").boundingBox())!.y);
  await page.screenshot({ path: test.info().outputPath("narrow.png") });
  await settings(page);
  await toggle(page, "月历").uncheck();
  await close(page);
  await expect(button(page, "暂停")).toBeVisible();
  await expect(note(page)).toHaveValue(text);
});

test("写入失败提示并保留草稿，恢复后重新输入可以保存", async ({ page, desktop }) => {
  await enable(page, desktop);
  await page.evaluate(k => {
    const store = Storage.prototype.setItem;
    Storage.prototype.setItem = function(name, value) {
      if (name === k && value.includes("失败")) throw new DOMException("full", "QuotaExceededError");
      store.call(this, name, value);
    };
  }, key);
  await note(page).fill("失败");
  await expect(page.locator(".obs-note [role=alert]")).toHaveText("未保存");
  await expect(note(page)).toHaveValue("失败");
  await note(page).fill("重试成功");
  await expect(page.locator(".obs-note [role=alert]")).toHaveCount(0);
  await page.reload();
  await expect(note(page)).toHaveValue("重试成功");
  expect(await page.evaluate(() => localStorage.getItem("observer:desktop-prefs:v1:anon") ?? "")).not.toContain("重试成功");
});

test.describe("触摸屏", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("触控计时和便签缩放，取消手势后仍可编辑 4000 字符", async ({ page, desktop }) => {
    await enable(page, desktop);
    await button(page, "开始").tap();
    await note(page).fill("夏".repeat(4001));
    await expect(note(page)).toHaveValue("夏".repeat(4000));
    const session = await page.context().newCDPSession(page);
    const before = await rect(page, "note");
    const x = Math.floor(before.x + before.width - 10), y = Math.floor(before.y + before.height - 10);
    for (const type of ["touchCancel", "touchEnd"] as const) {
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 60 }] });
      await session.send("Input.dispatchTouchEvent", { type, touchPoints: [] });
      await expect.poll(async () => (await rect(page, "note")).height).toBe(before.height + (type === "touchEnd" ? 60 : 0));
    }
    await page.reload();
    await expect(note(page)).toHaveValue("夏".repeat(4000));
    await expect(button(page, "暂停")).toBeVisible();
  });
});

test("英文小尺寸与已完成计时恢复，按钮可触达", async ({ page, desktop }) => {
  await page.addInitScript(k => localStorage.setItem(k, JSON.stringify({
    focusVisible: true, noteVisible: true, focusTimer: { until: 1, remaining: 0 },
    focusLayout: { width: 192, height: 104, auto: true },
  })), key);
  await page.goto(desktop + "?lang=en");
  await expect(page.getByText("Focus complete")).toBeVisible();
  await expect(timer(page)).toHaveText("00:00");
  await page.screenshot({ path: test.info().outputPath("en.png") });
  const row = page.locator(".focus-controls");
  expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button(page, "Start again").click();
  await expect(button(page, "Pause")).toBeVisible();
});
