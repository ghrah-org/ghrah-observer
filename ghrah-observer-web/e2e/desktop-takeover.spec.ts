import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { root, start, writeAgentconfManifest } from "./observer-runtime.ts";

test("从 /desktop 登录到基于 Subject 的 Agent 助手完成单窗、跨窗接管、审批拒绝、撤销与多轮续跑", async ({ page }) => {
  test.setTimeout(120000);
  const dir = await mkdtemp(join(tmpdir(), "ghrah-desktop-takeover-"));
  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");
  const receivedBodies: string[] = [];

  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    receivedBodies.push(JSON.stringify(JSON.parse(body)));
    const parsed = JSON.parse(body);
    const messages: { role: string; content: unknown }[] = Array.isArray(parsed.messages) ? parsed.messages : [];
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const text = typeof lastUser?.content === "string"
      ? lastUser.content
      : JSON.stringify(lastUser?.content ?? "");

    if (text.includes("测试停止生成")) {
      await new Promise(resolve => res.on("close", resolve));
      return;
    }
    if (text.includes("测试模型离线")) {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("unavailable");
      return;
    }
    let reply = "已收到指令。";
    if (text.includes("测试审批覆盖")) {
      reply = ["```desktop-actions", JSON.stringify({
        summary: "验证覆盖前的审批",
        steps: [{ target: "editor", action: "write_document", args: { text: "已自动覆盖测试文档" } }],
      }), "```"].join("\n");
    } else if (text.includes("帮我润色")) {
      reply = "初步需求说明";
    } else if (text.includes("把桌面壁纸切换为月夜")) {
      reply = [
        "准备将桌面壁纸切换为月夜。",
        "```desktop-actions",
        JSON.stringify({
          summary: "切换壁纸为月夜",
          continue: false,
          steps: [
            { target: "preferences", action: "set_wallpaper", args: { wallpaper: "night" }, reason: "切换到月夜壁纸" },
          ],
        }),
        "```",
      ].join("\n");
    } else if (text.includes("左右分屏并建项写回")) {
      reply = [
        "我将打开 Subject 与文本编辑器并左右分屏，在 Subject 创建项目「桌面协作测试」与 Room「需求评审」，并把整理结果写入编辑器。",
        "```desktop-actions",
        JSON.stringify({
          summary: "跨窗分屏、建项并写回编辑器",
          continue: false,
          steps: [
            { target: "desktop", action: "open_app", args: { app: "subject" }, reason: "打开 Subject 窗口" },
            { target: "desktop", action: "arrange_windows", args: { layout: "side-by-side", apps: ["subject", "editor"] }, reason: "左右分屏" },
            { target: "subject", action: "create_project", args: { name: "桌面协作测试", description: "由桌面助手创建" }, reason: "在 Subject 中创建项目" },
            { target: "subject", action: "create_room", args: { name: "需求评审" }, reason: "新建对话 Room" },
            { target: "editor", action: "write_document", args: { text: "整理后方案：已完成跨窗协同配置" }, reason: "将整理内容写回文本编辑器" },
          ],
        }),
        "```",
      ].join("\n");
    } else if (text.includes("[桌面执行回执]") && text.includes("editor.read_document")) {
      reply = [
        "已读取到编辑器原文，现在自动追加结论。",
        "```desktop-actions",
        JSON.stringify({
          summary: "追加自动总结到编辑器",
          continue: false,
          steps: [
            { target: "editor", action: "append_text", args: { text: "【助手自动总结】已核验编辑器原文并完成跨轮续跑。" }, reason: "把总结追加到编辑器" },
          ],
        }),
        "```",
      ].join("\n");
    } else if (text.includes("先读编辑器再自动追加总结")) {
      reply = [
        "我先读取文本编辑器当前内容，随后自动追加总结。",
        "```desktop-actions",
        JSON.stringify({
          summary: "读取编辑器当前正文",
          continue: true,
          steps: [
            { target: "editor", action: "read_document", args: {}, reason: "获取编辑器原文" },
          ],
        }),
        "```",
      ].join("\n");
    }

    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: reply } }],
    }));
  });

  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地模型端口不可用");

    await promisify(execFile)(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("local", "openai", sys.argv[2])
    config.create_model_endpoint("local", "desktop-model", "desktop-test-v1", "openai.chat_completions")
`, database, "http://127.0.0.1:" + address.port + "/v1"]);

    const manifestPath = await writeAgentconfManifest(dir, database);
    const manifestBody = await readFile(manifestPath, "utf8");
    await writeFile(
      manifestPath,
      manifestBody.replace(
        'style_root = "ghrah-web-style/dist"',
        `style_root = "ghrah-web-style/dist"\nauth_db_path = ${JSON.stringify(authDb)}`,
      ),
    );
    runtime = await start(manifestPath, join(dir, "control.sock"));
    const url = runtime.url;

    // 1. 登录 /desktop 并创建本机管理员 alice
    await page.addInitScript(() => {
      Object.defineProperty(window, "SpeechRecognition", { value: class {
        onresult!: (event: unknown) => void;
        onend!: () => void;
        start() {}
        abort() {}
        stop() {
          this.onresult({ results: [[{ transcript: "听写草稿" }]] });
          this.onend();
        }
      } });
    });
    await page.goto(`${url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await expect(greeter).toBeVisible();
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("显示名称（可选）").fill("爱丽丝");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    const desktop = page.locator("main.obs-desktop");
    await expect(desktop).toBeVisible();

    // 2. 直接输入首条消息，后台准备桌面会话
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const assistant = desktop.getByRole("complementary", { name: "九夏助手" });
    await expect(assistant).toBeVisible();
    await expect(assistant.getByRole("combobox")).toHaveCount(0);
    await expect(assistant.getByLabel("向九夏提问")).toBeFocused();
    await assistant.getByLabel("向九夏提问").fill("测试草稿");
    await page.keyboard.press("Escape");
    await expect(assistant).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await expect(assistant.getByLabel("向九夏提问")).toHaveValue("测试草稿");
    if (process.env.JIUXIA_SHOTS) {
      await assistant.getByLabel("向九夏提问").fill("");
      await page.screenshot({ animations: "disabled", path: join(process.env.JIUXIA_SHOTS, "launch.png") });
    }

    // 3. 单窗操作审批与拒绝（拒绝零副作用）
    const promptBox = assistant.getByLabel("向九夏提问");
    const sentIds: string[] = [];
    page.on("request", req => {
      if (req.url().endsWith("/api/project-room/messages")) sentIds.push(req.postDataJSON().client_request_id);
    });
    await page.route("**/api/project-room/messages", async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await expect(assistant.getByLabel("对话模型")).toContainText("desktop-model");
    await assistant.getByLabel("对话模型").click();
    await expect(assistant.getByRole("dialog", { name: "选择模型" })).toBeVisible();
    await page.keyboard.press("Escape");
    await promptBox.fill("");
    if (process.env.JX_SHOTS) await assistant.screenshot({ path: join(process.env.JX_SHOTS, "blank.png") });
    await assistant.getByRole("button", { name: "语音输入" }).click();
    await assistant.getByRole("button", { name: "开始听写" }).click();
    await assistant.getByRole("button", { name: "结束听写" }).click();
    await expect(promptBox).toHaveValue("听写草稿");
    expect(sentIds).toHaveLength(0);
    await promptBox.fill("请把桌面壁纸切换为月夜");
    await promptBox.press("Enter");
    await expect(assistant.getByRole("alert")).toContainText("重新发送", { timeout: 20000 });
    await expect(promptBox).toHaveValue("请把桌面壁纸切换为月夜");
    await assistant.getByRole("button", { name: "发送指令" }).click();
    const rejectPlan = assistant.getByRole("region", { name: "桌面接管操作计划" }).first();
    await expect(rejectPlan).toBeVisible({ timeout: 20000 });
    expect(sentIds).toHaveLength(2);
    expect(sentIds[0]).toBe(sentIds[1]);
    expect(receivedBodies).toHaveLength(1);
    await expect(rejectPlan).toContainText("切换桌面壁纸");
    await expect(rejectPlan).not.toContainText("preferences.set_wallpaper");
    if (process.env.JIUXIA_SHOTS) await page.screenshot({ animations: "disabled", path: join(process.env.JIUXIA_SHOTS, "confirm.png") });
    await rejectPlan.getByRole("button", { name: "拒绝" }).click();
    await expect(rejectPlan).toContainText("已拒绝");

    // 校验后端收到附带真实桌面能力上下文的请求
    expect(receivedBodies.some((raw) => raw.includes("OBSERVER_DESKTOP_CONTEXT") && raw.includes("set_wallpaper"))).toBe(true);

    // 4. 打开文本编辑器，发送选区引用芯片到助手，再执行多步跨窗接管 + 撤销
    const dock = desktop.getByRole("navigation", { name: "Dock" });
    await dock.getByRole("button", { name: "文本编辑器", exact: true }).click();
    const editorWin = desktop.locator('.obs-window[aria-label="文本编辑器"]');
    await expect(editorWin).toBeVisible();
    const textarea = editorWin.getByRole("textbox", { name: "本地文本" });
    await textarea.fill("原始需求草稿：需要打通跨窗口交互");
    await textarea.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 6));
    await editorWin.getByRole("button", { name: "发送选区到助手" }).click();
    const chips = assistant.getByRole("region", { name: "待发送的跨窗引用上下文" });
    await expect(chips).toContainText("原始需求草稿");

    await assistant.getByRole("button", { name: /移除引用/ }).click();
    await expect(chips).toHaveCount(0);
    await assistant.getByLabel("关闭九夏").click();
    await textarea.focus();
    await page.keyboard.press("Control+k");
    await expect(chips).toContainText("原始需求草稿");
    await promptBox.fill("帮我润色");
    await promptBox.press("Enter");
    await expect(assistant.getByText("初步需求说明")).toBeVisible({ timeout: 15000 });
    await expect(assistant).not.toHaveClass(/is-expanded/);
    expect(receivedBodies.at(-1)).toContain("原始需求草稿");
    expect(receivedBodies.at(-1)).not.toContain("需要打通跨窗口交互");
    if (process.env.JIUXIA_SHOTS) await page.screenshot({ animations: "disabled", path: join(process.env.JIUXIA_SHOTS, "reply.png") });
    await assistant.getByRole("button", { name: "用回复替换选区" }).click();
    await expect(textarea).toHaveValue("初步需求说明：需要打通跨窗口交互");
    await assistant.getByRole("button", { name: "撤销本批操作" }).click();
    await expect(textarea).toHaveValue("原始需求草稿：需要打通跨窗口交互");
    await page.setViewportSize({ width: 1800, height: 980 });
    await promptBox.fill("请左右分屏并建项写回");
    await assistant.getByRole("button", { name: "发送指令" }).click();
    const crossPlan = assistant.getByRole("region", { name: "桌面接管操作计划" }).nth(2);
    await expect(crossPlan).toBeVisible({ timeout: 20000 });
    if (process.env.JX_SHOTS) await assistant.screenshot({ path: join(process.env.JX_SHOTS, "aside.png") });
    await crossPlan.getByRole("button", { name: "批准并执行" }).click();
    if (process.env.JIUXIA_SHOTS) {
      await expect(assistant.getByRole("button", { name: "停止接管" })).toBeVisible();
      await expect(crossPlan.getByText(/已按 .* 排布/)).toBeVisible();
      await page.screenshot({ animations: "disabled", path: join(process.env.JIUXIA_SHOTS, "task.png") });
    }
    await expect(crossPlan).toContainText("已执行", { timeout: 20000 });

    // 验证跨窗口真实效果：Subject 与文本编辑器双窗均已打开，Subject 已创建项目和 Room，编辑器已更新文本
    const subjectWin = desktop.locator('.obs-window[aria-label="Subject"]');
    await expect(subjectWin).toBeVisible();
    await expect(subjectWin).toContainText("桌面协作测试");
    await expect(subjectWin).toContainText("需求评审");
    await expect(textarea).toHaveValue("整理后方案：已完成跨窗协同配置");

    if (process.env.JIUXIA_SHOTS) await page.screenshot({ animations: "disabled", path: join(process.env.JIUXIA_SHOTS, "result.png") });
    // 一键撤销恢复文本编辑器原稿
    await crossPlan.getByRole("button", { name: "仅撤销可恢复的操作" }).click();
    await expect(crossPlan).toContainText("已撤销");
    await expect(textarea).toHaveValue("原始需求草稿：需要打通跨窗口交互");

    // 5. 自动接管模式多轮 read -> observation -> append 续跑
    await assistant.getByRole("button", { name: "操作审批" }).click();
    const approvals = assistant.getByRole("group", { name: "桌面操作审批" });
    await expect(approvals.getByRole("radio")).toHaveCount(3);
    await expect(approvals.getByLabel("请求批准")).toBeChecked();
    await page.keyboard.press("ArrowUp");
    await expect(approvals.getByLabel("完全访问权限")).toBeFocused();
    await expect(approvals.getByLabel("请求批准")).toBeChecked();
    await page.keyboard.press("Escape");
    await assistant.getByRole("button", { name: "操作审批" }).click();
    await approvals.getByText("帮我批准", { exact: true }).click();
    await expect(assistant.getByRole("button", { name: "操作审批" })).toHaveText("帮我批准");
    await promptBox.fill("请先读编辑器再自动追加总结");
    await assistant.getByRole("button", { name: "发送指令" }).click();
    await expect(textarea).toHaveValue(
      /原始需求草稿：需要打通跨窗口交互[\s\S]*【助手自动总结】已核验编辑器原文并完成跨轮续跑。/,
      { timeout: 25000 },
    );

    // 相同的覆盖操作在「帮我批准」中须确认，在「完全访问权限」中直接执行。
    await promptBox.fill("测试审批覆盖一次");
    await promptBox.press("Enter");
    const overwrite = assistant.getByRole("region", { name: "桌面接管操作计划" }).filter({ hasText: "验证覆盖前的审批" });
    await expect(overwrite.first()).toContainText("待确认", { timeout: 15000 });
    await expect(textarea).not.toHaveValue("已自动覆盖测试文档");
    await overwrite.first().getByText("拒绝", { exact: true }).click();
    await assistant.getByRole("button", { name: "操作审批" }).click();
    await approvals.getByText("完全访问权限", { exact: true }).click();
    await assistant.getByRole("button", { name: "操作审批" }).click();
    await expect(approvals.getByLabel("完全访问权限")).toBeChecked();
    if (process.env.JIUXIA_APPROVAL_SHOT) {
      await approvals.screenshot({ animations: "disabled", path: process.env.JIUXIA_APPROVAL_SHOT });
    }
    await assistant.getByRole("button", { name: "操作审批" }).click();
    await expect(assistant.getByRole("button", { name: "操作审批" })).toHaveText("完全访问");
    await promptBox.fill("测试审批覆盖两次");
    await promptBox.press("Enter");
    await expect(textarea).toHaveValue("已自动覆盖测试文档", { timeout: 15000 });
    await expect(overwrite.last()).toContainText("已执行");
    await expect(assistant.getByRole("button", { name: "添加文件或图片" })).toBeVisible();
    await expect(assistant.locator(".jx-context")).toHaveCount(0);

    // 失败轮次可以恢复原问题，不能直接回填运行协议或自动重放。
    await promptBox.fill("测试模型离线");
    await promptBox.press("Enter");
    await expect(assistant.getByRole("alert").last()).toContainText("未能取得模型回复", { timeout: 15000 });
    await assistant.getByText("放回输入框").last().click();
    await expect(promptBox).toHaveValue("测试模型离线");
    await assistant.getByText("查看模型设置").last().click();
    await expect(assistant.getByRole("dialog", { name: "选择模型" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(promptBox).toHaveValue("测试模型离线");

    // 6. 刷新页面后，已拒绝/已执行的接管记录通过 /observer/desktop/audit 持久化保留且不重复执行
    await page.reload();
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    await assistant.getByLabel("展开对话记录").click();
    await expect(assistant.getByRole("region", { name: "桌面接管操作计划" }).first()).toContainText("已拒绝", { timeout: 15000 });
    await assistant.getByRole("button", { name: "操作审批" }).click();
    await expect(approvals.getByLabel("请求批准")).toBeChecked();
    await assistant.getByRole("button", { name: "操作审批" }).click();

    // 7. 切换到新用户 bob，确认 Subject 会话与桌面接管审计严格隔离
    await desktop.locator(".obs-bar").getByRole("button", { name: "桌面用户菜单" }).click();
    await page.getByRole("menuitem", { name: "切换用户" }).click();
    await expect(greeter).toBeVisible();
    await greeter.getByRole("button", { name: "创建新用户" }).click();
    await greeter.getByLabel("用户名").fill("bob");
    await greeter.getByLabel("显示名称（可选）").fill("鲍勃");
    await greeter.getByLabel("密码", { exact: true }).fill("bob12345");
    await greeter.getByLabel("确认密码").fill("bob12345");
    await greeter.getByRole("button", { name: "创建用户并进入桌面" }).click();

    await desktop.getByRole("button", { name: "打开九夏" }).click();
    await page.setViewportSize({ width: 390, height: 760 });
    await expect(assistant).toBeVisible();
    expect(await assistant.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await assistant.getByLabel("展开对话记录").click();
    await expect(assistant.getByText(/还没有对话/)).toBeVisible();
    await promptBox.fill("只聊一句");
    await promptBox.press("Enter");
    await expect(assistant.getByText("已收到指令。")).toBeVisible({ timeout: 20000 });
    await expect(assistant.getByText("请把桌面壁纸切换为月夜")).toHaveCount(0);
    await expect(assistant.getByLabel("对话模型")).toHaveText("desktop-test-v1");
    await assistant.getByLabel("关闭九夏").click();
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    await assistant.getByRole("button", { name: "操作审批" }).click();
    await approvals.getByText("完全访问权限", { exact: true }).click();
    await expect(assistant.getByLabel("对话模型")).toHaveText("desktop-test-v1");
    await promptBox.fill("帮我整理这份文档");
    if (process.env.JX_SHOTS) await assistant.screenshot({ path: join(process.env.JX_SHOTS, "narrow.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    if (process.env.JX_SHOTS) {
      await assistant.screenshot({ path: join(process.env.JX_SHOTS, "full.png") });
      await page.screenshot({ path: join(process.env.JX_SHOTS, "desktop.png") });
    }
    await promptBox.fill("测试停止生成");
    await promptBox.press("Enter");
    const stop = assistant.getByRole("button", { name: "停止生成" });
    await expect(stop).toBeEnabled({ timeout: 10000 });
    if (process.env.JX_SHOTS) await assistant.screenshot({ path: join(process.env.JX_SHOTS, "running.png") });
    await stop.click();
    await expect(assistant.getByText("已停止生成")).toBeVisible({ timeout: 8000 });
    const bobAudit = await page.evaluate(async () => {
      const res = await fetch("/observer/desktop/audit");
      return res.json();
    });
    expect(bobAudit.items).toEqual([]);
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("服务端桌面控制接口实时推送窗口，且助手可跨窗借入 Room 并双向传递文本", async ({ page }) => {
  test.setTimeout(120000);
  const dir = await mkdtemp(join(tmpdir(), "ghrah-desktop-lend-takeover-"));
  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");

  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const reply = JSON.stringify(JSON.parse(body)).includes("借入 Room 并传递编辑器复核结论") ? [
      "准备将 Subject 的 Room 跨窗借入文本编辑器，并写入文本后引用回 Room 草稿。",
      "```desktop-actions",
      JSON.stringify({
        summary: "跨窗借入 Room 并传递编辑器内容",
        continue: false,
        steps: [
          { target: "desktop", action: "lend_tab", args: { from_app: "subject", to_app: "editor" }, reason: "借入当前 Subject Room 标签" },
          { target: "editor", action: "write_document", args: { text: "跨窗口参数复核：公差 ±0.02mm 已确认" }, reason: "写入复核结论" },
          { target: "editor", action: "send_selection_to_room", args: {}, reason: "将编辑器结论引用到借入的 Room 草稿" },
        ],
      }),
      "```",
    ].join("\n") : "准备就绪";
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: reply } }],
    }));
  });

  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地模型端口不可用");
    await promisify(execFile)(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("local", "openai", sys.argv[2])
    config.create_model_endpoint("local", "lend-model", "lend-v1", "openai.chat_completions")
`, database, "http://127.0.0.1:" + address.port + "/v1"]);

    const manifestPath = await writeAgentconfManifest(dir, database);
    const manifestBody = await readFile(manifestPath, "utf8");
    await writeFile(
      manifestPath,
      manifestBody.replace(
        'style_root = "ghrah-web-style/dist"',
        `style_root = "ghrah-web-style/dist"\nauth_db_path = ${JSON.stringify(authDb)}`,
      ),
    );
    runtime = await start(manifestPath, join(dir, "control.sock"));
    const url = runtime.url;

    await page.goto(`${url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    const desktop = page.locator("main.obs-desktop");
    await expect(desktop).toBeVisible();
    await expect(desktop.getByRole("navigation", { name: "Dock" }).getByRole("button", { name: "Subject", exact: true })).toBeEnabled();

    // 1. 通过服务端控制接口 /observer/desktop/sessions/{id}/command 实时推送打开桌面设置窗口
    const pushOk = await page.evaluate(async () => {
      const listRes = await fetch("/observer/desktop/sessions");
      const list = await listRes.json();
      const deskId: string = list.items[0].desktop;
      const cmdRes = await fetch(`/observer/desktop/sessions/${deskId}/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "launch", target: "@preferences" }),
      });
      return cmdRes.ok;
    });
    expect(pushOk).toBe(true);
    await expect(desktop.locator('.obs-window[aria-label="桌面设置"]')).toBeVisible();

    // 2. 在 Subject 中打开一个真实 Room，由桌面助手执行 lend_tab + write_document + send_selection_to_room
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const assistant = desktop.getByRole("complementary", { name: "九夏助手" });
    await assistant.getByLabel("向九夏提问").fill("准备工作");
    await assistant.getByRole("button", { name: "发送指令" }).click();
    await expect(assistant.getByText("准备就绪")).toBeVisible({ timeout: 20000 });
    await assistant.getByRole("button", { name: "关闭九夏" }).click();

    await desktop.getByRole("navigation", { name: "Dock" }).getByRole("button", { name: "Subject", exact: true }).click();
    const subjectWin = desktop.locator('.obs-window[aria-label="Subject"]');
    await subjectWin.getByRole("button", { name: "桌面助手", exact: true }).click();
    await subjectWin.locator(".room-list-row").first().click();
    await expect(subjectWin.getByLabel("消息", { exact: true })).toBeVisible();

    await page.keyboard.press("Control+k");
    await assistant.getByLabel("向九夏提问").fill("借入 Room 并传递编辑器复核结论");
    await assistant.getByRole("button", { name: "发送指令" }).click();
    const plan = assistant.getByRole("region", { name: "桌面接管操作计划" }).first();
    await expect(plan).toBeVisible({ timeout: 20000 });
    await plan.getByRole("button", { name: "批准并执行" }).click();
    await expect(plan).toContainText("已执行", { timeout: 20000 });

    const editorWin = desktop.locator('.obs-window[aria-label="文本编辑器"]');
    const guest = editorWin.getByRole("complementary", { name: "借入内容" });
    await expect(guest).toBeVisible();
    await expect(guest.getByLabel("消息", { exact: true })).toHaveValue("> 跨窗口参数复核：公差 ±0.02mm 已确认");
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
