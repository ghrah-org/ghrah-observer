import { expect, test } from "@playwright/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, start } from "./observer-runtime.ts";

test("远端桌面登录器、锁屏、用户切换、桌面偏好与项目权限隔离端到端验证", async ({ page, request }) => {
  test.setTimeout(120000);
  const dir = await mkdtemp(join(tmpdir(), "ghrah-desktop-auth-"));
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    const sample = await readFile(join(root, "examples/subject-project.toml"), "utf8");
    const authDb = join(dir, "observer-auth.sqlite3");
    const manifest = join(dir, "auth-test.toml");
    await writeFile(
      manifest,
      sample
        .replaceAll("../ghrah-", `${root}ghrah-`)
        .replace('".ghrah-data/subject-project"', JSON.stringify(join(dir, "subject-data")))
        .replace(
          'style_root = "ghrah-web-style/dist"',
          `style_root = "ghrah-web-style/dist"\nauth_db_path = ${JSON.stringify(authDb)}`,
        ),
    );
    runtime = await start(manifest, join(dir, "control.sock"));
    const url = runtime.url;

    const unauth = await request.post(`${url}/api/subject/project/project-list`, { data: {} });
    expect(unauth.status()).toBe(401);
    expect((await unauth.json()).error).toBe("UNAUTHENTICATED");

    // 1. 首次打开进入全屏桌面登录器初始化管理员账号
    await page.goto(url);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await expect(greeter).toBeVisible();
    await expect(greeter.getByText("创建本机桌面管理员")).toBeVisible();

    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("显示名称（可选）").fill("爱丽丝");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    // Observer 顶部系统栏接管用户会话；Subject 内部不再出现退出登录入口
    const osBar = page.getByRole("banner", { name: "桌面系统栏" });
    await expect(osBar).toBeVisible();
    await expect(osBar.getByRole("button", { name: "桌面用户菜单" })).toContainText("爱丽丝");
    await expect(page.getByRole("region", { name: "Project 管理" })).toBeVisible();

    await page.getByRole("button", { name: "打开实例管理" }).first().click();
    await expect(page.getByRole("menuitem", { name: "退出登录" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 在 Observer 桌面系统设置中修改显示名、壁纸与深色主题
    await osBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "账号与桌面设置" }).click();
    const osDialog = page.getByRole("dialog", { name: "账号与桌面设置" });
    await expect(osDialog).toBeVisible();
    await osDialog.getByLabel("显示名称").fill("爱丽丝·主");
    await osDialog.getByRole("button", { name: "夜色" }).click();
    await osDialog.getByLabel("系统明暗模式").selectOption("dark");
    await osDialog.getByLabel("界面文字大小").selectOption("110");
    await osDialog.getByRole("button", { name: "保存桌面设置" }).click();
    await expect(osDialog.getByText("桌面账号与偏好已保存。")).toBeVisible();
    await osDialog.getByRole("button", { name: "关闭账号与桌面设置" }).click();

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-ghrah-color-mode", "dark");
    await expect(page.locator("html")).toHaveAttribute("data-ghrah-text-scale", "");
    await expect(osBar.getByRole("button", { name: "桌面用户菜单" })).toContainText("爱丽丝·主");

    // 创建 Alice 的项目
    await page.getByRole("button", { name: "新建项目" }).click();
    const createDialog = page.getByRole("dialog", { name: "创建项目" });
    await createDialog.getByLabel("新项目名称").fill("甲的私有项目");
    await createDialog.getByLabel("新项目描述").fill("仅甲可见");
    await createDialog.getByRole("button", { name: "创建项目", exact: true }).click();
    await expect(page.getByRole("heading", { name: "甲的私有项目" })).toBeVisible();

    const aliceProjects = await page.evaluate(async () => {
      sessionStorage.setItem("ghrah.quick-chat.pending.v1:u:test", '{"text":"草稿"}');
      const res = await fetch("/api/subject/project/project-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      return res.json();
    });
    expect(aliceProjects.items).toHaveLength(1);
    const aliceProjectId: string = aliceProjects.items[0].project_id;

    // 2. 服务端锁屏 -> 拦截 API 423 -> 错密码失败 -> 正确密码解锁恢复桌面
    await osBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "锁定屏幕" }).click();
    const lockScreen = page.getByRole("region", { name: "桌面锁屏" });
    await expect(lockScreen).toBeVisible();
    await expect(lockScreen).toHaveAttribute("data-wallpaper", "night");
    await expect(lockScreen.getByText("爱丽丝·主")).toBeVisible();

    const lockedProbe = await page.evaluate(async () => {
      const res = await fetch("/api/subject/project/project-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      return { status: res.status, json: await res.json() };
    });
    expect(lockedProbe.status).toBe(423);
    expect(lockedProbe.json.error).toBe("SESSION_LOCKED");

    await lockScreen.getByLabel("解锁密码").fill("wrong-pass");
    await lockScreen.getByRole("button", { name: "解锁桌面" }).click();
    await expect(lockScreen.getByRole("alert")).toContainText("密码错误");

    await lockScreen.getByLabel("解锁密码").fill("alice1234");
    await lockScreen.getByRole("button", { name: "解锁桌面" }).click();
    await expect(osBar).toBeVisible();
    await expect(page.getByRole("heading", { name: "甲的私有项目" })).toBeVisible();

    // 3. 切换用户并创建第二个桌面用户 bob
    await osBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "切换用户" }).click();
    await expect(greeter).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("data-ghrah-color-mode", "dark");

    const clearedSession = await page.evaluate(() => ({
      search: window.location.search,
      draftCount: Object.keys(sessionStorage).filter((k) => k.startsWith("ghrah.")).length,
    }));
    expect(clearedSession.search).toBe("");
    expect(clearedSession.draftCount).toBe(0);

    await greeter.getByRole("button", { name: "创建新用户" }).click();
    await greeter.getByLabel("用户名").fill("bob");
    await greeter.getByLabel("显示名称（可选）").fill("鲍勃");
    await greeter.getByLabel("密码", { exact: true }).fill("bob12345");
    await greeter.getByLabel("确认密码").fill("bob12345");
    await greeter.getByRole("button", { name: "创建用户并进入桌面" }).click();

    await expect(osBar.getByRole("button", { name: "桌面用户菜单" })).toContainText("鲍勃");
    await expect(page.locator("html")).not.toHaveAttribute("data-ghrah-color-mode", "dark");
    await expect(page.getByRole("navigation", { name: "项目列表" })).not.toContainText("甲的私有项目");

    // 跨用户 project_id 越权与 _actor 伪造拦截
    const probes = await page.evaluate(async (targetProjectId: string) => {
      const post = async (path: string, body: Record<string, unknown>) => {
        const res = await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: res.status, json: await res.json() };
      };
      return {
        getProject: await post("/api/subject/project/project-get", { project_id: targetProjectId }),
        archiveProject: await post("/api/subject/project/project-archive", {
          project_id: targetProjectId, expected_revision: 0,
        }),
        spoofActor: await post("/api/subject/project/project-list", {
          _actor: { user_id: "1".repeat(32), username: "alice", display_name: "伪造", is_admin: true },
        }),
      };
    }, aliceProjectId);
    expect(probes.getProject.status).toBe(403);
    expect(probes.getProject.json.error).toBe("ACCESS_DENIED");
    expect(probes.archiveProject.status).toBe(403);
    expect(probes.spoofActor.status).toBe(400);

    // Bob 退出 -> 在全屏桌面登录器通过头像点选切换回 Alice
    await osBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await expect(greeter).toBeVisible();
    const userGroup = greeter.getByRole("group", { name: "本机桌面用户" });
    await expect(userGroup).toBeVisible();
    await userGroup.getByRole("button", { name: /爱丽丝·主/ }).click();
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByRole("button", { name: "进入桌面" }).click();

    await expect(page.locator("html")).toHaveAttribute("data-ghrah-color-mode", "dark");
    const membersSection = page.getByRole("region", { name: "项目成员与权限" });
    await expect(membersSection).toBeVisible();
    await membersSection.getByLabel("用户名").fill("bob");
    await membersSection.getByRole("button", { name: "添加成员" }).click();
    await expect(membersSection.getByRole("list", { name: "项目成员列表" })).toContainText("@bob");

    // 切回 Bob，可见共享项目但只读，Alice 撤销后再次 403
    await osBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await expect(greeter).toBeVisible();
    await greeter.getByRole("group", { name: "本机桌面用户" }).getByRole("button", { name: /鲍勃/ }).click();
    await greeter.getByLabel("密码", { exact: true }).fill("bob12345");
    await greeter.getByRole("button", { name: "进入桌面" }).click();

    const projectRail = page.getByRole("navigation", { name: "项目列表" });
    await expect(projectRail.getByRole("button", { name: "甲的私有项目", exact: true })).toBeVisible();
    await projectRail.getByRole("button", { name: "甲的私有项目", exact: true }).click();
    await page.getByRole("navigation", { name: "项目管理视图" })
      .getByRole("button", { name: "项目设置" }).click();
    await expect(page.getByText("当前身份为项目成员，仅项目所有者可修改项目信息、归档项目或管理成员。")).toBeVisible();

    await osBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await expect(greeter).toBeVisible();
    await greeter.getByRole("group", { name: "本机桌面用户" }).getByRole("button", { name: /爱丽丝·主/ }).click();
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByRole("button", { name: "进入桌面" }).click();

    const bobRow = page.getByRole("region", { name: "项目成员与权限" }).locator("li", { hasText: "@bob" });
    await expect(bobRow).toBeVisible();
    await bobRow.getByRole("button", { name: "移除" }).click();
    await expect(page.getByRole("list", { name: "项目成员列表" })).not.toContainText("@bob");

    await osBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await expect(greeter).toBeVisible();
    await greeter.getByRole("group", { name: "本机桌面用户" }).getByRole("button", { name: /鲍勃/ }).click();
    await greeter.getByLabel("密码", { exact: true }).fill("bob12345");
    await greeter.getByRole("button", { name: "进入桌面" }).click();
    await expect(page.getByRole("navigation", { name: "项目列表" })).not.toContainText("甲的私有项目");
  } finally {
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("远端 /desktop 桌面登录器、山湖壁纸锁屏、顶栏用户菜单与窗口内 Subject 隔离", async ({ page }) => {
  test.setTimeout(120000);
  const dir = await mkdtemp(join(tmpdir(), "ghrah-desktop-os-auth-"));
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    const sample = await readFile(join(root, "examples/subject-project.toml"), "utf8");
    const authDb = join(dir, "observer-auth.sqlite3");
    const manifest = join(dir, "desktop-auth.toml");
    await writeFile(
      manifest,
      sample
        .replaceAll("../ghrah-", `${root}ghrah-`)
        .replace('".ghrah-data/subject-project"', JSON.stringify(join(dir, "subject-data")))
        .replace(
          'style_root = "ghrah-web-style/dist"',
          `style_root = "ghrah-web-style/dist"\nauth_db_path = ${JSON.stringify(authDb)}`,
        ),
    );
    runtime = await start(manifest, join(dir, "control.sock"));
    const url = runtime.url;

    // 1. 访问 /desktop -> 全屏山湖壁纸登录器
    await page.goto(`${url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await expect(greeter).toBeVisible();
    await expect(greeter.locator("svg.obs-landscape")).toBeVisible();
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("显示名称（可选）").fill("爱丽丝");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    // 2. 进入真实 Observer 桌面（顶栏 obs-bar 内嵌用户菜单 + 山湖壁纸 + 桌面图标 + Dock）
    const desktop = page.locator("main.obs-desktop");
    await expect(desktop).toBeVisible();
    await expect(desktop.locator("svg.obs-landscape")).toBeVisible();
    const topBar = desktop.locator(".obs-bar");
    await expect(topBar.getByRole("button", { name: "桌面用户菜单" })).toContainText("爱丽丝");
    const dock = desktop.getByRole("navigation", { name: "Dock" });
    await expect(dock.getByRole("button", { name: "Subject", exact: true })).toBeEnabled();

    // 3. 在桌面窗口内启动 Subject 创建私有项目，并确认 Subject 内无退出登录入口
    await dock.getByRole("button", { name: "Subject", exact: true }).click();
    const subjectWin = desktop.locator('.obs-window[aria-label="Subject"]');
    await expect(subjectWin).toBeVisible();
    await expect(subjectWin.getByRole("region", { name: "Project 管理" })).toBeVisible();
    await subjectWin.getByRole("button", { name: "打开实例管理" }).first().click();
    await expect(page.getByRole("menuitem", { name: "退出登录" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await subjectWin.getByRole("button", { name: "新建项目" }).click();
    const createDialog = page.getByRole("dialog", { name: "创建项目" });
    await createDialog.getByLabel("新项目名称").fill("桌面私有项目");
    await createDialog.getByRole("button", { name: "创建项目", exact: true }).click();
    await expect(subjectWin.getByRole("heading", { name: "桌面私有项目" })).toBeVisible();

    const aliceProjectId: string = await page.evaluate(async () => {
      const res = await fetch("/api/subject/project/project-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      return (await res.json()).items[0].project_id;
    });

    // 4. 在顶栏用户菜单修改壁纸与深色模式，验证弹窗样式独立且同步到桌面壁纸
    await topBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "账号与桌面设置" }).click();
    const osDialog = page.getByRole("dialog", { name: "账号与桌面设置" });
    await expect(osDialog).toBeVisible();
    await osDialog.getByRole("button", { name: "夜色" }).click();
    await osDialog.getByLabel("系统明暗模式").selectOption("dark");
    await osDialog.getByRole("button", { name: "保存桌面设置" }).click();
    await expect(osDialog.getByText("桌面账号与偏好已保存。")).toBeVisible();
    await osDialog.getByRole("button", { name: "关闭账号与桌面设置" }).click();

    await expect(page.locator("html")).toHaveAttribute("data-ghrah-color-mode", "dark");

    // 5. 锁定屏幕 -> 切换至夜色山湖锁屏，API 返回 423，输入密码后恢复 /desktop
    await topBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "锁定屏幕" }).click();
    const lockScreen = page.getByRole("region", { name: "桌面锁屏" });
    await expect(lockScreen).toBeVisible();
    await expect(lockScreen).toHaveAttribute("data-wallpaper", "night");
    await expect(lockScreen.locator("svg.obs-landscape")).toBeVisible();
    await expect(desktop).toHaveCount(0);

    const lockedStatus = await page.evaluate(async () => {
      const res = await fetch("/api/subject/project/project-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      return res.status;
    });
    expect(lockedStatus).toBe(423);

    await lockScreen.getByLabel("解锁密码").fill("alice1234");
    await lockScreen.getByRole("button", { name: "解锁桌面" }).click();
    await expect(desktop).toBeVisible();
    await expect(dock.getByRole("button", { name: "Subject", exact: true })).toBeEnabled();

    // 6. 切换用户并注册第二个桌面用户，打开窗口内 Subject 验证隔离
    await topBar.getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "切换用户" }).click();
    await expect(greeter).toBeVisible();
    await greeter.getByRole("button", { name: "创建新用户" }).click();
    await greeter.getByLabel("用户名").fill("bob");
    await greeter.getByLabel("显示名称（可选）").fill("鲍勃");
    await greeter.getByLabel("密码", { exact: true }).fill("bob12345");
    await greeter.getByLabel("确认密码").fill("bob12345");
    await greeter.getByRole("button", { name: "创建用户并进入桌面" }).click();

    await expect(desktop).toBeVisible();
    await expect(topBar.getByRole("button", { name: "桌面用户菜单" })).toContainText("鲍勃");
    await expect(page.locator("html")).not.toHaveAttribute("data-ghrah-color-mode", "dark");
    await dock.getByRole("button", { name: "Subject", exact: true }).click();
    await expect(subjectWin.getByRole("navigation", { name: "项目列表" })).not.toContainText("桌面私有项目");

    const denied = await page.evaluate(async (pid: string) => {
      const res = await fetch("/api/subject/project/project-get", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: pid }),
      });
      return { status: res.status, json: await res.json() };
    }, aliceProjectId);
    expect(denied.status).toBe(403);
    expect(denied.json.error).toBe("ACCESS_DENIED");
  } finally {
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
