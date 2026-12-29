import assert from "node:assert/strict";
import test from "node:test";
import type { SubjectCompactionStatus, SubjectRoomBinding, SubjectTurn } from "../src/desktop/assistant-subject.ts";
import {
  buildMessageBlocks,
  computeContextPressure,
  extractBindingEndpoint,
  extractMentionTrigger,
  extractReasoningStages,
  formatCompactionBudget,
  formatCompactionCompact,
  formatConversationTitle,
  formatTokenCount,
  humanizeCompactionState,
  matchesEndpointBinding,
  matchSlashCommands,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  mergeInheritedBranchTurns,
  parseSlashCommand,
  resolveTurnForkNodeId,
  summarizeConversationTitle,
  validateAttachmentFile,
} from "../src/desktop/assistant-session.ts";

test("validateAttachmentFile 校验空文件、8 MiB 体积上限与单条附件数量上限", () => {
  assert.equal(validateAttachmentFile({ name: "a.txt", size: 128 }, 0), null);
  assert.match(validateAttachmentFile({ name: "empty.txt", size: 0 }, 0) ?? "", /为空/);
  assert.match(validateAttachmentFile({ name: "big.bin", size: MAX_ATTACHMENT_BYTES + 1 }, 0) ?? "", /8 MiB/);
  assert.match(validateAttachmentFile({ name: "extra.txt", size: 10 }, MAX_ATTACHMENTS_PER_MESSAGE) ?? "", /最多添加 7/);
});

test("buildMessageBlocks 按文本、图片与文件类型生成合法 blocks", () => {
  const blocks = buildMessageBlocks("请总结附件", [
    { attachment_id: "a".repeat(32), filename: "shot.png", mime: "image/png", size: 2048 },
    { attachment_id: "b".repeat(32), filename: "notes.md", mime: "text/markdown", size: 512 },
  ]);
  assert.deepEqual(blocks, [
    { type: "text", text: "请总结附件" },
    { type: "image", attachment_id: "a".repeat(32) },
    { type: "file", attachment_id: "b".repeat(32) },
  ]);

  const onlyFiles = buildMessageBlocks("   ", [
    { attachment_id: "c".repeat(32), filename: "spec.txt", mime: "text/plain", size: 100 },
  ]);
  assert.deepEqual(onlyFiles, [{ type: "file", attachment_id: "c".repeat(32) }]);
});

test("matchesEndpointBinding 与 formatConversationTitle 兼容默认对话与多对话命名", () => {
  const base: SubjectRoomBinding = {
    key: "p:r1:a",
    projectId: "p",
    projectName: "桌面助手",
    roomId: "r1",
    roomName: "桌面会话 · vision-ep",
    agentId: "a",
    agentName: "九夏助手 · vision-ep",
    phase: "ready",
  };
  const second: SubjectRoomBinding = {
    ...base,
    key: "p:r2:a",
    roomId: "r2",
    roomName: "桌面会话 · 10:15:00 · vision-ep",
  };
  assert.equal(matchesEndpointBinding(base, "vision-ep"), true);
  assert.equal(matchesEndpointBinding(second, "vision-ep"), true);
  assert.equal(matchesEndpointBinding(second, "other-ep"), false);
  assert.equal(formatConversationTitle(base), "默认对话");
  assert.equal(formatConversationTitle(second), "10:15:00");
});

test("formatCompactionBudget 与 humanizeCompactionState 输出可读占用比例与状态文案", () => {
  const status: SubjectCompactionStatus = {
    branchId: "b1",
    headNodeId: "n1",
    modelEndpoint: "ep",
    request: { state: "done", outcome: "compacted", error: null },
    summary: { nodeId: "s1", throughSequence: "12", modelEndpoint: "ep" },
    budget: {
      inputTokens: 2500,
      windowTokens: 12000,
      reservedOutputTokens: 2000,
      threshold: 80,
      observedAt: null,
    },
    automatic: null,
  };
  const info = formatCompactionBudget(status);
  assert.equal(info.percent, 25);
  assert.match(info.label, /25\.0%/);
  assert.match(info.detail, /80%/);
  assert.match(info.detail, /12/);
  assert.match(humanizeCompactionState(status), /已压缩/);
  assert.equal(formatCompactionCompact(status), "已用 25%");
});

test("历史标题提取与斜杠命令匹配解析准确处理 /compact 和 /new", () => {
  const legacy: SubjectRoomBinding = {
    key: "p:r0:a",
    projectId: "p",
    projectName: "桌面助手",
    roomId: "r0",
    roomName: "桌面接管会话 · glm-5.3",
    agentId: "a",
    agentName: "桌面接管助手",
    phase: "ready",
  };
  const quick: SubjectRoomBinding = {
    key: "p2:r1:a2",
    projectId: "p2",
    projectName: "快捷对话",
    roomId: "r1",
    roomName: "日常对话 · glm-5.3",
    agentId: "a2",
    agentName: "九夏助手",
    phase: "ready",
  };
  assert.equal(extractBindingEndpoint(legacy, ["glm-5.3"]), "glm-5.3");
  assert.equal(formatConversationTitle(legacy, ["glm-5.3"]), "默认对话");
  assert.equal(formatConversationTitle(quick, ["glm-5.3"]), "快捷对话");
  assert.equal(summarizeConversationTitle("  帮我写一篇介绍九夏的短文\n含要点  ", quick), "帮我写一篇介绍九夏的短文 含要点");
  assert.equal(summarizeConversationTitle("", quick, ["glm-5.3"]), "快捷对话");

  assert.deepEqual(matchSlashCommands("/").map((c) => c.command), ["/compact", "/new"]);
  assert.deepEqual(matchSlashCommands("/co").map((c) => c.command), ["/compact"]);
  assert.deepEqual(matchSlashCommands("普通消息"), []);
  assert.deepEqual(parseSlashCommand("/compact"), { id: "compact", arg: "" });
  assert.deepEqual(parseSlashCommand("  /NEW  "), { id: "new", arg: "" });
  assert.equal(parseSlashCommand("/unknown"), null);

  assert.deepEqual(extractMentionTrigger("@"), { start: 0, end: 1, query: "" });
  assert.deepEqual(extractMentionTrigger("帮我看 @docs/read", 14), { start: 4, end: 14, query: "docs/read" });
  assert.equal(extractMentionTrigger("联系 alice@example.com"), null);
  assert.equal(extractMentionTrigger("@readme 已完成"), null);
});

test("formatTokenCount 与 computeContextPressure 正确判定正常、预警与临界上下文压力", () => {
  assert.equal(formatTokenCount(850), "850");
  assert.equal(formatTokenCount(12000), "12k");
  assert.equal(formatTokenCount(12460), "12.5k");
  assert.equal(formatTokenCount(128000), "128k");
  assert.equal(formatTokenCount(1_250_000), "1.25M");
  assert.equal(formatTokenCount(null), "—");

  const makeStatus = (inputTokens: number, windowTokens = 12000, reservedOutputTokens = 2000, threshold: number | null = 80): SubjectCompactionStatus => ({
    branchId: "b1",
    headNodeId: "n1",
    modelEndpoint: "ep",
    request: null,
    summary: null,
    budget: { inputTokens, windowTokens, reservedOutputTokens, threshold, observedAt: null },
    automatic: null,
  });

  assert.equal(computeContextPressure(makeStatus(4000)).level, "normal");
  const warn = computeContextPressure(makeStatus(7600));
  assert.equal(warn.level, "warn");
  assert.match(warn.message, /76%/);
  const critical = computeContextPressure(makeStatus(8600));
  assert.equal(critical.level, "critical");
  assert.match(critical.message, /86%/);

  const autoFailed = computeContextPressure({
    ...makeStatus(2000),
    automatic: { state: "failed", reason: "SUMMARY_NOT_SHORTER" },
  });
  assert.equal(autoFailed.level, "warn");
  assert.match(autoFailed.message, /未缩短上下文/);
});

test("resolveTurnForkNodeId 与 mergeInheritedBranchTurns 准确提取结算节点并去重继承历史", () => {
  assert.equal(
    resolveTurnForkNodeId([
      { node_id: "n-adopt", kind: "message_adopted" },
      { node_id: "n-reply", kind: "model_replied" },
      { node_id: "", kind: "turn_completed" },
    ]),
    "n-reply",
  );
  assert.equal(resolveTurnForkNodeId([{ node_id: "", kind: "turn_completed" }]), null);

  const mkTurn = (id: string, overrides: Partial<SubjectTurn> = {}): SubjectTurn => ({
    turn_id: id,
    requestId: "req-" + id,
    branch_id: "b-parent",
    delivery_id: "del-" + id,
    instance_id: "inst",
    generation: 1,
    purpose: "task",
    target_turn_id: null,
    iteration: 0,
    position: 0,
    sequence: "1",
    message_id: "msg-" + id,
    agent_id: "a1",
    agent_name: "九夏助手",
    state: "completed",
    pause_mode: null,
    text: "消息 " + id,
    blocks: [],
    error: null,
    submitted_at: null,
    finished_at: null,
    reply: { message_id: "rep-" + id, text: "回复 " + id },
    tool_calls: [],
    human_input: null,
    preview: null,
    ...overrides,
  });

  const inherited = mergeInheritedBranchTurns(
    [
      mkTurn("t1"),
      mkTurn("t1-sup", { position: 1, purpose: "supplement" }),
      mkTurn("t2", { branch_id: "b-fork" }),
      mkTurn("t3-failed", { state: "failed" }),
    ],
    [mkTurn("t2", { branch_id: "b-fork" })],
  );
  assert.deepEqual(inherited.map((t) => t.turn_id), ["t1"]);
});

test("extractReasoningStages 将多段思考或带标题思考切分为阶段性时间线条目", () => {
  const sample = [
    "**理解意图**",
    "用户跳过了追问，需要直接生成技术长文。",
    "",
    "直接生成复杂技术综述，并通过编辑器写入。",
    "",
    "### 校验输出结构",
    "确保包含摘要与术语表。",
  ].join("\n");
  const stages = extractReasoningStages(sample);
  assert.equal(stages.length, 3);
  assert.deepEqual(stages[0], { title: "理解意图", detail: "用户跳过了追问，需要直接生成技术长文。" });
  assert.equal(stages[1]?.title, "直接生成复杂技术综述，并通过编辑器写入。");
  assert.deepEqual(stages[2], { title: "校验输出结构", detail: "确保包含摘要与术语表。" });
});
