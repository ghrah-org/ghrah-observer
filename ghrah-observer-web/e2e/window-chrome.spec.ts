// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from "@playwright/test";
import { test } from "./desktop-fixture.ts";

test.use({ viewport: { width: 1200, height: 800 } });

const actions = (page: Page) => page.evaluate(() => Reflect.get(window, "actions"));
const start = (page: Page) => page.getByRole("button", { name: "开始菜单", exact: true });

async function native(page: Page, hold = false) {
  await page.addInitScript(hold => {
    const actions: string[] = [];
    let maximized = false, integrated = false;
    Object.assign(window, { actions, __GHRAH_CHROME__: 2, __TAURI_INTERNALS__: {
      async invoke(command: string, { action, token }: { action: string; token: string }) {
        if (command !== "desktop_window" || (action !== "attach" && token !== "fixture")) throw Error(command);
        actions.push(action);
        if (hold && actions.length === 1) await new Promise<void>(resolve => {
          window.addEventListener("ack", () => resolve(), { once: true });
        });
        if (action === "integrate") integrated = true;
        if (action === "detach") integrated = false;
        if (action === "toggle") maximized = !maximized;
        return { token: "fixture", maximized, integrated };
      },
    } });
  }, hold);
}

test("普通浏览器与旧宿主均不挂载原生控件，开始菜单只显示应用", async ({ page, desktop }) => {
  await page.goto(desktop);
  await start(page).click();
  await expect(page.locator("#obs-launcher input")).toBeFocused();
  await expect(page.locator(".obs-system")).toHaveCount(0);
  await page.addInitScript(() => {
    Object.assign(window, { actions: [], __GHRAH_CHROME__: "custom", __TAURI_INTERNALS__: {
      async invoke(_: string, { action }: { action: string }) { Reflect.get(window, "actions").push(action); },
    } });
  });
  await page.reload();
  await start(page).click();
  await expect(page.locator(".obs-window-controls,.obs-system,.obs-edge")).toHaveCount(0);
  expect(await actions(page)).toEqual([]);
});

test("挂载途中离开，先撤回再重新挂载并隐藏装饰", async ({ page, desktop }) => {
  await native(page, true);
  await page.goto(desktop);
  await expect.poll(() => actions(page)).toEqual(["attach"]);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("ack"));
  });
  await expect.poll(() => actions(page)).toEqual(["attach", "detach"]);
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.locator(".obs-edge")).toHaveCount(8);
  expect(await actions(page)).toEqual(["attach", "detach", "attach", "integrate"]);
});

test("顶栏空白处拖动和双击，菜单共享窗口操作，边缘只在还原后缩放", async ({ page, desktop }) => {
  await native(page);
  await page.goto(desktop);
  await expect(page.locator(".obs-edge")).toHaveCount(8);
  await expect(page.locator(".obs-window-controls")).toHaveCount(0);
  await page.mouse.dblclick(450, 17);
  await expect(page.locator(".obs-edge")).toHaveCount(0);
  await page.mouse.click(450, 17, { button: "right" });
  await page.getByRole("button", { name: "还原九夏" }).click();
  await page.mouse.move(275, 16);
  await page.mouse.down();
  await page.mouse.move(300, 16, { steps: 5 });
  await page.mouse.up();
  for (const edge of ["n","ne","e","se","s","sw","w","nw"]) {
    await page.locator('[data-edge="' + edge + '"]').click();
  }
  await start(page).click();
  await page.getByRole("button", { name: "最小化九夏" }).click();
  await page.locator("#obs-dock").getByRole("button", { name: "程序启动器" }).click();
  await page.getByRole("button", { name: "退出桌面…" }).click();
  expect(await actions(page)).toEqual(["attach", "integrate", "toggle", "toggle", "drag",
    "resize-n","resize-ne","resize-e","resize-se","resize-s","resize-sw","resize-w","resize-nw",
    "minimize", "close"]);
});

test("从隐藏 Dock 的最大化应用打开开始菜单，旧关闭位置不再触发宿主", async ({ page, desktop }) => {
  await native(page);
  await page.goto(desktop);
  const menu = page.locator("#obs-launcher");
  await start(page).click();
  await menu.getByRole("button", { name: "桌面设置", exact: true }).click();
  await page.locator(".obs-title").getByRole("button", { name: "最大化" }).click();
  await page.mouse.click(1179, 18);
  await expect(page.locator("#obs-dock")).toHaveCSS("opacity", "0");
  await start(page).click();
  await expect(menu.locator("input")).toBeFocused();
  await menu.locator("input").fill("不存在");
  await page.keyboard.press("Enter");
  await expect(menu.getByText("没有匹配的应用")).toBeVisible();
  await page.getByRole("button", { name: "更多操作" }).click();
  await expect(menu.getByText("连接本机实例")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu.getByText("连接本机实例")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(start(page)).toBeFocused();
  await start(page).click();
  await page.screenshot({ path: test.info().outputPath("start.png") });
  await page.getByRole("button", { name: "应用程序托盘" }).click();
  await expect(menu).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator(".obs-title").getByRole("button", { name: "关闭窗口" }).click();
  await expect(page.locator(".obs-window")).toHaveCount(0);
  expect(await actions(page)).toEqual(["attach", "integrate"]);
});

test("取消顶栏窗口菜单后回到便签原编辑位置", async ({ page, desktop }) => {
  await native(page);
  await page.goto(desktop);
  await start(page).click();
  await page.locator("#obs-launcher").getByRole("button", { name: "桌面设置", exact: true }).click();
  await page.locator(".obs-window").getByRole("checkbox", { name: "便签" }).check();
  await page.locator(".obs-title").getByRole("button", { name: "关闭窗口" }).click();
  const note = page.locator(".obs-widgets textarea");
  await note.fill("初稿");
  await page.keyboard.press("ArrowLeft");
  await page.mouse.click(450, 17, { button: "right" });
  await expect(page.locator(".obs-context button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(note).toBeFocused();
  await page.keyboard.type("abc");
  await expect(note).toHaveValue("初abc稿");
});

test("开始、Dock、桌面和顶栏右键菜单互斥，刷新键不会重建桌面", async ({ page, desktop }) => {
  await native(page);
  await page.goto(desktop);
  await start(page).click();
  await page.getByRole("button", { name: "更多操作" }).click();
  const gui = page.locator("#obs-dock").getByRole("button", { name: "Gui" });
  await gui.click({ button: "right" });
  await expect(page.locator(".obs-popup")).toHaveCount(1);
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(gui).toBeFocused();
  await page.mouse.click(900, 500, { button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await page.mouse.click(450, 17, { button: "right" });
  await expect(page.locator(".obs-popup")).toHaveCount(1);
  await expect(page.locator(".obs-context button").first()).toBeFocused();
  await page.keyboard.press("F5");
  await page.keyboard.press("Escape");
  await expect(page.locator(".obs-popup")).toHaveCount(0);
  await expect(start(page)).toBeFocused();
  expect(await actions(page)).toEqual(["attach", "integrate"]);
});

test.describe("窄屏触控", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 660 } });
  test("英文搜索无匹配时仍能访问更多操作和退出入口", async ({ page, desktop }) => {
    await native(page);
    await page.goto(desktop + "?lang=en");
    await page.locator(".obs-start").tap();
    await page.locator("#obs-launcher input").fill("xxyyzz");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await expect(page.getByRole("button", { name: "Open in browser" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Exit desktop…" })).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Minimize Jiuxia" }).tap();
    await expect.poll(() => actions(page)).toEqual(["attach", "integrate", "minimize"]);
  });
});

test("合成器接管松键后，下一次只有鼠标按下仍可拖动，经过顶栏不触发", async ({ page, desktop }) => {
  await native(page);
  await page.goto(desktop);
  const bar = page.locator(".obs-bar[data-chrome]");
  await bar.evaluate(node => {
    const move = (clientX: number) => node.dispatchEvent(new PointerEvent("pointermove", {
      pointerType: "mouse", pointerId: 1, buttons: 1, clientX, clientY: 16, bubbles: true,
    }));
    move(365);
    node.dispatchEvent(new MouseEvent("mousedown", { buttons: 1, clientX: 370, clientY: 16 }));
    move(371);
    move(375);
    move(380);
  });
  expect(await actions(page)).toEqual(["attach", "integrate", "drag"]);
});

test("顶栏与升级共用退出检查，桌面命令未确认时保留窗口", async ({ page, desktop }) => {
  await native(page);
  await page.goto(desktop);
  const votes = () => page.evaluate(async () => [
    await Reflect.get(window, "__ghrahPrepareExit")(),
    (await Reflect.get(window, "__ghrahPrepareUpgrade")()).state,
  ]);
  await expect(page.locator(".obs-bar .connected")).toBeVisible();
  expect(await votes()).toEqual(["ready", "ready"]);
  await page.evaluate(() => {
    window.addEventListener("beforeunload", event => event.preventDefault(), { once: true });
  });
  expect(await votes()).toEqual(["unsaved", "ready"]);
  await page.evaluate(() => { WebSocket.prototype.send = () => {}; });
  await start(page).click();
  await page.locator("#obs-launcher").getByRole("button", { name: "桌面设置", exact: true }).click();
  expect(await votes()).toEqual(["pending", "pending"]);
});
