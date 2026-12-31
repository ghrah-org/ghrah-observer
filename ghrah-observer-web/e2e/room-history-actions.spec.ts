import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { root, start, writeAgentconfManifest } from "./observer-runtime.ts";

test("聊天界面支持历史定位、回到底部、复制回复与失败轮次重填草稿，归档项目保持只读", async ({
  page, request,
}) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), "ghrah-room-actions-"));
  const database = join(dir, "config.db");
  let failNext = false;
  let replyCount = 0;
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    const lastText = String(parsed.messages?.at(-1)?.content ?? "");
    if (failNext || lastText.includes("触发失败轮次")) {
      failNext = false;
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "mock failure" }));
      return;
    }
    replyCount += 1;
    const filler = Array.from({ length: 18 }, (_, i) => `长回复段落 ${replyCount}-${i + 1}`).join("\n\n");
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: `模型应答#${replyCount}（关键字BETA-${replyCount}）\n\n${filler}` } }],
    }));
  });
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    const address = model.address();
    if (!address || typeof address === "string") throw new Error("本地模拟端口不可用");
    await promisify(execFile)(join(root, ".venv/bin/python"), ["-c", `
import sys
from pathlib import Path
from agentconf import AgentsConfig
with AgentsConfig(Path(sys.argv[1])) as config:
    config.create_provider("local", "openai", sys.argv[2])
    config.create_model_endpoint("local", "测试端点", "demo-model", "openai.chat_completions")
`, database, `http://127.0.0.1:${address.port}/v1`]);

    runtime = await start(await writeAgentconfManifest(dir, database), join(dir, "control.sock"));
    const url = runtime.url;

    await page.addInitScript(() => {
      const store = { copied: "" };
      Object.defineProperty(window, "__copiedText", {
        get: () => store.copied,
        configurable: true,
      });
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => { store.copied = text; },
        },
        configurable: true,
      });
    });

    await page.goto(url);
    await page.getByLabel("快捷消息").fill("首个问题 Alpha定位锚点");
    await page.getByRole("button", { name: "发送并开始" }).click();
    await expect(page.getByText(/模型应答#1（关键字BETA-1）/)).toBeVisible({ timeout: 20000 });

    const room = page.getByRole("region", { name: "Project Room 聊天" });
    const composer = room.getByRole("textbox", { name: "消息" });
    await composer.fill("第二轮长消息检查");
    await composer.press("Enter");
    await expect(page.getByText(/模型应答#2（关键字BETA-2）/)).toBeVisible({ timeout: 20000 });

    await composer.fill("触发失败轮次的草稿文本");
    await composer.press("Enter");
    const refillButton = room.getByRole("button", { name: "重新填入" });
    await expect(refillButton).toBeVisible({ timeout: 20000 });
    await refillButton.click();
    await expect(composer).toHaveValue("触发失败轮次的草稿文本");
    await expect(composer).toBeFocused();
    await composer.fill("");

    const copyButtons = room.getByRole("button", { name: "复制回复" });
    await copyButtons.first().click();
    await expect(room.getByRole("button", { name: "已复制" })).toBeVisible();
    const copied = await page.evaluate(() => (window as unknown as { __copiedText: string }).__copiedText);
    expect(copied).toContain("模型应答#1（关键字BETA-1）");

    const scroller = room.getByRole("region", { name: "聊天记录" });
    await scroller.evaluate((element) => { element.scrollTop = 0; });
    const jumpBottom = room.getByRole("button", { name: /^回到底部/ });
    await expect(jumpBottom).toBeVisible();
    await jumpBottom.click();
    await expect(jumpBottom).toBeHidden();

    const searchToggle = room.getByRole("button", { name: "查找消息" });
    await searchToggle.click();
    const searchRegion = room.getByRole("search", { name: "查找历史消息" });
    const searchInput = searchRegion.getByRole("searchbox", { name: "查找聊天记录" });
    await expect(searchInput).toBeFocused();

    await searchInput.fill("beta-");
    await expect(searchRegion.getByRole("status")).toHaveText("2 / 2");
    await expect(room.locator('li[data-search-active]')).toContainText("模型应答#2");
    await searchRegion.getByRole("button", { name: "上一条匹配" }).click();
    await expect(searchRegion.getByRole("status")).toHaveText("1 / 2");
    await expect(room.locator('li[data-search-active]')).toContainText("模型应答#1");

    await searchInput.fill("不存在的会话内容XYZ");
    await expect(searchRegion.getByRole("status")).toHaveText("全部历史消息中未找到匹配项");
    await page.keyboard.press("Escape");
    await expect(searchRegion).toBeHidden();
    await expect(searchToggle).toBeFocused();

    const projects = (await (await request.post(`${url}/api/subject/project/project-list`, { data: {} })).json()).items;
    const project = projects[0];
    const archiveRes = await request.post(`${url}/api/subject/project/project-archive`, {
      data: { project_id: project.project_id, expected_revision: project.revision },
    });
    expect(archiveRes.ok()).toBeTruthy();

    await page.reload();
    await expect(room.getByText("此 Room 只读。")).toBeVisible();
    await expect(room.getByRole("button", { name: "重新填入" })).toHaveCount(0);
    await expect(room.getByRole("button", { name: "复制回复" }).first()).toBeVisible();
  } finally {
    model.close();
    await runtime?.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
