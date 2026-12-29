import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDesktopContextPreamble,
  MAX_TAKEOVER_STEPS,
  parseTakeoverPlan,
  resolveStepRisk,
  splitMessageContext,
  splitStreamingPreview,
  SYSTEM_DESKTOP_ACTIONS,
} from "../src/desktop/takeover-protocol.ts";

test("解析合法 desktop-actions 多步接管计划并保留自然语言说明", () => {
  const reply = [
    "我将打开文本编辑器并与 Subject 左右分屏，然后写入整理好的结论。",
    "```desktop-actions",
    JSON.stringify({
      summary: "分屏并写入编辑器",
      continue: true,
      steps: [
        { target: "desktop", action: "open_app", args: { app: "editor" }, reason: "打开文本编辑器" },
        { target: "editor", action: "write_document", args: { text: "测试文档" }, reason: "写入正文" },
      ],
    }),
    "```",
  ].join("\n");

  const parsed = parseTakeoverPlan(reply, "turn-42");
  assert.equal(parsed.parseError, null);
  assert.equal(parsed.prose, "我将打开文本编辑器并与 Subject 左右分屏，然后写入整理好的结论。");
  assert.ok(parsed.plan);
  assert.equal(parsed.plan.summary, "分屏并写入编辑器");
  assert.equal(parsed.plan.continueAfter, true);
  assert.equal(parsed.plan.steps.length, 2);
  assert.equal(parsed.plan.steps[0]!.target, "desktop");
  assert.equal(parsed.plan.steps[1]!.action, "write_document");
  assert.ok(parsed.plan.id.startsWith("turn-42:"));
});

test("拒绝损坏 JSON、超长步骤及非法参数而不产生可执行计划", () => {
  const badJson = "好的\n```desktop-actions\n{not-json}\n```";
  const r1 = parseTakeoverPlan(badJson, "t1");
  assert.equal(r1.plan, null);
  assert.ok(r1.parseError);

  const tooMany = "```desktop-action\n" + JSON.stringify({
    steps: Array.from({ length: MAX_TAKEOVER_STEPS + 1 }, () => ({ target: "desktop", action: "open_app", args: {} })),
  }) + "\n```";
  const r2 = parseTakeoverPlan(tooMany, "t2");
  assert.equal(r2.plan, null);
  assert.ok(r2.parseError?.includes(String(MAX_TAKEOVER_STEPS)));

  const badArgs = "```desktop-actions\n" + JSON.stringify({
    steps: [{ target: "editor", action: "write_document", args: ["not-object"] }],
  }) + "\n```";
  const r3 = parseTakeoverPlan(badArgs, "t3");
  assert.equal(r3.plan, null);
  assert.ok(r3.parseError);
});

test("桌面上下文注入与消息拆分往返一致，风险等级按能力表判定", () => {
  const preamble = buildDesktopContextPreamble({
    desktopId: "0".repeat(32),
    frontWindow: { windowId: "w1", appId: "editor", title: "文本编辑器" },
    availableApps: [],
    windows: [
      { windowId: "w1", appId: "editor", entry: "@editor", title: "文本编辑器", minimized: false, maximized: false, front: true, tabCount: 1, hasGuestLoan: false },
    ],
    appStates: { editor: { text: "草稿", length: 2 } },
    capabilities: { desktop: SYSTEM_DESKTOP_ACTIONS },
  }, [
    { sourceApp: "editor", sourceTitle: "文本编辑器", label: "选区", text: "草稿" },
  ]);

  const combined = `请整理这段文本\n\n${preamble}`;
  const split = splitMessageContext(combined);
  assert.equal(split.userText, "请整理这段文本");
  assert.equal(split.hasContext, true);
  assert.equal(split.windowCount, 1);
  assert.equal(split.quoteCount, 1);
  assert.equal(split.observation, false);

  assert.equal(resolveStepRisk(
    { target: "editor", action: "read_document", args: {}, reason: "" },
    { editor: [{ name: "read_document", title: "读", description: "", risk: "read" }] },
  ), "read");
  assert.equal(resolveStepRisk(
    { target: "unknown", action: "do_something", args: {}, reason: "" },
    {},
  ), "write");
});

test("splitStreamingPreview 隐藏完整、未闭合及残缺前缀的 desktop-actions 围栏而不影响普通代码块", () => {
  const midAction = "先帮你打开编辑器。\n```desktop-actions\n{\"summary\":\"打开编辑器\"";
  const r1 = splitStreamingPreview(midAction);
  assert.equal(r1.prose, "先帮你打开编辑器。");
  assert.equal(r1.planningActions, true);
  assert.equal(r1.actionSummary, "打开编辑器");
  assert.ok(r1.actionBytes > 0);

  const singularAction = "马上写入。\n```desktop-action\n{\"steps\":[]}";
  const r2 = splitStreamingPreview(singularAction);
  assert.equal(r2.prose, "马上写入。");
  assert.equal(r2.planningActions, true);
  assert.equal(r2.actionSummary, "");

  const closedAction = "已完成规划。\n```desktop-actions\n{\"summary\":\"写入正文\",\"steps\":[]}\n```\n补充说明。";
  const r3 = splitStreamingPreview(closedAction);
  assert.equal(r3.prose, "已完成规划。\n\n补充说明。");
  assert.equal(r3.planningActions, true);
  assert.equal(r3.actionSummary, "写入正文");

  const partialPrefix = "正在整理结果\n```desk";
  assert.deepEqual(splitStreamingPreview(partialPrefix), {
    prose: "正在整理结果",
    planningActions: false,
    actionSummary: "",
    actionBytes: 0,
  });

  const normalCode = "示例代码：\n```ts\nconst a = 1;";
  assert.deepEqual(splitStreamingPreview(normalCode), {
    prose: normalCode,
    planningActions: false,
    actionSummary: "",
    actionBytes: 0,
  });
});
