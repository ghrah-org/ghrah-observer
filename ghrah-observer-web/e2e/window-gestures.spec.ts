// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test.use({ viewport: { width: 1200, height: 800 } });

async function desktop(page: Page) {
  const data = JSON.parse(readFileSync("../contracts/observer/desktop-v1.json", "utf8"));
  delete data.receipt;
  data.directory.nodes = [];
  data.applications = [];
  data.apps[0].entry = "@preferences";
  for (const surface of data.surfaces) surface.publication = "@preferences";
  data.surfaces[0].role = "single-window/v1";
  data.slots[1].slot = "content";
  await page.routeWebSocket("**/*", socket => socket.send(JSON.stringify(data)));
  await page.route("http://localhost/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/desktop") return route.fulfill({ path: "dist/index.html" });
    if (path === "/shell/theme.css") return route.fulfill({ body: "", contentType: "text/css" });
    if (path.startsWith("/shell/")) return route.fulfill({ path: join("dist", path.slice(7)) });
    return route.fulfill({ status: 404 });
  });
  await page.goto("http://localhost/desktop");
  await expect(page.locator(".obs-settings")).toBeVisible({ timeout: 3000 });
  return page.locator(".obs-window");
}

test("八向缩放、贴靠预览、拖出还原、最大化和工作区变化", async ({ page }) => {
  const win = await desktop(page);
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
  expect(await box()).toMatchObject({ x: 550, width: 550, height: 338 });
  await drag(".obs-title", 500, 10);
  await page.mouse.up();
  await expect(win).toHaveClass(/maximized/);
  await expect(win.locator(".obs-resize")).toHaveCount(0);
  await win.getByRole("button", { name: "还原" }).click();
  expect((await box()).width).toBe(free.width);
  await expect(page.locator(".obs-window-controls")).toHaveCount(0);
});

test("原生顶栏只在宿主响应后显示，按钮不触发拖动", async ({ page }) => {
  await page.addInitScript(() => {
    const actions: string[] = [];
    Object.assign(window, { actions, __GHRAH_CHROME__: "custom", __TAURI_INTERNALS__: {
      async invoke(command: string, { action }: { action: string }) {
        if (command !== "desktop_window") throw Error(command);
        actions.push(action);
        return action === "toggle";
      },
    } });
  });
  await desktop(page);
  const bar = page.locator(".obs-bar");
  await expect(bar.locator(".obs-window-controls")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("desktop-bar.png") });
  await bar.locator("strong").click();
  await bar.getByRole("button", { name: "桌面主窗口 · 最大化" }).click();
  await expect(bar.getByRole("button", { name: "桌面主窗口 · 还原" })).toBeVisible();
  await bar.getByRole("button", { name: "桌面菜单" }).click();
  await bar.getByRole("button", { name: "桌面主窗口 · 最小化" }).click();
  await bar.getByRole("button", { name: "桌面主窗口 · 关闭窗口" }).click();
  expect(await page.evaluate(() => Reflect.get(window, "actions"))).toEqual(["attach", "drag", "toggle", "menu", "minimize", "close"]);
});

test("按住拖动即贴边，Esc 撤回预览与位置，不抢占窄屏", async ({ page }) => {
  const win = await desktop(page);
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
  expect((await win.boundingBox())!.width).toBe(540);
});

test("松手事件被拦截或捕获提前丢失时，保留最后的移动与缩放结果", async ({ page }) => {
  const win = await desktop(page);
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

test("意外丢失指针捕获不回滚，未松手也不误触发半屏", async ({ page }) => {
  const win = await desktop(page);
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

test("刷新后保留 Dock、桌面快捷方式和启动器固定状态", async ({ page }) => {
  await desktop(page);
  const options = page.locator(".obs-settings input[type=checkbox]");
  const launcher = page.locator('[aria-controls="obs-launcher"]');
  const pin = page.locator(".obs-pin").first();
  await options.nth(0).check();
  await options.nth(1).uncheck();
  await launcher.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await pin.click();
  await page.reload();
  await expect(page.locator(".obs-desktop")).toHaveClass(/compact/);
  await expect(options.nth(1)).not.toBeChecked();
  await expect(page.locator(".obs-shortcuts")).toHaveCount(0);
  await launcher.click();
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await pin.click();
  await page.reload();
  await launcher.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
});

test("存储被禁用时仍可调整桌面并提示保存失败", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Disabled", "SecurityError"); },
    });
  });
  await desktop(page);
  await page.locator(".obs-settings input").first().check();
  await expect(page.locator(".obs-desktop")).toHaveClass(/compact/);
  await expect(page.locator(".obs-settings small")).toHaveText(/无法保存|Unable to save/);
});

test("同一账号的两个页面先后修改不同偏好时均保留", async ({ page, context }) => {
  const other = await context.newPage();
  await desktop(page);
  await desktop(other);
  await page.locator(".obs-settings input").first().check();
  await other.locator(".obs-settings input").nth(1).uncheck();
  await page.reload();
  await expect(page.locator(".obs-settings input").first()).toBeChecked();
  await expect(page.locator(".obs-settings input").nth(1)).not.toBeChecked();
});

test("切换壁纸、操作三个小组件并刷新恢复", async ({ page }) => {
  await desktop(page);
  const scenes = page.locator(".obs-scenes button");
  await expect(scenes).toHaveCount(6);
  for (const i of [4, 5, 3]) {
    await scenes.nth(i).click();
    await expect(scenes.nth(i)).toHaveAttribute("aria-pressed", "true");
  }
  const widgets = page.locator(".obs-widgets");
  await expect(widgets.locator("section")).toHaveCount(3);
  await widgets.locator("header button").nth(2).click();
  await expect(widgets.locator("[aria-current=date]")).toHaveCount(0);
  await widgets.locator("header button").first().click();
  await expect(widgets.locator("[aria-current=date]")).toHaveCount(1);
  await widgets.locator("header button").nth(3).click();
  await expect(widgets.locator("time")).not.toHaveText("25:00");
  await widgets.locator("header button").nth(3).click();
  await widgets.locator("header button").nth(4).click();
  await expect(widgets.locator("time")).toHaveText("25:00");
  await widgets.locator("textarea").fill("九夏桌面");
  await widgets.locator("textarea").blur();
  await page.screenshot({ path: test.info().outputPath("widgets.png") });
  await page.locator(".obs-widget-options button").first().click();
  await page.reload();
  await expect(scenes.nth(3)).toHaveAttribute("aria-pressed", "true");
  await expect(widgets.locator("section")).toHaveCount(2);
  await expect(widgets.locator("textarea")).toHaveValue("九夏桌面");
});

test("小组件单独拖动、撤销、关闭、刷新、重新添加和位置重置", async ({ page }) => {
  await desktop(page);
  const note = page.locator('[data-widget="2"]');
  const grip = note.locator(".obs-widget-move");
  const box = async () => (await note.boundingBox())!;
  const original = await box();
  await note.locator("textarea").fill("保留内容");
  const drag = async (dx: number, dy: number) => {
    await grip.hover();
    const r = (await grip.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy, { steps: 6 });
  };
  await drag(-36, 65);
  await page.mouse.up();
  const moved = await box();
  expect(moved.x).toBeCloseTo(original.x - 36, 0);
  expect(moved.y).toBeCloseTo(original.y + 65, 0);
  await drag(16, -40);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await box()).toEqual(moved);
  await note.locator(".obs-widget-close").click();
  await expect(note).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".obs-widget-options button").last()).toHaveAttribute("aria-pressed", "false");
  await expect(note).toHaveCount(0);
  await page.locator(".obs-widget-options button").last().click();
  await expect(note.locator("textarea")).toHaveValue("保留内容");
  expect(await box()).toEqual(moved);
  await page.locator(".obs-widget-heading button").click();
  await expect.poll(box).toEqual(original);
});

interface MockUser {
  readonly user_id: string;
  readonly username: string;
  readonly display_name: string;
}

async function desktopWithAuth(page: Page, getUser: () => MockUser | null) {
  const data = JSON.parse(readFileSync("../contracts/observer/desktop-v1.json", "utf8"));
  delete data.receipt;
  data.directory.nodes = [];
  data.applications = [];
  data.apps[0].entry = "@preferences";
  for (const surface of data.surfaces) surface.publication = "@preferences";
  data.surfaces[0].role = "single-window/v1";
  data.slots[1].slot = "content";
  await page.routeWebSocket("**/*", socket => socket.send(JSON.stringify(data)));
  await page.route("http://localhost/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/desktop") return route.fulfill({ path: "dist/index.html" });
    if (path === "/shell/theme.css") return route.fulfill({ body: "", contentType: "text/css" });
    if (path.startsWith("/shell/")) return route.fulfill({ path: join("dist", path.slice(7)) });
    if (path === "/observer/auth/status") {
      const user = getUser();
      if (!user) return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          enabled: true,
          has_users: true,
          authenticated: true,
          locked: false,
          accounts: [{ username: user.username, display_name: user.display_name, is_admin: true }],
          user: { ...user, is_admin: true, preferences: {} },
        }),
      });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("http://localhost/desktop");
  await expect(page.locator(".obs-settings")).toBeVisible({ timeout: 3000 });
  return page.locator(".obs-window");
}

async function dragElement(page: Page, selector: string, dx: number, dy: number) {
  const target = page.locator(selector);
  await target.hover();
  const rect = (await target.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 + dx, rect.y + rect.height / 2 + dy, { steps: 6 });
}

test("三张小组件独立缩放、最小尺寸限制、左上角稳定、键盘等效操作与内容交互", async ({ page }) => {
  const win = await desktop(page);
  await win.getByRole("button", { name: "最小化" }).click();

  const calendar = page.locator('[data-widget="0"]');
  const focus = page.locator('[data-widget="1"]');
  const note = page.locator('[data-widget="2"]');
  const boxOf = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!;

  // 先将三张卡片拖至左侧/中上方，再独立调整宽高并验证左上角稳定。
  await dragElement(page, '[data-widget="0"] .obs-widget-move', -780, 10);
  await page.mouse.up();
  await dragElement(page, '[data-widget="1"] .obs-widget-move', -460, -160);
  await page.mouse.up();
  await dragElement(page, '[data-widget="2"] .obs-widget-move', -460, -20);
  await page.mouse.up();

  const calBefore = await boxOf(calendar);
  const focusBefore = await boxOf(focus);
  const noteBefore = await boxOf(note);

  await dragElement(page, '[data-widget-resize="0"]', 72, 54);
  await page.mouse.up();
  const calGrown = await boxOf(calendar);
  expect(calGrown.x).toBeCloseTo(calBefore.x, 0);
  expect(calGrown.y).toBeCloseTo(calBefore.y, 0);
  expect(calGrown.width).toBeCloseTo(calBefore.width + 72, 0);
  expect(calGrown.height).toBeCloseTo(calBefore.height + 54, 0);
  expect(await boxOf(focus)).toEqual(focusBefore);
  expect(await boxOf(note)).toEqual(noteBefore);

  // 最小尺寸下限按三张卡片内容生效。
  await dragElement(page, '[data-widget-resize="0"]', -200, -200);
  await page.mouse.up();
  const calMin = await boxOf(calendar);
  expect(calMin.width).toBeGreaterThanOrEqual(203);
  expect(calMin.height).toBeGreaterThanOrEqual(219);
  expect(calMin.x).toBeCloseTo(calBefore.x, 0);
  expect(calMin.y).toBeCloseTo(calBefore.y, 0);

  await dragElement(page, '[data-widget-resize="1"]', -200, -200);
  await page.mouse.up();
  const focusMin = await boxOf(focus);
  expect(focusMin.width).toBeGreaterThanOrEqual(191);
  expect(focusMin.height).toBeGreaterThanOrEqual(103);

  await dragElement(page, '[data-widget-resize="2"]', -200, -200);
  await page.mouse.up();
  const noteMin = await boxOf(note);
  expect(noteMin.width).toBeGreaterThanOrEqual(191);
  expect(noteMin.height).toBeGreaterThanOrEqual(119);

  // 独立放大便签，再用 Esc 撤回本轮拖拽缩放。
  await dragElement(page, '[data-widget-resize="2"]', 96, 84);
  await page.mouse.up();
  const noteResized = await boxOf(note);
  expect(noteResized.width).toBeCloseTo(noteMin.width + 96, 0);
  expect(noteResized.height).toBeCloseTo(noteMin.height + 84, 0);

  await dragElement(page, '[data-widget-resize="2"]', 80, 60);
  expect((await boxOf(note)).width).toBeGreaterThan(noteResized.width + 40);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await boxOf(note)).toEqual(noteResized);

  // 键盘等效操作调整尺寸并支持 Esc 撤销，拖动标题只改变位置不改尺寸。
  const focusResize = focus.locator(".obs-widget-resize");
  await focusResize.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  const focusKb = await boxOf(focus);
  expect(focusKb.width).toBeCloseTo(focusMin.width + 16, 0);
  expect(focusKb.height).toBeCloseTo(focusMin.height + 16, 0);
  expect(focusKb.x).toBeCloseTo(focusMin.x, 0);
  expect(focusKb.y).toBeCloseTo(focusMin.y, 0);
  await page.keyboard.press("Escape");
  expect(await boxOf(focus)).toEqual(focusMin);
  await page.keyboard.press("Shift+ArrowRight");
  const focusFinal = await boxOf(focus);
  expect(focusFinal.width).toBeCloseTo(focusMin.width + 32, 0);

  await dragElement(page, '[data-widget="1"] .obs-widget-move', 24, 18);
  await page.mouse.up();
  const focusMovedOnly = await boxOf(focus);
  expect(focusMovedOnly.width).toBeCloseTo(focusFinal.width, 0);
  expect(focusMovedOnly.height).toBeCloseTo(focusFinal.height, 0);
  expect(focusMovedOnly.x).toBeCloseTo(focusFinal.x + 24, 0);

  // 翻月、计时和便签文本选取均保持正常。
  await calendar.locator("header button").nth(2).click();
  await expect(calendar.locator("[aria-current=date]")).toHaveCount(0);
  await calendar.locator("header button").first().click();
  await expect(calendar.locator("[aria-current=date]")).toHaveCount(1);

  await focus.locator("header button").nth(0).click();
  await expect(focus.locator("time")).not.toHaveText("25:00");
  await focus.locator("header button").nth(0).click();
  await focus.locator("header button").nth(1).click();
  await expect(focus.locator("time")).toHaveText("25:00");

  const textarea = note.locator("textarea");
  await textarea.fill("可独立缩放的便签内容");
  await textarea.selectText();
  const selected = await textarea.evaluate(el => {
    const area = el as HTMLTextAreaElement;
    return area.value.slice(area.selectionStart, area.selectionEnd);
  });
  expect(selected).toBe("可独立缩放的便签内容");
  await page.screenshot({ path: test.info().outputPath("widget-resized.png") });
});

test("小组件缩放避开系统栏与 Dock，指针捕获丢失和松手拦截时不回弹不卡住", async ({ page }) => {
  const win = await desktop(page);
  await win.getByRole("button", { name: "最小化" }).click();

  const note = page.locator('[data-widget="2"]');
  const handle = note.locator(".obs-widget-resize");
  const box = async () => (await note.boundingBox())!;

  await dragElement(page, '[data-widget="2"] .obs-widget-move', -520, -180);
  await page.mouse.up();
  const anchored = await box();

  // 向工作区外大幅拖动时，卡片应避开顶栏与 Dock 且左上角不漂移。
  await dragElement(page, '[data-widget-resize="2"]', 900, 900);
  await page.mouse.up();
  const bounded = await box();
  const barBox = (await page.locator(".obs-bar").boundingBox())!;
  const dockBox = (await page.locator(".obs-dock").boundingBox())!;
  expect(bounded.x).toBeCloseTo(anchored.x, 0);
  expect(bounded.y).toBeCloseTo(anchored.y, 0);
  expect(bounded.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  expect(bounded.y + bounded.height).toBeLessThanOrEqual(dockBox.y + 1);
  expect(bounded.x + bounded.width).toBeLessThanOrEqual(1200);

  // 先缩回适中尺寸，再验证捕获意外丢失时不回滚也不卡住。
  await dragElement(page, '[data-widget-resize="2"]', -360, -240);
  await page.mouse.up();
  await dragElement(page, '[data-widget-resize="2"]', 60, 45);
  const afterLost = await box();
  await handle.evaluate(el => el.releasePointerCapture(1));
  await page.mouse.move(900, 620);
  await page.mouse.up();
  await page.mouse.move(960, 660);
  expect(await box()).toEqual(afterLost);

  // 松手事件在捕获阶段被截断时，同样保留最后一帧尺寸且不继续跟随指针。
  await page.evaluate(() => {
    window.addEventListener("pointerup", event => event.stopImmediatePropagation(), true);
  });
  await dragElement(page, '[data-widget-resize="2"]', 55, 35);
  const duringBlocked = await box();
  expect(duringBlocked.width).toBeGreaterThan(afterLost.width + 30);
  await page.mouse.up();
  await page.mouse.move(400, 300);
  expect(await box()).toEqual(duringBlocked);
});

test("尺寸持久化、重置位置与恢复默认尺寸解耦，以及展开助手和窄屏适配", async ({ page }) => {
  await desktop(page);
  const note = page.locator('[data-widget="2"]');
  const focus = page.locator('[data-widget="1"]');
  const box = async () => (await note.boundingBox())!;
  const defaultBox = await box();

  await note.locator("textarea").fill("持久便签");
  // 关闭月历开关，验证后续重置不改变显示开关。
  await page.locator(".obs-widget-options button").first().click();
  await expect(page.locator('[data-widget="0"]')).toHaveCount(0);

  // 最小化设置窗口便于拖放与缩放，完成后再恢复设置窗口。
  await page.locator(".obs-window").getByRole("button", { name: "最小化" }).click();
  await dragElement(page, '[data-widget="2"] .obs-widget-move', -680, -240);
  await page.mouse.up();
  await dragElement(page, '[data-widget-resize="2"]', 110, 90);
  await page.mouse.up();
  const savedBox = await box();
  expect(savedBox.width).toBeCloseTo(defaultBox.width + 110, 0);
  expect(savedBox.height).toBeCloseTo(defaultBox.height + 90, 0);

  // 关闭便签 -> 刷新 -> 重新添加，验证尺寸、位置和内容全部恢复。
  await note.locator(".obs-widget-close").click();
  await expect(note).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".obs-settings")).toBeVisible();
  await expect(page.locator('[data-widget="0"]')).toHaveCount(0);
  await page.locator(".obs-widget-options button").last().click();
  await expect(note.locator("textarea")).toHaveValue("持久便签");
  expect(await box()).toEqual(savedBox);

  // 启动专注计时并暂停，验证两种重置均不清空便签、不重置计时、不改变显示开关。
  await focus.locator("header button").nth(0).click();
  await expect(focus.locator("time")).not.toHaveText("25:00");
  await focus.locator("header button").nth(0).click();
  const pausedTime = await focus.locator("time").textContent();

  // 点击「重置位置」：位置回默认流，但保留调整后的尺寸。
  await page.locator(".obs-widget-heading button").click();
  await expect.poll(async () => (await box()).x).toBeGreaterThan(defaultBox.x - 140);
  const afterPosReset = await box();
  expect(afterPosReset.width).toBeCloseTo(savedBox.width, 0);
  expect(afterPosReset.height).toBeCloseTo(savedBox.height, 0);
  await expect(note.locator("textarea")).toHaveValue("持久便签");
  await expect(focus.locator("time")).toHaveText(pausedTime!);
  await expect(page.locator('[data-widget="0"]')).toHaveCount(0);

  // 再次移动便签后点击「恢复默认尺寸」：尺寸恢复默认，且保持当前左上角位置不跳动。
  await page.locator(".obs-window").getByRole("button", { name: "最小化" }).click();
  await dragElement(page, '[data-widget="2"] .obs-widget-move', -620, -180);
  await page.mouse.up();
  const movedAgain = await box();
  await page.locator(".obs-dock").getByRole("button", { name: "桌面设置" }).click();
  await page.locator(".obs-widget-reset-sizes").click();
  await expect.poll(async () => (await box()).width).toBeCloseTo(defaultBox.width, 0);
  const afterSizeReset = await box();
  expect(afterSizeReset.height).toBeCloseTo(defaultBox.height, 0);
  expect(afterSizeReset.x).toBeCloseTo(movedAgain.x, 0);
  expect(afterSizeReset.y).toBeCloseTo(movedAgain.y, 0);
  await expect(note.locator("textarea")).toHaveValue("持久便签");
  await expect(focus.locator("time")).toHaveText(pausedTime!);
  await expect(page.locator('[data-widget="0"]')).toHaveCount(0);

  // 验证触控指针（pointerType: "touch"）同样可缩放手柄且保持左上角稳定。
  await page.locator(".obs-window").getByRole("button", { name: "最小化" }).click();
  const beforeTouch = await box();
  const touchHandle = note.locator(".obs-widget-resize");
  const handleRect = (await touchHandle.boundingBox())!;
  await touchHandle.evaluate((el, r) => {
    const startX = r.x + r.width / 2;
    const startY = r.y + r.height / 2;
    el.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, isPrimary: true, pointerId: 9, pointerType: "touch", button: 0,
      clientX: startX, clientY: startY,
    }));
    window.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, cancelable: true, isPrimary: true, pointerId: 9, pointerType: "touch", button: 0,
      clientX: startX + 48, clientY: startY + 36,
    }));
    window.dispatchEvent(new PointerEvent("pointerup", {
      bubbles: true, cancelable: true, isPrimary: true, pointerId: 9, pointerType: "touch", button: 0,
      clientX: startX + 48, clientY: startY + 36,
    }));
  }, handleRect);
  const afterTouch = await box();
  expect(afterTouch.x).toBeCloseTo(beforeTouch.x, 0);
  expect(afterTouch.y).toBeCloseTo(beforeTouch.y, 0);
  expect(afterTouch.width).toBeCloseTo(beforeTouch.width + 48, 0);
  expect(afterTouch.height).toBeCloseTo(beforeTouch.height + 36, 0);
  await page.locator(".obs-dock").getByRole("button", { name: "桌面设置" }).click();

  // 重新开启月历，放大便签并展开九夏助手侧栏，验证右侧默认流与已移动卡片均留在工作区内且可操作。
  await page.locator(".obs-widget-options button").first().click();
  await page.locator(".obs-window").getByRole("button", { name: "最小化" }).click();
  await dragElement(page, '[data-widget-resize="2"]', 140, 80);
  await page.mouse.up();
  await page.getByRole("button", { name: "打开九夏" }).click();
  await page.getByRole("button", { name: "展开对话记录" }).click();
  const assistant = page.locator(".obs-assistant.is-expanded");
  await expect(assistant).toBeVisible();
  const assistantBox = (await assistant.boundingBox())!;
  const calendarWithAssistant = (await page.locator('[data-widget="0"]').boundingBox())!;
  const noteWithAssistant = await box();
  expect(calendarWithAssistant.x + calendarWithAssistant.width).toBeLessThanOrEqual(assistantBox.x + 1);
  expect(noteWithAssistant.x + noteWithAssistant.width).toBeLessThanOrEqual(assistantBox.x + 1);
  await note.locator(".obs-widget-resize").focus();
  await page.keyboard.press("ArrowDown");
  expect((await box()).height).toBeGreaterThan(noteWithAssistant.height);
  await page.screenshot({ path: test.info().outputPath("widgets-with-assistant.png") });

  // 关闭助手并缩小浏览器到窄屏，验证小组件避开顶栏和 Dock 且缩放手柄仍可操作。
  await page.getByRole("button", { name: "关闭九夏" }).click();
  await page.setViewportSize({ width: 480, height: 640 });
  const barNarrow = (await page.locator(".obs-bar").boundingBox())!;
  const dockNarrow = (await page.locator(".obs-dock").boundingBox())!;
  const noteNarrow = await box();
  expect(noteNarrow.x).toBeGreaterThanOrEqual(0);
  expect(noteNarrow.x + noteNarrow.width).toBeLessThanOrEqual(480);
  expect(noteNarrow.y).toBeGreaterThanOrEqual(barNarrow.y + barNarrow.height);
  expect(noteNarrow.y + noteNarrow.height).toBeLessThanOrEqual(dockNarrow.y + 1);
  await expect(note.locator(".obs-widget-resize")).toBeVisible();
  await note.locator(".obs-widget-resize").focus();
  await page.keyboard.press("ArrowUp");
  expect((await box()).height).toBeLessThan(noteNarrow.height);
  await page.screenshot({ path: test.info().outputPath("widgets-narrow.png") });
});

test("小组件尺寸按账号隔离、兼容旧位置记录与存储禁用提示", async ({ page, context }) => {
  const alice: MockUser = { user_id: "alice", username: "alice", display_name: "Alice" };
  const bob: MockUser = { user_id: "bob", username: "bob", display_name: "Bob" };
  let current: MockUser | null = alice;

  // 先以旧格式仅写入 alice 的位置记录（不含尺寸），验证旧数据兼容。
  await desktopWithAuth(page, () => current);
  await page.evaluate(() => {
    localStorage.setItem(
      "observer:desktop-prefs:v1:user:alice:positions",
      JSON.stringify({ 2: { x: 0.2, y: 0.2 } }),
    );
    localStorage.removeItem("observer:desktop-prefs:v1:user:alice:sizes");
  });
  await page.reload();
  await expect(page.locator(".obs-settings")).toBeVisible();
  await page.locator(".obs-window").getByRole("button", { name: "最小化" }).click();
  const note = page.locator('[data-widget="2"]');
  const legacyNoteBox = (await note.boundingBox())!;
  expect(legacyNoteBox.x).toBeLessThan(400);
  expect(legacyNoteBox.width).toBeCloseTo(228, 0);

  // Alice 调整尺寸后切到 Bob，Bob 应保持默认尺寸；切回 Alice 应恢复 Alice 的尺寸。
  await dragElement(page, '[data-widget-resize="2"]', 120, 75);
  await page.mouse.up();
  const aliceBox = (await note.boundingBox())!;
  expect(aliceBox.width).toBeCloseTo(legacyNoteBox.width + 120, 0);

  current = bob;
  await page.reload();
  await expect(page.locator(".obs-settings")).toBeVisible();
  const bobDefaultBox = (await note.boundingBox())!;
  expect(bobDefaultBox.width).toBeCloseTo(228, 0);
  await note.locator(".obs-widget-resize").focus();
  await page.keyboard.press("Shift+ArrowRight");
  const bobResized = (await note.boundingBox())!;
  expect(bobResized.width).toBeCloseTo(bobDefaultBox.width + 32, 0);

  current = alice;
  await page.reload();
  await expect(page.locator(".obs-settings")).toBeVisible();
  expect((await note.boundingBox())!.width).toBeCloseTo(aliceBox.width, 0);
  expect((await note.boundingBox())!.height).toBeCloseTo(aliceBox.height, 0);

  // 存储不可用时仍可继续缩放小组件并显示保存失败提示。
  const disabledPage = await context.newPage();
  await disabledPage.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Disabled", "SecurityError"); },
    });
  });
  await desktop(disabledPage);
  const disabledNote = disabledPage.locator('[data-widget="2"]');
  const beforeDisabled = (await disabledNote.boundingBox())!;
  await disabledNote.locator(".obs-widget-resize").focus();
  await disabledPage.keyboard.press("Shift+ArrowDown");
  expect((await disabledNote.boundingBox())!.height).toBeCloseTo(beforeDisabled.height + 32, 0);
  await expect(disabledPage.locator(".obs-settings small")).toHaveText(/无法保存|Unable to save/);
  await expect(disabledPage.locator(".obs-widgets-notice")).toHaveText(/无法保存|Unable to save/);
});
