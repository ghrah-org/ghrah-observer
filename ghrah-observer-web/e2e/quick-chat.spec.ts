import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { root, start, writeAgentconfManifest } from "./observer-runtime.ts";

test("快捷对话按需初始化，丢失回执后重试并复用助手", async ({ page, request }) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), "quick-"));
  const database = join(dir, "config.db");
  const prompts: string[] = [];
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    prompts.push(body);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "模拟回复" + prompts.length } }],
    }));
  });
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地端口不可用");
    await promisify(execFile)(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("test", "openai", sys.argv[2])
    config.create_model_endpoint("test", "模型甲", "first", "openai.chat_completions")
    config.create_model_endpoint("test", "模型乙", "second", "openai.chat_completions")
`, database, "http://127.0.0.1:" + address.port + "/v1"]);
    runtime = await start(await writeAgentconfManifest(dir, database), join(dir, "control.sock"));
    const url = runtime.url;
    const list = async (path: string, data = {}) => {
      const result = await request.post(url + "/api/subject/" + path, { data });
      expect(result.ok()).toBeTruthy();
      return (await result.json()).items;
    };
    await page.goto(url);
    await expect(page.getByLabel("对话模型", { exact: true })).toBeEnabled();
    const pick = page.getByLabel("对话模型", { exact: true });
    await page.route("**/api/subject/agent-templates/endpoints", route =>
      route.fulfill({ json: { items: [], next_cursor: null } }), { times: 1 });
    await page.reload();
    const message = page.getByLabel("快捷消息");
    await expect(page.getByText(/添加提供商和模型端点/)).toBeVisible();
    await expect(page.getByRole("button", { name: "发送并开始" })).toBeDisabled();
    await message.fill("第一条消息");
    await page.getByRole("button", { name: "配置模型与 MCP" }).click();
    const settings = page.getByRole("dialog", { name: "实例设置", exact: true });
    await expect(settings.getByRole("navigation", { name: "实例设置导航" })
      .getByRole("button", { name: "模型与 MCP" })).toHaveAttribute("aria-current", "page");
    await settings.getByRole("button", { name: "关闭实例设置" }).click();
    await expect(settings).toBeHidden();
    await expect(message).toHaveValue("第一条消息");
    await expect(message).toBeFocused();
    await expect(pick).toBeEnabled();
    await expect(pick).toHaveValue("");
    await pick.selectOption({ label: "模型乙" });
    expect(await list("project/project-list")).toHaveLength(0);
    await page.route("**/api/project-room/messages", async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await page.getByRole("button", { name: "发送并开始" }).click();
    await expect(page.getByRole("alert")).toContainText("投递", { timeout: 15000 });
    await page.reload();
    await expect(page.getByLabel("快捷消息")).toHaveValue("第一条消息");
    await page.getByRole("button", { name: "重试发送" }).click();
    await expect(page.getByText("模拟回复1", { exact: true })).toBeVisible({ timeout: 15000 });
    await page.reload();
    await page.route("**/api/subject/agent-templates/endpoints", route =>
      route.fulfill({ json: { items: [], next_cursor: null } }), { times: 1 });
    await page.getByRole("button", { name: "打开快捷对话", exact: true }).click();
    const quickDialog = page.getByRole("dialog", { name: "快捷对话" });
    await expect(quickDialog).toBeVisible();
    await quickDialog.getByLabel("快捷消息").fill("第二条消息");
    await quickDialog.getByRole("button", { name: "配置模型与 MCP" }).click();
    await expect(settings).toBeVisible();
    await settings.getByRole("button", { name: "关闭实例设置" }).click();
    await expect(settings).toBeHidden();
    await expect(quickDialog).toBeVisible();
    await expect(quickDialog.getByLabel("快捷消息")).toHaveValue("第二条消息");
    await expect(quickDialog.getByLabel("快捷消息")).toBeFocused();
    await expect(pick).toHaveValue("模型乙");
    await page.getByLabel("快捷消息").press("Enter");
    await expect(page.getByText("模拟回复2", { exact: true })).toBeVisible({ timeout: 15000 });
    const projects = await list("project/project-list");
    expect(projects).toHaveLength(1);
    const scope = { project_id: projects[0].project_id };
    expect(await list("agent-templates/list")).toHaveLength(1);
    expect(await list("project/project-agent-list", scope)).toHaveLength(1);
    expect(await list("project/room-list", scope)).toHaveLength(1);
    expect(prompts).toHaveLength(2);
    expect(JSON.parse(prompts[0]!).model).toBe("second");
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("空配置库从快捷对话进入模型配置，经未保存检查创建唯一端点后自动选中并收到首条回复", async ({ page, request }) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), "quick-empty-"));
  const database = join(dir, "config.db");
  const prompts: string[] = [];
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    prompts.push(body);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "空库首条回复" } }],
    }));
  });
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地端口不可用");
    runtime = await start(await writeAgentconfManifest(dir, database), join(dir, "control.sock"));
    const url = runtime.url;
    const post = async (path: string, data = {}) => {
      const response = await request.post(url + "/api/" + path, { data });
      expect(response.ok()).toBeTruthy();
      return response.json();
    };
    await page.goto(url);
    const message = page.getByLabel("快捷消息");
    const configure = page.getByRole("button", { name: "配置模型与 MCP" });
    await expect(configure).toBeVisible();
    await message.fill("配置前草稿");

    await runtime.control("stop", "agentconf-client");
    await expect(configure).toBeHidden();
    await expect(page.getByText(/暂不可用/)).toBeVisible();
    await expect(page.getByRole("button", { name: "重新读取模型" })).toBeVisible();
    await runtime.control("start", "agentconf-client");
    await expect(configure).toBeVisible();

    await configure.click();
    const settings = page.getByRole("dialog", { name: "实例设置", exact: true });
    await settings.getByRole("button", { name: "新建提供商" }).click();
    const provider = settings.getByRole("dialog", { name: "提供商详情" });
    await provider.getByLabel("名称", { exact: true }).fill("本地提供方");
    await provider.getByLabel("提供方类型").fill("openai");
    await provider.getByLabel("基础地址").fill("http://127.0.0.1:" + address.port + "/v1");

    await settings.getByRole("button", { name: "关闭实例设置" }).click();
    await expect(settings.getByRole("alertdialog", { name: "未保存的更改" })).toBeVisible();
    await settings.getByRole("button", { name: "继续编辑" }).click();
    await provider.getByRole("button", { name: "保存", exact: true }).click();
    await expect(provider.getByRole("heading", { name: "本地提供方" })).toBeVisible();
    await provider.getByRole("button", { name: "关闭详情" }).click();

    const { items: [profile] } = await post("agentconf/capability-list", { model_type: "llm" });
    await settings.getByRole("tab", { name: "模型端点" }).click();
    await settings.getByRole("button", { name: "新建模型端点" }).click();
    const endpoint = settings.getByRole("dialog", { name: "模型端点详情" });
    await endpoint.getByLabel("名称", { exact: true }).fill("唯一对话模型");
    await endpoint.getByLabel("模型提供方").selectOption("本地提供方");
    await endpoint.getByLabel("请求模型").fill("only-local");
    await endpoint.getByLabel("能力档案").selectOption(profile.model_key);
    await endpoint.getByRole("button", { name: "保存", exact: true }).click();
    await expect(endpoint.getByRole("heading", { level: 2 })).toHaveText("唯一对话模型");
    await endpoint.getByRole("button", { name: "关闭详情" }).click();

    await settings.getByRole("button", { name: "关闭实例设置" }).click();
    await expect(settings).toBeHidden();
    await expect(message).toHaveValue("配置前草稿");
    await expect(message).toBeFocused();
    await expect(page.getByLabel("对话模型", { exact: true })).toHaveValue("唯一对话模型");
    expect((await post("subject/project/project-list")).items).toHaveLength(0);

    await page.getByRole("button", { name: "发送并开始" }).click();
    await expect(page.getByText("空库首条回复", { exact: true })).toBeVisible({ timeout: 15000 });
    expect(prompts).toHaveLength(1);
    expect(JSON.parse(prompts[0]!).model).toBe("only-local");
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
