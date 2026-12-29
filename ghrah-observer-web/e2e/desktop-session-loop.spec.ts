import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { root, start, writeAgentconfManifest } from "./observer-runtime.ts";

const execute = promisify(execFile);

test("附件上传重试与历史回读、上下文压缩、新建与切换独立分支对话完整闭环", async ({ page }) => {
  test.setTimeout(120000);
  const rawDir = await mkdtemp(join(tmpdir(), "ghrah-desktop-session-"));
  const dir = await realpath(rawDir);
  const wsDir = join(dir, "docs");
  await mkdir(wsDir, { recursive: true });
  await writeFile(join(wsDir, "readme.md"), "# 工作区说明\n", "utf8");

  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");
  const prompts: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];

  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    prompts.push(parsed);
    const allText = JSON.stringify(parsed.messages ?? []);
    const lastUser = [...(parsed.messages ?? [])].reverse().find((m: { role: string }) => m.role === "user");
    const userText = JSON.stringify(lastUser?.content ?? "");
    const reply = userText.includes("请总结附件里的信息")
      ? "已收到你的图片和文本附件，核心要点为：上线前需完成回读验收。"
      : userText.includes("新对话独立性验证")
        ? "这是新对话里的第一条回复。"
        : allText.includes("压缩") || allText.includes("摘要")
          ? "摘要：用户上传了图片与需求说明并完成核对。"
          : "已收到消息。";
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: reply } }],
      usage: { prompt_tokens: 320, completion_tokens: 48, total_tokens: 368 },
    }));
  });

  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地模型端口不可用");

    await execute(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
from agentconf.models.capabilities import LLMCapabilities
from agentconf.models.capability_profile import CapabilityProfile
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("local", "openai", sys.argv[2])
    capability = config.catalog_create(CapabilityProfile.from_capabilities(
        model_key="local/vision-session", display_name="多模态会话测试模型", model_type="llm",
        capabilities=LLMCapabilities(
            supports_vision=True, input_modalities=["text", "image"],
            context_window=16000, max_output_tokens=2000,
        ),
    ))
    config.create_model_endpoint(
        "local", "vision-ep", "vision-v1", "openai.chat_completions",
        capabilities_key=capability.model_key,
    )
`, database, `http://127.0.0.1:${address.port}/v1`]);

    const manifestPath = await writeAgentconfManifest(dir, database);
    const manifestBody = await readFile(manifestPath, "utf8");
    await writeFile(
      manifestPath,
      manifestBody.replace(
        'style_root = "ghrah-web-style/dist"',
        `style_root = "ghrah-web-style/dist"\nauth_db_path = ${JSON.stringify(authDb)}`,
      ),
    );
    const prevHostRoot = process.env.GHRAH_DESKTOP_HOST_ROOT;
    const prevPickFolder = process.env.GHRAH_DESKTOP_PICK_FOLDER;
    process.env.GHRAH_DESKTOP_HOST_ROOT = dir;
    process.env.GHRAH_DESKTOP_PICK_FOLDER = "__UNSUPPORTED__";
    try {
      runtime = await start(manifestPath, join(dir, "control.sock"));
    } finally {
      if (prevHostRoot === undefined) delete process.env.GHRAH_DESKTOP_HOST_ROOT;
      else process.env.GHRAH_DESKTOP_HOST_ROOT = prevHostRoot;
      if (prevPickFolder === undefined) delete process.env.GHRAH_DESKTOP_PICK_FOLDER;
      else process.env.GHRAH_DESKTOP_PICK_FOLDER = prevPickFolder;
    }

    await page.goto(`${runtime.url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    const desktop = page.locator("main.obs-desktop");
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const assistant = desktop.getByRole("complementary", { name: "九夏助手" });
    await expect(assistant).toBeVisible();

    // 1. 通过「选择项目」弹窗测试无原生弹窗时的可视化目录浏览回退，并验证「＋」已收口为单一添加附件按钮
    const locBar = assistant.getByRole("region", { name: "当前工作位置" });
    await locBar.getByRole("button", { name: "选择项目" }).click();
    const projectDialog = assistant.getByRole("dialog", { name: "创建项目" });
    await expect(projectDialog).toBeVisible();
    await projectDialog.getByRole("button", { name: "添加" }).click();
    const folderBrowser = projectDialog.getByRole("region", { name: "本机文件夹浏览器" });
    await expect(folderBrowser).toBeVisible({ timeout: 10000 });
    await folderBrowser.getByRole("button", { name: "选择文件夹 docs" }).click();
    await expect(projectDialog.getByLabel("项目名称")).toHaveValue("docs");
    await projectDialog.getByRole("button", { name: "创建项目" }).click();
    await expect(projectDialog).toHaveCount(0, { timeout: 20000 });
    await expect(locBar.getByRole("button", { name: "工作位置" })).toContainText("docs");

    await expect(assistant.getByRole("button", { name: "添加文件或图片" })).toBeVisible();
    await expect(assistant.locator(".jx-context")).toHaveCount(0);

    // 2. 通过「＋」上传文本附件（模拟一次 503 并点重试）与图片附件
    await page.route("**/attachment-upload?**", (route) => route.fulfill({ status: 503 }), { times: 1 });
    const fileInput = assistant.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: "brief.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("上线前需完成回读验收", "utf8"),
    });
    const draftAtts = assistant.getByRole("region", { name: "待发送的附件" });
    await expect(draftAtts).toBeVisible();
    await expect(draftAtts.getByRole("button", { name: "重试上传" })).toBeVisible({ timeout: 10000 });
    await draftAtts.getByRole("button", { name: "重试上传" }).click();
    await expect(draftAtts.getByRole("button", { name: "重试上传" })).toHaveCount(0, { timeout: 10000 });

    const pngBase64 = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 16;
      c.height = 16;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#2b6cb0";
      ctx.fillRect(0, 0, 16, 16);
      return c.toDataURL("image/png").split(",")[1]!;
    });
    await fileInput.setInputFiles({
      name: "preview.png",
      mimeType: "image/png",
      buffer: Buffer.from(pngBase64, "base64"),
    });
    await expect(draftAtts.getByRole("img", { name: "preview.png" })).toBeVisible({ timeout: 10000 });
    await expect(assistant.getByRole("button", { name: "发送指令" })).toBeEnabled({ timeout: 10000 });

    // 发送带双附件的消息
    const promptBox = assistant.getByLabel("向九夏提问");
    await promptBox.fill("请总结附件里的信息");
    await promptBox.press("Enter");
    await expect(assistant.getByText(/上线前需完成回读验收/)).toBeVisible({ timeout: 20000 });
    await expect(draftAtts).toHaveCount(0);

    // 校验模型真实收到图片块与文本文件内容
    const sentPayload = JSON.stringify(prompts.at(-1)?.messages ?? []);
    expect(sentPayload).toContain("image_url");
    expect(sentPayload).toContain("上线前需完成回读验收");

    // 刷新页面后展开历史，确认历史消息仍回读展示图片与文件附件
    await page.reload();
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const reloaded = desktop.getByRole("complementary", { name: "九夏助手" });
    await reloaded.getByLabel("展开对话记录").click();
    const historyAtts = reloaded.getByRole("region", { name: "消息附件" });
    await expect(historyAtts).toBeVisible({ timeout: 15000 });
    await expect(historyAtts).toContainText("brief.txt", { timeout: 15000 });
    await expect(historyAtts.getByRole("img", { name: "preview.png" })).toBeVisible({ timeout: 15000 });

    // 3. 在输入框输入 / 弹出斜杠命令列表，通过 /compact 直接触发上下文压缩（不发给模型）
    const reloadedInput = reloaded.getByLabel("向九夏提问");
    const promptsBeforeCompact = prompts.length;
    await reloadedInput.fill("/");
    const slashMenu = reloaded.getByRole("listbox", { name: "快捷命令" });
    await expect(slashMenu).toBeVisible();
    await expect(slashMenu).toContainText("/compact");
    await expect(slashMenu).toContainText("/new");
    await reloadedInput.fill("/compact");
    await reloadedInput.press("Enter");
    await expect(reloaded.getByRole("status")).toContainText(/压缩|历史/, { timeout: 15000 });
    await expect(reloadedInput).toHaveValue("");
    expect(prompts.slice(promptsBeforeCompact).some((p) => JSON.stringify(p).includes("/compact"))).toBe(false);

    // 4. 在左侧历史栏点击「新对话」：不落空记录、重复点仍只保留一条，发送首条消息后再落库，切换历史不重排
    const historyNav = reloaded.getByRole("navigation", { name: "历史对话" });
    await expect(historyNav).toBeVisible();
    await expect(historyNav).toContainText("请总结附件里的信息", { timeout: 10000 });
    await expect(historyNav).not.toContainText("输入 /compact");
    await historyNav.getByRole("button", { name: "新建对话" }).click();
    await historyNav.getByRole("button", { name: "新建对话" }).click();
    await expect(historyNav.locator(".jx-hist-btn", { hasText: "新对话" })).toHaveCount(1);
    await expect(reloaded.getByText(/还没有对话/)).toBeVisible({ timeout: 15000 });
    await expect(reloaded.getByRole("button", { name: "工作位置" })).toContainText("docs");
    await expect(historyNav).toContainText("请总结附件里的信息");

    // 未发消息直接切回旧对话，不会残留空白记录
    await historyNav.locator(".jx-hist-btn", { hasText: "请总结附件里的信息" }).click();
    await expect(reloaded.getByText(/上线前需完成回读验收/)).toBeVisible({ timeout: 15000 });
    await expect(historyNav.locator(".jx-hist-btn", { hasText: "新对话" })).toHaveCount(0);

    // 再次点「新对话」并发送首条消息，落成独立分支对话
    await historyNav.getByRole("button", { name: "新建对话" }).click();
    const promptCountBefore = prompts.length;
    await reloadedInput.fill("新对话独立性验证");
    await reloadedInput.press("Enter");
    await expect(reloaded.getByText("这是新对话里的第一条回复。")).toBeVisible({ timeout: 20000 });
    await expect(historyNav).toContainText("新对话独立性验证", { timeout: 10000 });

    // 确认新对话分支未混入上一对话的附件消息
    const newSessionPayload = JSON.stringify(prompts[promptCountBefore]?.messages ?? []);
    expect(newSessionPayload).toContain("新对话独立性验证");
    expect(newSessionPayload).not.toContain("请总结附件里的信息");

    // 切换不同历史时顺序保持不变
    const orderBeforeClick = await historyNav.locator(".jx-hist-btn strong").allTextContents();
    await historyNav.locator(".jx-hist-btn", { hasText: "请总结附件里的信息" }).click();
    await expect(reloaded.getByText(/上线前需完成回读验收/)).toBeVisible({ timeout: 15000 });
    const orderAfterClickOld = await historyNav.locator(".jx-hist-btn strong").allTextContents();
    expect(orderAfterClickOld).toEqual(orderBeforeClick);

    await historyNav.locator(".jx-hist-btn", { hasText: "新对话独立性验证" }).click();
    await expect(reloaded.getByText("这是新对话里的第一条回复。")).toBeVisible({ timeout: 15000 });
    const orderAfterClickNew = await historyNav.locator(".jx-hist-btn strong").allTextContents();
    expect(orderAfterClickNew).toEqual(orderBeforeClick);

    await page.reload();
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const afterReload = desktop.getByRole("complementary", { name: "九夏助手" });
    await afterReload.getByLabel("展开对话记录").click();
    await expect(afterReload.getByText("这是新对话里的第一条回复。")).toBeVisible({ timeout: 15000 });
    await expect(afterReload.getByRole("navigation", { name: "历史对话" })).toContainText("请总结附件里的信息", { timeout: 10000 });
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("运行中展示四点指示器且不重复暂停按钮，支持 Enter 打断开启下一轮、Shift+Enter 待发队列与 Markdown 富文本输出", async ({ page }) => {
  test.setTimeout(120000);
  const rawDir = await mkdtemp(join(tmpdir(), "ghrah-desktop-midturn-"));
  const dir = await realpath(rawDir);
  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");

  let releaseFirstTurn: (() => void) | null = null;
  const seenPrompts: string[] = [];
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body) as {
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    const lastUser = [...(parsed.messages ?? [])].reverse().find((m) => m.role === "user");
    const userText = typeof lastUser?.content === "string"
      ? lastUser.content
      : JSON.stringify(lastUser?.content ?? "");
    seenPrompts.push(userText);

    if (userText.includes("帮我整理 Blender 下载说明")) {
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        releaseFirstTurn = done;
        req.once("close", done);
        setTimeout(done, 20000);
      });
      if (req.destroyed || res.writableEnded) return;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "首轮已完成。" } }],
      }));
      return;
    }

    if (userText.includes("顺便给我一条排队任务")) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "排队任务已顺次完成。" } }],
      }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{
        message: {
          role: "assistant",
          content: [
            "已按新指令收窄到 macOS，生成**《Blender下载指引.txt》**。",
            "",
            "- **官方免费下载**（blender.org/download）",
            "- 查看 [Blender 官网](https://www.blender.org/download/)",
          ].join("\n"),
        },
      }],
    }));
  });

  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地模型端口不可用");

    await execute(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("local", "openai", sys.argv[2])
    config.create_model_endpoint("local", "midturn-ep", "midturn-v1", "openai.chat_completions")
`, database, `http://127.0.0.1:${address.port}/v1`]);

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

    await page.goto(`${runtime.url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    const desktop = page.locator("main.obs-desktop");
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const assistant = desktop.getByRole("complementary", { name: "九夏助手" });
    const promptBox = assistant.getByLabel("向九夏提问");

    await promptBox.fill("帮我整理 Blender 下载说明");
    await promptBox.press("Enter");

    // 1. 运行中展示四点指示器、单一底部停止按钮，不出现「暂停本轮」与冗余提示文案
    await expect(assistant.locator(".jx-dots").first()).toBeVisible({ timeout: 15000 });
    await expect(assistant.getByRole("button", { name: "停止生成" })).toBeVisible();
    await expect(assistant.getByRole("button", { name: "暂停本轮" })).toHaveCount(0);
    await expect(promptBox).not.toHaveAttribute("placeholder", /补充当前任务/);

    // 2. 运行中 Shift+Enter 加入输入框上方的「待发送消息」队列，支持编辑放回再入队
    await promptBox.fill("顺便给我一条排队任务");
    await promptBox.press("Shift+Enter");
    const queueTray = assistant.getByRole("region", { name: "待发送消息" });
    await expect(queueTray).toBeVisible();
    await expect(queueTray).toContainText("顺便给我一条排队任务");
    await expect(promptBox).toHaveValue("");

    await queueTray.getByRole("button", { name: "编辑待发消息" }).click();
    await expect(queueTray).toHaveCount(0);
    await expect(promptBox).toHaveValue("顺便给我一条排队任务");
    await promptBox.fill("顺便给我一条排队任务（已编辑）");
    await promptBox.press("Shift+Enter");
    await expect(queueTray).toContainText("顺便给我一条排队任务（已编辑）");

    // 3. 运行中 Enter 直接打断上一轮并开启下一轮会话（不出现「待补充到本轮/已补充到本轮」文案）
    await promptBox.fill("改成只看 macOS 版本");
    await promptBox.press("Enter");

    const mdStrong = assistant.locator(".jx-md strong", { hasText: "《Blender下载指引.txt》" });
    await expect(mdStrong).toBeVisible({ timeout: 25000 });
    await expect(assistant.locator(".jx-md strong", { hasText: "官方免费下载" })).toBeVisible();
    const bareLink = assistant.locator('a.jx-md-link[href="https://blender.org/download"]');
    await expect(bareLink).toBeVisible();
    await expect(bareLink).toHaveAttribute("target", "_blank");
    await expect(assistant.getByText(/待补充到本轮|已补充到本轮|已排队 · 等待当前轮次完成/)).toHaveCount(0);

    // 4. 新一轮完成后，待发送队列自动发出并完成
    await expect(assistant.getByText("排队任务已顺次完成。")).toBeVisible({ timeout: 25000 });
    await expect(queueTray).toHaveCount(0);
    expect(seenPrompts.some((p) => p.includes("改成只看 macOS 版本"))).toBe(true);
    expect(seenPrompts.some((p) => p.includes("顺便给我一条排队任务（已编辑）"))).toBe(true);

    // 5. 不刷新页面直接核对历史并新建对话：首轮创建的对话必须保留在左侧历史栏中，切回可继续查看
    const expandBtn = assistant.getByLabel("展开对话记录");
    if (await expandBtn.count()) await expandBtn.click();
    const historyNav = assistant.getByRole("navigation", { name: "历史对话" });
    await expect(historyNav).toContainText("帮我整理 Blender 下载说明", { timeout: 10000 });
    await historyNav.getByRole("button", { name: "新建对话" }).click();
    await expect(historyNav.locator(".jx-hist-btn", { hasText: "新对话" })).toHaveCount(1);
    await expect(historyNav.locator(".jx-hist-btn", { hasText: "帮我整理 Blender 下载说明" })).toHaveCount(1);
    await historyNav.locator(".jx-hist-btn", { hasText: "帮我整理 Blender 下载说明" }).click();
    await expect(assistant.getByText("排队任务已顺次完成。")).toBeVisible({ timeout: 10000 });
  } finally {
    releaseFirstTurn?.();
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("历史轮次分叉继承祖先上下文、隔离原分支后续对话，并在模型菜单展示上下文占用与用量", async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), "ghrah-desktop-fork-"));
  const database = join(dir, "agentconf.db");
  const authDb = join(dir, "observer-auth.sqlite3");
  const receivedHistories: { prompt: string; fullHistory: string }[] = [];

  const model = createServer(async (req, res) => {
    const body = JSON.parse(await new Promise<string>((resolve) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => resolve(raw));
    })) as { messages?: { role?: string; content?: unknown }[] };
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const fullHistory = msgs.map((m) => `${m.role}:${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`).join("\n");
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const prompt = typeof lastUser?.content === "string" ? lastUser.content : "";
    receivedHistories.push({ prompt, fullHistory });

    if (prompt.includes("ALPHA-7")) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "已记住暗号 ALPHA-7。\n\n" + "记录背景细节。".repeat(120) } }],
        usage: { prompt_tokens: 1200, completion_tokens: 240, total_tokens: 1440 },
      }));
      return;
    }
    if (prompt.includes("BETA-9")) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "已追加干扰项 BETA-9。\n\n" + "补充说明段落。".repeat(80) } }],
        usage: { prompt_tokens: 2650, completion_tokens: 180, total_tokens: 2830 },
      }));
      return;
    }
    const knowsAlpha = fullHistory.includes("ALPHA-7");
    const knowsBeta = fullHistory.includes("BETA-9");
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{
        message: {
          role: "assistant",
          content: `当前分支记忆核对：ALPHA=${knowsAlpha ? "有" : "无"}，BETA=${knowsBeta ? "有" : "无"}。`,
        },
      }],
      usage: { prompt_tokens: 680, completion_tokens: 60, total_tokens: 740 },
    }));
  });

  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地模型端口不可用");

    await execute(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
from agentconf.models.capability_profile import CapabilityProfile
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("local", "openai", sys.argv[2])
    profile = config.catalog_create(
        CapabilityProfile(
            model_key="local/fork-budget",
            display_name="分叉上下文预算",
            max_context_length=14000,
            max_output_length=1024,
        )
    )
    config.create_model_endpoint(
        "local", "fork-ep", "fork-v1", "openai.chat_completions",
        capabilities_key=profile.model_key,
    )
`, database, `http://127.0.0.1:${address.port}/v1`]);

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

    await page.goto(`${runtime.url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    const desktop = page.locator("main.obs-desktop");
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const assistant = desktop.getByRole("complementary", { name: "九夏助手" });
    const expandBtn = assistant.getByLabel("展开对话记录");
    if (await expandBtn.count()) await expandBtn.click();
    const promptBox = assistant.getByLabel("向九夏提问");

    // 1. 第一轮：低占用不显示预警横条
    await promptBox.fill("记住暗号 ALPHA-7");
    await promptBox.press("Enter");
    await expect(assistant.getByText(/已记住暗号 ALPHA-7。/)).toBeVisible({ timeout: 20000 });
    await expect(assistant.getByRole("status", { name: "上下文占用提醒" })).toHaveCount(0);

    // 2. 第二轮：高输入占用（>=75%）触发轻量提醒横条，并在模型菜单展示上下文占用与近 7 天用量
    await promptBox.fill("再记住干扰项 BETA-9");
    await promptBox.press("Enter");
    await expect(assistant.getByText(/已追加干扰项 BETA-9/)).toBeVisible({ timeout: 20000 });
    const ctxAlert = assistant.getByRole("status", { name: "上下文占用提醒" });
    await expect(ctxAlert).toBeVisible({ timeout: 10000 });
    await expect(ctxAlert).toContainText(/上下文已用/);
    await expect(ctxAlert.getByRole("button", { name: "压缩上下文" })).toBeVisible();

    // 验证向上滚动后出现「回到底部」按钮，点击后恢复底部吸附
    await assistant.locator(".jx-feed").evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
    const backToBottom = assistant.getByRole("button", { name: "回到底部" });
    await expect(backToBottom).toBeVisible();
    await backToBottom.click();
    await expect(backToBottom).toHaveCount(0);

    await assistant.getByRole("button", { name: "对话模型" }).click();
    const modelDialog = page.getByRole("dialog", { name: "选择模型" });
    const metrics = modelDialog.getByRole("region", { name: "上下文与用量" });
    await expect(metrics).toBeVisible();
    await expect(metrics).toContainText(/上下文/);
    await expect(metrics).toContainText(/2 次/);
    await page.keyboard.press("Escape");

    // 3. 从第一轮分叉：自动切到新对话、展示继承的第一轮与分叉分隔线，且不包含第二轮 BETA-9
    const firstTurnArticle = assistant.locator(".jx-feed article", { hasText: "已记住暗号 ALPHA-7。" }).first();
    await firstTurnArticle.getByRole("button", { name: "从此轮分叉" }).click();

    await expect(assistant.getByRole("separator", { name: "分叉起点" })).toBeVisible({ timeout: 15000 });
    await expect(assistant.getByText(/已记住暗号 ALPHA-7。/)).toBeVisible();
    await expect(assistant.getByText(/已追加干扰项 BETA-9/)).toHaveCount(0);

    // 4. 在分叉分支继续提问：模型真实收到 ALPHA-7 且彻底隔离 BETA-9
    await promptBox.fill("现在你记得哪些暗号？");
    await promptBox.press("Enter");
    await expect(assistant.getByText("当前分支记忆核对：ALPHA=有，BETA=无。")).toBeVisible({ timeout: 20000 });
    const forkCall = receivedHistories.find((item) => item.prompt.includes("现在你记得哪些暗号"));
    expect(forkCall?.fullHistory).toContain("ALPHA-7");
    expect(forkCall?.fullHistory).not.toContain("BETA-9");

    // 5. 切回原对话验证第二轮 BETA-9 完好保留，且分叉对话在历史栏中可见
    const historyNav = assistant.getByRole("navigation", { name: "历史对话" });
    await expect(historyNav).toContainText(/分叉/);
    await historyNav.locator(".jx-hist-btn", { hasText: "记住暗号 ALPHA-7" }).click();
    await expect(assistant.getByText(/已追加干扰项 BETA-9/)).toBeVisible({ timeout: 10000 });
    await expect(assistant.getByRole("separator", { name: "分叉起点" })).toHaveCount(0);
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("端到端流式输出：实时展示思考过程与逐段 Markdown，并支持流式中途 Enter 打断开启下一轮", async ({ page }) => {
  test.setTimeout(120000);
  const rawDir = await mkdtemp(join(tmpdir(), "ghrah-desktop-stream-"));
  const dir = await realpath(rawDir);
  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");

  let releaseFirstText: (() => void) | null = null;
  let releaseFirstFinish: (() => void) | null = null;
  const streamFlags: boolean[] = [];

  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body) as {
      stream?: boolean;
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    streamFlags.push(Boolean(parsed.stream));
    const lastUser = [...(parsed.messages ?? [])].reverse().find((m) => m.role === "user");
    const userText = typeof lastUser?.content === "string"
      ? lastUser.content
      : JSON.stringify(lastUser?.content ?? "");

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.flushHeaders();

    if (userText.includes("流式介绍九夏")) {
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-stream-1",
          choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "先确认九夏核心能力与输出结构。" } }],
        })}\n\n`,
      );
      await new Promise<void>((resolve) => {
        releaseFirstText = resolve;
        res.once("close", resolve);
        setTimeout(resolve, 20000);
      });
      if (res.destroyed || res.writableEnded) return;

      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-stream-1",
          choices: [{
            index: 0,
            delta: { content: "第一段实时流式正文，包含代码预览：\n```ts\nconst streamMode = true;" },
          }],
        })}\n\n`,
      );
      await new Promise<void>((resolve) => {
        releaseFirstFinish = resolve;
        res.once("close", resolve);
        setTimeout(resolve, 20000);
      });
      if (res.destroyed || res.writableEnded) return;
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-stream-1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        })}\n\ndata: [DONE]\n\n`,
      );
      res.end();
      return;
    }

    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-stream-2",
        choices: [{ index: 0, delta: { role: "assistant", content: "已切换为**流式" } }],
      })}\n\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-stream-2",
        choices: [{ index: 0, delta: { content: "终态结论**。" } }],
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-stream-2",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 180, completion_tokens: 24, total_tokens: 204 },
      })}\n\ndata: [DONE]\n\n`,
    );
    res.end();
  });

  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地模型端口不可用");

    await execute(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("local", "openai", sys.argv[2])
    config.create_model_endpoint("local", "stream-ep", "stream-v1", "openai.chat_completions")
`, database, `http://127.0.0.1:${address.port}/v1`]);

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

    let sseStreamConnected = false;
    page.on("response", (resp) => {
      if (resp.url().includes("/api/project-room/stream") && resp.status() === 200) {
        sseStreamConnected = true;
      }
    });

    await page.goto(`${runtime.url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    const desktop = page.locator("main.obs-desktop");
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const assistant = desktop.getByRole("complementary", { name: "九夏助手" });
    const promptBox = assistant.getByLabel("向九夏提问");

    await promptBox.fill("流式介绍九夏");
    await promptBox.press("Enter");

    // 1. 仅到达思考增量时：思考区自动展开并实时展示思考内容
    const thinking = assistant.locator("details.jx-thinking");
    await expect(thinking).toBeVisible({ timeout: 15000 });
    await expect(thinking).toHaveAttribute("open", "");
    await expect(thinking).toContainText("先确认九夏核心能力与输出结构。");

    // 2. 释放第一段含未闭合代码围栏的正文增量：思考区自动折叠，正文无原始反引号闪烁
    releaseFirstText?.();
    const streamingMd = assistant.locator(".jx-md.is-streaming");
    await expect(streamingMd).toBeVisible({ timeout: 15000 });
    await expect(streamingMd).toContainText("第一段实时流式正文");
    await expect(streamingMd.locator("pre code")).toContainText("const streamMode = true;");
    await expect(thinking).not.toHaveAttribute("open", "");
    await expect(assistant.getByRole("button", { name: "停止生成" })).toBeVisible();

    // 3. 流式进行中途直接按 Enter 打断，开启下一轮流式对话并稳定落盘
    await promptBox.fill("改写为单行结论");
    await promptBox.press("Enter");

    const finalStrong = assistant.locator(".jx-md:not(.is-streaming) strong", { hasText: "流式终态结论" });
    await expect(finalStrong).toBeVisible({ timeout: 25000 });
    await expect(assistant.locator("details.jx-thinking")).toHaveCount(0);
    await expect(assistant.locator(".jx-md.is-streaming")).toHaveCount(0);

    expect(sseStreamConnected).toBe(true);
    expect(streamFlags.length).toBeGreaterThanOrEqual(2);
    expect(streamFlags.every(Boolean)).toBe(true);
  } finally {
    releaseFirstText?.();
    releaseFirstFinish?.();
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
