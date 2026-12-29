import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { root, start, writeAgentconfManifest } from "./observer-runtime.ts";

interface ChatMessage {
  role: string;
  content?: unknown;
  tool_call_id?: string;
}

test("九夏桌面完整闭环：授权工作区、自动绑定 ghrah.fs 工具、读资料、审批拒绝零落盘、刷新后批准写入与回读预览打开", async ({ page }) => {
  test.setTimeout(120000);
  const rawDir = await mkdtemp(join(tmpdir(), "ghrah-desktop-ws-loop-"));
  const dir = await realpath(rawDir);
  const wsDir = join(dir, "project-docs");
  await mkdir(join(wsDir, "notes"), { recursive: true });
  await writeFile(
    join(wsDir, "notes", "q4-updates.md"),
    "# Q4 项目进展原始记录\n\n- 里程碑 A：桌面工作区授权链路已完成\n- 里程碑 B：文件审批写入与回读预览待验收\n",
    "utf8",
  );

  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");
  const seenToolNames = new Set<string>();
  const seenRequests: string[] = [];

  const refusedFile = join(wsDir, "refused-report.md");
  const approvedFile = join(wsDir, "progress-report.md");
  const approvedMarkdown = [
    "# 项目进展报告",
    "",
    "## 核心进展",
    "- 里程碑 A：桌面工作区授权链路已完成。",
    "- 里程碑 B：文件审批写入与回读预览已完成闭环验证。",
  ].join("\n");

  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    seenRequests.push(body);
    const tools: Array<{ function?: { name?: string } }> = Array.isArray(parsed.tools) ? parsed.tools : [];
    for (const tool of tools) {
      if (tool.function?.name) seenToolNames.add(tool.function.name);
    }
    const messages: ChatMessage[] = Array.isArray(parsed.messages) ? parsed.messages : [];
    const lastUserIdx = [...messages].map((m, i) => [m, i] as const).reverse().find(([m]) => m.role === "user")?.[1] ?? -1;
    const turnMessages = lastUserIdx >= 0 ? messages.slice(lastUserIdx) : messages;
    const userText = typeof turnMessages[0]?.content === "string"
      ? turnMessages[0].content
      : JSON.stringify(turnMessages[0]?.content ?? "");
    const toolReplies = turnMessages.filter((m) => m.role === "tool");

    let message: Record<string, unknown> = { role: "assistant", content: "已收到。" };

    if (userText.includes("拒绝测试报告")) {
      if (toolReplies.length === 0) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_read_refuse",
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ file_path: join(wsDir, "notes", "q4-updates.md") }),
            },
          }],
        };
      } else if (toolReplies.length === 1) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_write_refuse",
            type: "function",
            function: {
              name: "write_file",
              arguments: JSON.stringify({
                file_path: refusedFile,
                content: "# 不应被落盘的草稿\n",
                create_dirs: true,
              }),
            },
          }],
        };
      } else {
        const lastToolText = String(toolReplies.at(-1)?.content ?? "");
        message = {
          role: "assistant",
          content: lastToolText.includes("APPROVAL_DENIED")
            ? "写入已按你的拒绝取消，工作区未生成新文件。"
            : "写入完成。",
        };
      }
    } else if (userText.includes("整理成一份项目进展报告")) {
      if (toolReplies.length === 0) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_list_ws",
            type: "function",
            function: {
              name: "list_directory",
              arguments: JSON.stringify({ dir_path: wsDir, recursive: true }),
            },
          }],
        };
      } else if (toolReplies.length === 1) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_read_src",
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ file_path: join(wsDir, "notes", "q4-updates.md") }),
            },
          }],
        };
      } else if (toolReplies.length === 2) {
        const srcText = String(toolReplies[1]?.content ?? "");
        const content = srcText.includes("里程碑 A") ? approvedMarkdown : "# 资料读取异常";
        message = {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_write_report",
            type: "function",
            function: {
              name: "write_file",
              arguments: JSON.stringify({
                file_path: approvedFile,
                content,
                create_dirs: true,
              }),
            },
          }],
        };
      } else if (toolReplies.length === 3) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_verify_report",
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ file_path: approvedFile }),
            },
          }],
        };
      } else {
        message = {
          role: "assistant",
          content: `已完成资料整理并保存项目进展报告至 ${approvedFile}，已回读核验内容一致。`,
        };
      }
    }

    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message }],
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
    config.create_model_endpoint("local", "workspace-model", "ws-test-v1", "openai.chat_completions")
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
    const prevPickFolder = process.env.GHRAH_DESKTOP_PICK_FOLDER;
    process.env.GHRAH_DESKTOP_PICK_FOLDER = wsDir;
    try {
      runtime = await start(manifestPath, join(dir, "control.sock"));
    } finally {
      if (prevPickFolder === undefined) delete process.env.GHRAH_DESKTOP_PICK_FOLDER;
      else process.env.GHRAH_DESKTOP_PICK_FOLDER = prevPickFolder;
    }
    const url = runtime.url;

    // 1. 登录 /desktop 并打开九夏
    await page.goto(`${url}/desktop`);
    const greeter = page.getByRole("region", { name: "桌面登录器" });
    await expect(greeter).toBeVisible();
    await greeter.getByLabel("用户名").fill("alice");
    await greeter.getByLabel("密码", { exact: true }).fill("alice1234");
    await greeter.getByLabel("确认密码").fill("alice1234");
    await greeter.getByRole("button", { name: "创建管理员并进入桌面" }).click();

    const desktop = page.locator("main.obs-desktop");
    await expect(desktop).toBeVisible();
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const assistant = desktop.getByRole("complementary", { name: "九夏助手" });
    await expect(assistant).toBeVisible();

    // 2. 验证默认显示「此计算机」，再通过 Codex 风格「创建项目」弹窗一键添加项目文件夹（无需粘贴路径）
    const locBar = assistant.getByRole("region", { name: "当前工作位置" });
    await expect(locBar.getByRole("button", { name: "工作位置" })).toContainText("此计算机");
    await locBar.getByRole("button", { name: "选择项目" }).click();
    const projectDialog = assistant.getByRole("dialog", { name: "创建项目" });
    await expect(projectDialog).toBeVisible();
    await expect(projectDialog.getByRole("button", { name: "创建项目" })).toBeDisabled();
    await projectDialog.getByRole("button", { name: "添加" }).click();
    await expect(projectDialog.getByLabel("项目名称")).toHaveValue("project-docs", { timeout: 10000 });
    await expect(projectDialog).toContainText(wsDir);
    await projectDialog.getByRole("button", { name: "创建项目" }).click();
    await expect(projectDialog).toHaveCount(0, { timeout: 20000 });
    await expect(locBar.getByRole("button", { name: "工作位置" })).toContainText("project-docs");

    // 验证工作位置下拉中同时可见「此计算机」、当前项目和「创建项目」入口，且支持搜索筛选
    await locBar.getByRole("button", { name: "工作位置" }).click();
    const locDialog = assistant.getByRole("dialog", { name: "工作位置" });
    await expect(locDialog).toContainText("此计算机");
    await expect(locDialog).toContainText("project-docs");
    await expect(locDialog.getByRole("button", { name: /创建项目/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(locDialog).toHaveCount(0);

    // 3. 验证「拒绝写入」路径：读取资料 -> 弹出原生审批卡片 -> 拒绝 -> 磁盘零落盘且无成果卡
    const promptBox = assistant.getByLabel("向九夏提问");
    await promptBox.fill("请读取资料并生成拒绝测试报告");
    await promptBox.press("Enter");

    const refuseCard = assistant.getByRole("region", { name: "文件写入审批" });
    await expect(refuseCard).toBeVisible({ timeout: 25000 });
    await expect(refuseCard).toContainText("refused-report.md");
    await expect(refuseCard).toContainText("不应被落盘的草稿");
    expect(existsSync(refusedFile)).toBe(false);

    await refuseCard.getByRole("button", { name: "拒绝写入" }).click();
    await expect(assistant.getByText("写入已按你的拒绝取消")).toBeVisible({ timeout: 20000 });
    await expect(assistant.getByRole("region", { name: "工具执行步骤" }).last()).toContainText("已拒绝写入");
    await expect(assistant.getByRole("region", { name: /成果文件 refused-report\.md/ })).toHaveCount(0);
    expect(existsSync(refusedFile)).toBe(false);

    // 确认模型真实收到了原生 ghrah.fs 工具与工作区上下文
    expect(seenToolNames.has("list_directory")).toBe(true);
    expect(seenToolNames.has("read_file")).toBe(true);
    expect(seenToolNames.has("search_files")).toBe(true);
    expect(seenToolNames.has("write_file")).toBe(true);
    expect(seenRequests.some((raw) => raw.includes("OBSERVER_DESKTOP_CONTEXT") && raw.includes(wsDir) && raw.includes("write_roots"))).toBe(true);

    // 4. 验证完整闭环：读资料 -> 写 Markdown 报告 -> 刷新页面恢复审批卡 -> 批准 -> 回读校验预览 -> 在编辑器打开
    await promptBox.fill("帮我读取工作区里的项目资料，整理成一份项目进展报告，保存为 Markdown 文件");
    await promptBox.press("Enter");

    const approveCard = assistant.getByRole("region", { name: "文件写入审批" });
    await expect(approveCard).toBeVisible({ timeout: 25000 });
    await expect(approveCard).toContainText("progress-report.md");
    await expect(approveCard).toContainText("里程碑 A");
    expect(existsSync(approvedFile)).toBe(false);

    // 断线/页面刷新恢复：刷新后原审批卡仍保留且可批准
    await page.reload();
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const restoredCard = desktop.getByRole("complementary", { name: "九夏助手" }).getByRole("region", { name: "文件写入审批" });
    await expect(restoredCard).toBeVisible({ timeout: 20000 });
    await expect(restoredCard).toContainText("progress-report.md");
    await restoredCard.getByRole("button", { name: "批准写入" }).click();

    // 等待写入、回读核验与简洁成果文件卡片出现（默认单行收起，不展示内部校验术语）
    const reloadedAssistant = desktop.getByRole("complementary", { name: "九夏助手" });
    await expect(reloadedAssistant.getByText(/已完成资料整理并保存项目进展报告/)).toBeVisible({ timeout: 25000 });
    const artifactCard = reloadedAssistant.getByRole("region", { name: "成果文件 progress-report.md" });
    await expect(artifactCard).toBeVisible({ timeout: 15000 });
    await expect(artifactCard.getByRole("button", { name: "在编辑器打开" })).toBeVisible({ timeout: 15000 });
    await expect(artifactCard).not.toContainText("已回读校验");
    await expect(artifactCard).not.toContainText("字节数一致");
    await expect(artifactCard.getByLabel("progress-report.md 文件预览")).toBeHidden();
    await artifactCard.getByRole("button", { name: "预览内容" }).click();
    await expect(artifactCard.getByLabel("progress-report.md 文件预览")).toContainText("里程碑 B");

    // 校验磁盘文件真实写入且内容完全一致
    expect(await readFile(approvedFile, "utf8")).toBe(approvedMarkdown);

    // 点击「打开」：打开桌面文本编辑器并载入验证后的 Markdown 正文
    await artifactCard.getByRole("button", { name: "在编辑器打开" }).click();
    const editorWin = desktop.locator('.obs-window[aria-label="文本编辑器"]');
    await expect(editorWin).toBeVisible({ timeout: 10000 });
    await expect(editorWin.getByRole("textbox", { name: "本地文本" })).toHaveValue(approvedMarkdown);

    // 再次刷新页面：历史记录中的成果文件卡片仍可从后端工具回执与磁盘恢复
    await page.reload();
    await desktop.getByRole("button", { name: "打开九夏" }).click();
    const finalAssistant = desktop.getByRole("complementary", { name: "九夏助手" });
    await finalAssistant.getByLabel("展开对话记录").click();
    const persistedArtifact = finalAssistant.getByRole("region", { name: "成果文件 progress-report.md" });
    await expect(persistedArtifact).toBeVisible({ timeout: 20000 });
    await expect(persistedArtifact.getByRole("button", { name: "在编辑器打开" })).toBeVisible({ timeout: 15000 });

    // 验证外部修改文件后，展开预览自动复检并提示内容已变化，且窄屏无横向溢出
    await writeFile(approvedFile, approvedMarkdown + "\n- 外部补充条目\n", "utf8");
    await persistedArtifact.getByRole("button", { name: "预览内容" }).click();
    await expect(persistedArtifact).toContainText("文件已在外部修改", { timeout: 10000 });
    await expect(persistedArtifact.getByRole("button", { name: "重新校验" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 760 });
    expect(await finalAssistant.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("原生 human_input 追问与已有文件覆盖审批可完整走通", async ({ page }) => {
  test.setTimeout(120000);
  const rawDir = await mkdtemp(join(tmpdir(), "ghrah-desktop-ws-ask-"));
  const dir = await realpath(rawDir);
  const wsDir = join(dir, "docs");
  await mkdir(wsDir, { recursive: true });
  const targetFile = join(wsDir, "summary.md");
  await writeFile(targetFile, "# 旧版摘要\n", "utf8");

  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");

  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    const messages: ChatMessage[] = Array.isArray(parsed.messages) ? parsed.messages : [];
    const lastUserIdx = [...messages].map((m, i) => [m, i] as const).reverse().find(([m]) => m.role === "user")?.[1] ?? -1;
    const turnMessages = lastUserIdx >= 0 ? messages.slice(lastUserIdx) : messages;
    const toolReplies = turnMessages.filter((m) => m.role === "tool");

    let message: Record<string, unknown> = { role: "assistant", content: "完成。" };
    if (toolReplies.length === 0) {
      message = {
        role: "assistant",
        content: null,
        tool_calls: [{
          id: "call_ask_1",
          type: "function",
          function: {
            name: "ask",
            arguments: JSON.stringify({
              questions: [{
                id: "audience",
                prompt: "报告面向哪类读者？",
                kind: "choice",
                options: [
                  { value: "exec", label: "管理层摘要" },
                  { value: "dev", label: "研发详版" },
                ],
              }],
            }),
          },
        }],
      };
    } else if (toolReplies.length === 1) {
      const answerJson = String(toolReplies[0]?.content ?? "");
      const bodyText = answerJson.includes("exec") ? "# 管理层摘要版\n- 关键风险可控\n" : "# 研发版\n";
      message = {
        role: "assistant",
        content: null,
        tool_calls: [{
          id: "call_overwrite_1",
          type: "function",
          function: {
            name: "write_file",
            arguments: JSON.stringify({
              file_path: targetFile,
              content: bodyText,
              create_dirs: true,
            }),
          },
        }],
      };
    } else {
      message = { role: "assistant", content: "已按管理层口径覆盖更新 summary.md。" };
    }

    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message }],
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
    config.create_model_endpoint("local", "ask-model", "ask-v1", "openai.chat_completions")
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
    const prevHostRoot = process.env.GHRAH_DESKTOP_HOST_ROOT;
    process.env.GHRAH_DESKTOP_HOST_ROOT = wsDir;
    try {
      runtime = await start(manifestPath, join(dir, "control.sock"));
    } finally {
      if (prevHostRoot === undefined) delete process.env.GHRAH_DESKTOP_HOST_ROOT;
      else process.env.GHRAH_DESKTOP_HOST_ROOT = prevHostRoot;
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
    // 零配置：默认处于「此计算机」，不点「选择项目」直接发消息即可调用文件与追问工具
    await expect(assistant.getByRole("button", { name: "工作位置" })).toContainText("此计算机");

    await assistant.getByLabel("向九夏提问").fill("更新 summary.md");
    await assistant.getByLabel("向九夏提问").press("Enter");

    // 1. 原生 ask 卡片（Codex 风格停靠在输入框上方）：点选编号选项并发送
    const askForm = assistant.getByRole("form", { name: "助手追问" });
    await expect(askForm).toBeVisible({ timeout: 25000 });
    await expect(askForm.locator(".jx-ask-num").first()).toHaveText("1");
    await askForm.getByText("管理层摘要").click();
    await askForm.getByRole("button", { name: "发送" }).click();

    // 2. 紧接着触发覆盖写入审批卡片（带「覆盖」标签）
    const overwriteCard = assistant.getByRole("region", { name: "文件写入审批" });
    await expect(overwriteCard).toBeVisible({ timeout: 25000 });
    await expect(overwriteCard).toContainText("请求覆盖文件");
    await expect(overwriteCard).toContainText("覆盖");
    await overwriteCard.getByRole("button", { name: "批准写入" }).click();

    await expect(assistant.getByText("已按管理层口径覆盖更新 summary.md。")).toBeVisible({ timeout: 20000 });
    const artifact = assistant.getByRole("region", { name: "成果文件 summary.md" });
    await expect(artifact.getByRole("button", { name: "在编辑器打开" })).toBeVisible({ timeout: 15000 });
    await artifact.getByRole("button", { name: "预览内容" }).click();
    await expect(artifact.getByLabel("summary.md 文件预览")).toContainText("管理层摘要版");
    expect(await readFile(targetFile, "utf8")).toBe("# 管理层摘要版\n- 关键风险可控\n");
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("工作区 @ 文件引用、edit_file 局部修改审批、步骤输出展开、编辑器新标签文件名联动与 Shell 开关", async ({ page }) => {
  test.setTimeout(120000);
  const rawDir = await mkdtemp(join(tmpdir(), "ghrah-desktop-p0-"));
  const dir = await realpath(rawDir);
  const wsDir = join(dir, "project-p0");
  await mkdir(join(wsDir, "docs"), { recursive: true });
  await mkdir(join(wsDir, "node_modules", "ignored-pkg"), { recursive: true });
  const notesFile = join(wsDir, "docs", "notes.md");
  await writeFile(notesFile, "# 发布说明\n状态：草稿\n", "utf8");
  await writeFile(join(wsDir, "node_modules", "ignored-pkg", "notes.md"), "should be ignored\n", "utf8");

  const database = join(dir, "config.db");
  const authDb = join(dir, "observer-auth.sqlite3");
  const requestLog: Array<{ tools: string[]; text: string }> = [];

  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    const tools = Array.isArray(parsed.tools)
      ? parsed.tools.map((t: { function?: { name?: string } }) => String(t?.function?.name ?? "")).filter(Boolean)
      : [];
    const messages: ChatMessage[] = Array.isArray(parsed.messages) ? parsed.messages : [];
    const lastUserIdx = [...messages].map((m, i) => [m, i] as const).reverse().find(([m]) => m.role === "user")?.[1] ?? -1;
    const turnMessages = lastUserIdx >= 0 ? messages.slice(lastUserIdx) : messages;
    const userText = String(turnMessages[0]?.content ?? "");
    const toolReplies = turnMessages.filter((m) => m.role === "tool");
    requestLog.push({ tools, text: userText });

    let message: Record<string, unknown> = { role: "assistant", content: "已确认。" };
    if (userText.includes("把状态改成已发布")) {
      if (toolReplies.length === 0) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call_edit_1",
            type: "function",
            function: {
              name: "edit_file",
              arguments: JSON.stringify({
                file_path: notesFile,
                old_str: "状态：草稿",
                new_str: "状态：已发布",
              }),
            },
          }],
        };
      } else {
        message = { role: "assistant", content: "已局部修改 docs/notes.md，状态已更新为已发布。" };
      }
    } else if (userText.includes("核对工具列表")) {
      message = { role: "assistant", content: `当前工具：${tools.join(", ")}` };
    }

    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message }],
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
    config.create_model_endpoint("local", "p0-model", "p0-v1", "openai.chat_completions")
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
    const prevPickFolder = process.env.GHRAH_DESKTOP_PICK_FOLDER;
    process.env.GHRAH_DESKTOP_PICK_FOLDER = wsDir;
    try {
      runtime = await start(manifestPath, join(dir, "control.sock"));
    } finally {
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

    // 1. 选择项目目录，确认 @ 触发只列出工作区文件并自动忽略 node_modules
    await assistant.getByRole("button", { name: "选择项目" }).click();
    const projectDialog = assistant.getByRole("dialog", { name: "创建项目" });
    await projectDialog.getByRole("button", { name: "添加" }).click();
    await projectDialog.getByRole("button", { name: "创建项目" }).click();
    await expect(projectDialog).toHaveCount(0, { timeout: 20000 });

    const promptBox = assistant.getByLabel("向九夏提问");
    await promptBox.click();
    await promptBox.type("帮我把 @notes");
    const mentionList = assistant.getByRole("listbox", { name: "引用工作区文件" });
    await expect(mentionList).toBeVisible({ timeout: 10000 });
    await expect(mentionList).toContainText("docs/notes.md");
    await expect(mentionList).not.toContainText("node_modules");
    await promptBox.press("Enter");

    const mentionRegion = assistant.getByRole("region", { name: "已引用的工作区文件" });
    await expect(mentionRegion).toContainText("docs/notes.md");
    await promptBox.type(" 把状态改成已发布");
    await promptBox.press("Enter");

    // 2. edit_file 触发 diff 审批卡（「请求修改文件」+「批准修改」）
    const editCard = assistant.getByRole("region", { name: "文件写入审批" });
    await expect(editCard).toBeVisible({ timeout: 25000 });
    await expect(editCard).toContainText("请求修改文件");
    await expect(editCard).toContainText("- 状态：草稿");
    await expect(editCard).toContainText("+ 状态：已发布");
    await editCard.getByRole("button", { name: "批准修改" }).click();

    await expect(assistant.getByText(/状态已更新为已发布/)).toBeVisible({ timeout: 25000 });
    expect(await readFile(notesFile, "utf8")).toBe("# 发布说明\n状态：已发布\n");

    // 验证模型真实收到了 @ 引用文件上下文、edit_file 工具，且默认未绑定 execute_command
    expect(requestLog[0]?.text).toContain("mentioned_files");
    expect(requestLog[0]?.text).toContain(notesFile);
    expect(requestLog[0]?.tools).toContain("edit_file");
    expect(requestLog[0]?.tools).not.toContain("execute_command");

    // 3. 展开工具步骤条，点击「编辑文件」查看真实回执详情
    const stepsRegion = assistant.getByRole("region", { name: "工具执行步骤" }).last();
    await stepsRegion.locator(".jx-steps-toggle").click();
    const editStepBtn = stepsRegion.locator("button.jx-step-row", { hasText: "编辑文件" });
    await expect(editStepBtn).toBeVisible({ timeout: 10000 });
    await expect(editStepBtn).toContainText("notes.md");
    await expect(editStepBtn).toContainText("替换 1 处");
    await editStepBtn.click();
    await expect(stepsRegion.getByLabel("编辑文件执行详情")).toContainText(notesFile);

    // 4. 文本编辑器已有未保存草稿时，点击成果文件「在编辑器打开」会新建标签并带真实文件名 notes.md，不覆盖原草稿
    await desktop.locator(".obs-dock").getByRole("button", { name: "文本编辑器" }).click();
    const editorWin = desktop.locator('.obs-window[aria-label="文本编辑器"]');
    await expect(editorWin).toBeVisible({ timeout: 10000 });
    await editorWin.getByRole("textbox", { name: "本地文本" }).fill("我自己的未保存草稿");

    const artifactCard = assistant.getByRole("region", { name: "成果文件 notes.md" });
    await expect(artifactCard.getByRole("button", { name: "在编辑器打开" })).toBeVisible({ timeout: 15000 });
    await artifactCard.getByRole("button", { name: "在编辑器打开" }).click();
    await expect(editorWin.locator(".obs-tabs button", { hasText: "notes.md" })).toBeVisible({ timeout: 10000 });
    await expect(editorWin.getByRole("textbox", { name: "本地文本" })).toHaveValue("# 发布说明\n状态：已发布\n");
    // 切回第一个标签，确认原未保存草稿未被覆盖
    await editorWin.locator(".obs-tabs button", { hasText: "未命名" }).click();
    await expect(editorWin.getByRole("textbox", { name: "本地文本" })).toHaveValue("我自己的未保存草稿");

    // 5. 在操作审批弹窗中开启「允许执行终端命令」后，模型真实收到 execute_command 工具
    await assistant.getByRole("button", { name: "操作审批" }).click();
    const shellSwitch = assistant.getByRole("switch", { name: "允许执行终端命令" });
    await expect(shellSwitch).toHaveAttribute("aria-checked", "false");
    await shellSwitch.click();
    await expect(shellSwitch).toHaveAttribute("aria-checked", "true", { timeout: 10000 });
    await page.keyboard.press("Escape");

    const reqBeforeShell = requestLog.length;
    await promptBox.fill("核对工具列表");
    await promptBox.press("Enter");
    await expect(assistant.getByText(/execute_command/)).toBeVisible({ timeout: 25000 });
    expect(requestLog[reqBeforeShell]?.tools).toContain("execute_command");
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
