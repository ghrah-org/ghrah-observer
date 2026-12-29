import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSafeHref, parseMarkdownBlocks, parseMarkdownInline, stabilizeStreamingMarkdown } from "../src/desktop/assistant-markdown.ts";

test("中文标点紧贴加粗、行内代码保护与删除线/斜体解析正确", () => {
  const tokens = parseMarkdownInline("我已在您的桌面上创建文件**《Blender下载指引.txt》**，包含**官方免费下载**（blender.org/download）与 `**不加粗**`。");
  const strongs = tokens.filter((t) => t.type === "strong");
  assert.equal(strongs.length, 2);
  assert.deepEqual(strongs[0]?.children, [{ type: "text", text: "《Blender下载指引.txt》" }]);
  assert.deepEqual(strongs[1]?.children, [{ type: "text", text: "官方免费下载" }]);

  const link = tokens.find((t) => t.type === "link");
  assert.ok(link && link.type === "link");
  assert.equal(link.href, "https://blender.org/download");
  assert.deepEqual(link.children, [{ type: "text", text: "blender.org/download" }]);

  const code = tokens.find((t) => t.type === "code");
  assert.ok(code && code.type === "code");
  assert.equal(code.text, "**不加粗**");
});

test("链接安全过滤：放行常见网址、拦截危险协议，且不把文件名误判为链接", () => {
  assert.equal(normalizeSafeHref("https://www.blender.org/download/"), "https://www.blender.org/download/");
  assert.equal(normalizeSafeHref("mailto:test@example.com"), "mailto:test@example.com");
  assert.equal(normalizeSafeHref("javascript:alert(1)"), null);
  assert.equal(normalizeSafeHref("data:text/html,<script>alert(1)</script>"), null);

  const fileText = parseMarkdownInline("已生成 Blender下载指引.txt、progress-report.md、run.sh 和 main.py，官网见 [Blender](https://www.blender.org/download/)。");
  const links = fileText.filter((t) => t.type === "link");
  assert.equal(links.length, 1);
  assert.equal(links[0]?.href, "https://www.blender.org/download/");
  assert.deepEqual(links[0]?.children, [{ type: "text", text: "Blender" }]);

  const badMd = parseMarkdownInline("[点我](javascript:alert(1))");
  assert.equal(badMd.some((t) => t.type === "link"), false);
});

test("块级解析支持标题、嵌套有序/无序列表、任务列表、表格、引用与代码块", () => {
  const sample = [
    "### 下载与安装步骤",
    "",
    "1. 打开官网链接",
    "2. 选择对应安装包：",
    "   - Windows：运行 `.msi`",
    "   - macOS：拖入应用程序",
    "",
    "> 版本提示：优先选择 LTS。",
    "",
    "| 平台 | 格式 |",
    "| --- | ---: |",
    "| macOS | .dmg |",
    "| Windows | .msi |",
    "",
    "```bash",
    "brew install --cask blender",
    "```",
  ].join("\n");

  const blocks = parseMarkdownBlocks(sample);
  assert.equal(blocks.length, 5);
  assert.deepEqual(blocks[0], { type: "heading", level: 3, text: "下载与安装步骤" });

  const list = blocks[1];
  assert.ok(list && list.type === "list" && list.ordered);
  assert.equal(list.items.length, 2);
  const secondItem = list.items[1];
  assert.ok(secondItem && secondItem.blocks.length === 2);
  assert.equal(secondItem.blocks[1]?.type, "list");
  if (secondItem.blocks[1]?.type === "list") {
    assert.equal(secondItem.blocks[1].ordered, false);
    assert.equal(secondItem.blocks[1].items.length, 2);
  }

  assert.equal(blocks[2]?.type, "blockquote");
  const table = blocks[3];
  assert.ok(table && table.type === "table");
  assert.deepEqual(table.headers, ["平台", "格式"]);
  assert.deepEqual(table.aligns, [null, "right"]);
  assert.deepEqual(table.rows, [["macOS", ".dmg"], ["Windows", ".msi"]]);

  const code = blocks[4];
  assert.deepEqual(code, { type: "code", lang: "bash", content: "brew install --cask blender" });
});

test("stabilizeStreamingMarkdown 自动闭合流式中未结束的代码围栏，且不改动已闭合内容", () => {
  const unclosed = "准备运行：\n```ts\nconst x = 1;";
  const stabilized = stabilizeStreamingMarkdown(unclosed);
  const blocks = parseMarkdownBlocks(stabilized);
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[1], { type: "code", lang: "ts", content: "const x = 1;" });

  const unclosedTilde = "~~~~python\nprint('ok')";
  const tildeBlocks = parseMarkdownBlocks(stabilizeStreamingMarkdown(unclosedTilde));
  assert.deepEqual(tildeBlocks, [{ type: "code", lang: "python", content: "print('ok')" }]);

  const closed = "正常文本\n```js\n1 + 1\n```\n结束";
  assert.equal(stabilizeStreamingMarkdown(closed), closed);
});
