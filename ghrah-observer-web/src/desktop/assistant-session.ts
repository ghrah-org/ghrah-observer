import type {
  SubjectAttachment,
  SubjectCompactionStatus,
  SubjectRoomBinding,
  SubjectRoomBlock,
  SubjectTurn,
} from "./assistant-subject.ts";

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 7;

export const EXTRA_ERROR_LABELS: Readonly<Record<string, string>> = {
  MODEL_IMAGE_UNSUPPORTED: "当前模型不支持图像输入。",
  MODEL_FILE_UNSUPPORTED: "当前模型仅支持不超过 64 KiB 的 UTF-8 文本附件。",
  MODEL_ATTACHMENT_UNSUPPORTED: "当前模型运行方式不支持附件。",
  MODEL_ATTACHMENT_UNAVAILABLE: "附件读取失败，请重新上传。",
  BRANCH_HEAD_CONFLICT: "对话分支状态已更新，请刷新后再试。",
  CHECKPOINT_UNAVAILABLE: "轮次检查点不可读取，无法继续。",
  CONVERSATION_UNAVAILABLE: "当前对话权限已失效。",
  MODEL_CONFIGURATION_UNAVAILABLE: "原模型配置不可用。",
  ROOM_READ_ONLY: "当前对话为只读状态，无法操作。",
  TURN_ADMISSION_UNAVAILABLE: "暂时无法核对继续执行权限。",
  NODE_NOT_FOUND: "该轮次节点已不在当前分支历史中，无法分叉。",
  BRANCH_NAME_CONFLICT: "分叉名称重复，请重试。",
  TURN_NOT_FOUND: "未找到对应轮次记录。",
};

const COMPACTION_REASONS: Readonly<Record<string, string>> = {
  NO_COMPRESSIBLE_HISTORY: "当前没有可压缩的历史",
  SUMMARY_OVER_BUDGET: "压缩摘要仍超出输入预算",
  SUMMARY_NOT_SHORTER: "压缩摘要未缩短上下文",
  CONTEXT_INTERRUPTED: "原轮次已暂停或结束",
};

/** 校验待上传附件的数量与大小边界。 */
export function validateAttachmentFile(
  file: { readonly name: string; readonly size: number },
  existingCount: number,
): string | null {
  if (existingCount >= MAX_ATTACHMENTS_PER_MESSAGE) {
    return `单条消息最多添加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件。`;
  }
  if (!file.size || file.size > MAX_ATTACHMENT_BYTES) {
    return `${file.name} 为空或超过 8 MiB 限制。`;
  }
  return null;
}

/** 将可选正文与已就绪附件组装为 Subject Room blocks 载荷。 */
export function buildMessageBlocks(
  text: string,
  attachments: readonly SubjectAttachment[],
): SubjectRoomBlock[] {
  return [
    ...(text.trim() ? [{ type: "text" as const, text }] : []),
    ...attachments.map((item) => ({
      type: item.mime.startsWith("image/") ? "image" as const : "file" as const,
      attachment_id: item.attachment_id,
    })),
  ];
}

export interface SlashCommandSpec {
  readonly id: "compact" | "new";
  readonly command: "/compact" | "/new";
  readonly title: string;
  readonly description: string;
}

export const SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  { id: "compact", command: "/compact", title: "压缩上下文", description: "压缩当前对话历史并释放上下文空间" },
  { id: "new", command: "/new", title: "新建对话", description: "开启空白对话分支，保留当前项目" },
];

export interface MentionTrigger {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

/** 检测输入框光标前的 @工作区文件引用触发片段（排除邮箱地址等非空白前缀）。 */
export function extractMentionTrigger(draft: string, caret = draft.length): MentionTrigger | null {
  const end = Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, end);
  const at = before.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(before[at - 1]!)) return null;
  const query = before.slice(at + 1);
  if (/[\s\r\n]/.test(query)) return null;
  return { start: at, end, query };
}

/** 仅当草稿以斜杠开头且未换行时匹配快捷命令候选。 */
export function matchSlashCommands(draft: string): readonly SlashCommandSpec[] {
  if (!draft.startsWith("/") || draft.includes("\n")) return [];
  const token = draft.trim().split(/\s+/)[0]?.toLowerCase() ?? "/";
  if (draft.trim().includes(" ")) return [];
  return SLASH_COMMANDS.filter((item) => item.command.startsWith(token));
}

/** 解析输入框提交的斜杠命令。 */
export function parseSlashCommand(text: string): { readonly id: SlashCommandSpec["id"]; readonly arg: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/") || trimmed.includes("\n")) return null;
  const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const name = match[1]?.toLowerCase();
  const arg = (match[2] ?? "").trim();
  if (name === "compact") return { id: "compact", arg };
  if (name === "new") return { id: "new", arg };
  return null;
}

/** 从绑定信息提取关联的模型端点后缀（仅用于展示或分组提示）。 */
export function extractBindingEndpoint(binding: SubjectRoomBinding, knownEndpoints: readonly string[] = []): string {
  if (binding.agentName.startsWith("九夏助手 · ")) {
    return binding.agentName.slice("九夏助手 · ".length);
  }
  const parts = binding.roomName.split(" · ").map((s) => s.trim()).filter(Boolean);
  const last = parts.at(-1) ?? "";
  if (knownEndpoints.length && knownEndpoints.some((ep) => ep.slice(0, 80) === last)) {
    return last;
  }
  if ((binding.roomName.startsWith("桌面接管会话 · ") || binding.roomName.startsWith("日常对话 · "))
    && parts.length >= 2 && !/^\d{2}:\d{2}(:\d{2})?$/.test(last)) {
    return last;
  }
  return "";
}

/** 判断绑定是否匹配指定模型端点（兼容多对话房间命名）。 */
export function matchesEndpointBinding(binding: SubjectRoomBinding, endpoint: string): boolean {
  const short = endpoint.slice(0, 80);
  return binding.agentName === `九夏助手 · ${short}` || binding.roomName.endsWith(` · ${short}`);
}

/** 将内部 Room 名称简化为面向用户的对话标题。 */
export function formatConversationTitle(binding: SubjectRoomBinding, knownEndpoints: readonly string[] = []): string {
  const endpointSuffix = extractBindingEndpoint(binding, knownEndpoints);
  let name = binding.roomName.trim();
  if (endpointSuffix && name.endsWith(` · ${endpointSuffix}`)) {
    name = name.slice(0, -(` · ${endpointSuffix}`).length);
  }
  if (name === "桌面会话" || name === "桌面接管会话") return "默认对话";
  if (name === "日常对话") return "快捷对话";
  if (name.startsWith("桌面会话 · ")) return name.slice("桌面会话 · ".length) || "默认对话";
  if (name.startsWith("日常对话 · ")) return name.slice("日常对话 · ".length) || "快捷对话";
  return name || "默认对话";
}

/** 优先使用首条用户消息作为可读历史标题，无消息时回退房间标题。 */
export function summarizeConversationTitle(
  firstUserText: string | null | undefined,
  binding: SubjectRoomBinding,
  knownEndpoints: readonly string[] = [],
): string {
  const cleaned = (firstUserText ?? "").replace(/\s+/g, " ").trim();
  if (cleaned) {
    return cleaned.length > 22 ? cleaned.slice(0, 22) + "…" : cleaned;
  }
  return formatConversationTitle(binding, knownEndpoints);
}

/** 计算当前对话分支上下文占用的可读摘要。 */
export function formatCompactionBudget(status: SubjectCompactionStatus | null): {
  readonly percent: number | null;
  readonly label: string;
  readonly detail: string;
} {
  const budget = status?.budget;
  if (!budget) {
    return { percent: null, label: "暂无上下文占用估算", detail: "" };
  }
  const limit = budget.windowTokens === null ? 0 : budget.windowTokens - budget.reservedOutputTokens;
  const percent = budget.inputTokens !== null && limit > 0
    ? Math.min(100, (100 * budget.inputTokens) / limit)
    : null;
  const label = percent === null
    ? "上下文窗口大小未知"
    : `已用 ${percent.toFixed(1)}%（${budget.inputTokens} / ${limit} Token）`;
  const parts: string[] = [];
  if (budget.threshold !== null) parts.push(`自动压缩阈值 ${budget.threshold}%`);
  if (status?.summary) parts.push(`已压缩至第 ${status.summary.throughSequence} 条`);
  return { percent, label, detail: parts.join(" · ") };
}

/** 用于左侧栏底部和 /compact 候选栏的紧凑上下文摘要。 */
export function formatCompactionCompact(status: SubjectCompactionStatus | null): string {
  const info = formatCompactionBudget(status);
  if (info.percent !== null) return `已用 ${Math.round(info.percent)}%`;
  if (status?.summary) return `已压缩至第 ${status.summary.throughSequence} 条`;
  if (status?.budget?.threshold !== null && status?.budget?.threshold !== undefined) {
    return `自动阈值 ${status.budget.threshold}%`;
  }
  return "输入 /compact 压缩";
}

/** 将后端压缩请求和自动压缩状态转为平实中文提示。 */
export function humanizeCompactionState(status: SubjectCompactionStatus | null): string {
  if (!status) return "";
  const req = status.request;
  if (req?.state === "queued") return "压缩已排队，等待当前对话空闲…";
  if (req?.state === "running") return "正在压缩对话上下文…";
  if (req?.state === "failed") return `压缩未完成：${req.error || "请稍后重试"}`;
  if (req?.state === "done") {
    return req.outcome === "compacted"
      ? "对话上下文已压缩。"
      : "当前没有可压缩的历史，或摘要未缩短上下文。";
  }
  if (status.automatic?.state === "running") return "正在自动压缩上下文…";
  if (status.automatic?.state === "compacted") return "已自动压缩上下文。";
  if (status.automatic?.state === "failed") {
    const why = status.automatic.reason ? (COMPACTION_REASONS[status.automatic.reason] ?? status.automatic.reason) : "";
    return why ? `自动压缩未生效（${why}）。` : "自动压缩未生效。";
  }
  return "";
}

/** 将 Token 数格式化为简洁可读字符串（如 850、12.4k、128k、1.25M）。 */
export function formatTokenCount(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return "—";
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 100_000) {
    const k = tokens / 1000;
    return `${k >= 10 ? k.toFixed(1).replace(/\.0$/, "") : k.toFixed(1)}k`;
  }
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
  return `${(tokens / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

export interface ContextPressure {
  readonly level: "normal" | "warn" | "critical";
  readonly percent: number | null;
  readonly usedTokens: number | null;
  readonly limitTokens: number | null;
  readonly threshold: number | null;
  readonly message: string;
}

/** 判断当前分支上下文是否接近上限，用于仅在临近阈值时展示轻量压缩提示。 */
export function computeContextPressure(status: SubjectCompactionStatus | null): ContextPressure {
  const budget = status?.budget ?? null;
  const limitTokens = budget && budget.windowTokens !== null
    ? Math.max(0, budget.windowTokens - budget.reservedOutputTokens)
    : null;
  const usedTokens = budget?.inputTokens ?? null;
  const threshold = budget?.threshold ?? null;
  const percent = usedTokens !== null && limitTokens !== null && limitTokens > 0
    ? Math.min(100, (100 * usedTokens) / limitTokens)
    : null;

  if (status?.automatic?.state === "failed") {
    return {
      level: "warn",
      percent,
      usedTokens,
      limitTokens,
      threshold,
      message: humanizeCompactionState(status) || "自动压缩未生效，建议手动压缩历史。",
    };
  }
  if (percent === null) {
    return { level: "normal", percent: null, usedTokens, limitTokens, threshold, message: "" };
  }
  const warnAt = threshold !== null ? Math.min(75, Math.max(50, threshold - 5)) : 75;
  const criticalAt = threshold !== null ? Math.max(85, threshold) : 90;
  if (percent >= criticalAt) {
    return {
      level: "critical",
      percent,
      usedTokens,
      limitTokens,
      threshold,
      message: `上下文已用 ${Math.round(percent)}%（${formatTokenCount(usedTokens)} / ${formatTokenCount(limitTokens)}），建议压缩历史`,
    };
  }
  if (percent >= warnAt) {
    return {
      level: "warn",
      percent,
      usedTokens,
      limitTokens,
      threshold,
      message: `上下文已用 ${Math.round(percent)}%（${formatTokenCount(usedTokens)} / ${formatTokenCount(limitTokens)}），可压缩释放空间`,
    };
  }
  return { level: "normal", percent, usedTokens, limitTokens, threshold, message: "" };
}

/** 从 project-agent-chain-turn 返回的步骤中提取可用于 terminal_only 分叉的结算节点 ID。 */
export function resolveTurnForkNodeId(
  steps: readonly { readonly node_id: string; readonly kind: string }[],
): string | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const id = steps[i]?.node_id?.trim();
    if (id) return id;
  }
  return null;
}

export interface ReasoningStage {
  readonly title: string;
  readonly detail: string;
}

/** 将模型思考流切分为阶段性条目，提取每段标题与细节用于时间线展示。 */
export function extractReasoningStages(raw: string): readonly ReasoningStage[] {
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  const chunks = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  const stages: ReasoningStage[] = [];
  for (const chunk of chunks) {
    const lines = chunk.split("\n").map((line) => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    const first = lines[0]!;
    const headingMatch = /^(?:#{1,4}\s+(.+)|\*\*(.+?)\*\*\s*$|(\d+[.、）)])\s*(.+))/.exec(first);
    let title = "";
    let detail = "";
    if (headingMatch) {
      title = (headingMatch[1] ?? headingMatch[2] ?? headingMatch[4] ?? first)
        .replace(/\*\*/g, "")
        .trim();
      detail = lines.slice(1).join("\n").trim();
    } else {
      const cleanFirst = first.replace(/\*\*/g, "").trim();
      const sentenceBreak = /[。！？!?.]\s*/.exec(cleanFirst);
      const clauseBreak = /[，,；;：:]\s*/.exec(cleanFirst);
      if (sentenceBreak && sentenceBreak.index >= 4 && sentenceBreak.index <= 34) {
        title = cleanFirst.slice(0, sentenceBreak.index + 1).trim();
        const restFirst = cleanFirst.slice(sentenceBreak.index + sentenceBreak[0].length).trim();
        detail = [restFirst, ...lines.slice(1)].filter(Boolean).join("\n").trim();
      } else if (cleanFirst.length <= 36) {
        title = cleanFirst;
        detail = lines.slice(1).join("\n").trim();
      } else if (clauseBreak && clauseBreak.index >= 8 && clauseBreak.index <= 30) {
        title = cleanFirst.slice(0, clauseBreak.index).trim();
        const restFirst = cleanFirst.slice(clauseBreak.index + clauseBreak[0].length).trim();
        detail = [restFirst, ...lines.slice(1)].filter(Boolean).join("\n").trim();
      } else {
        title = cleanFirst.slice(0, 32).trimEnd() + "…";
        detail = chunk;
      }
    }
    if (title.length > 42) title = title.slice(0, 40).trimEnd() + "…";
    stages.push({ title, detail });
  }
  return stages;
}

/** 筛出分叉分支上早于当前 Room 的祖先轮次，去除已在当前 Room 展示的重复项与中途补充项。 */
export function mergeInheritedBranchTurns(
  branchTurns: readonly SubjectTurn[],
  roomTurns: readonly SubjectTurn[],
): readonly SubjectTurn[] {
  const roomTurnIds = new Set<string>();
  const roomDeliveryIds = new Set<string>();
  for (const t of roomTurns) {
    if (t.turn_id) roomTurnIds.add(t.turn_id);
    if (t.delivery_id) roomDeliveryIds.add(t.delivery_id);
  }
  const seen = new Set<string>();
  const out: SubjectTurn[] = [];
  for (const t of branchTurns) {
    if (t.position !== null && t.position > 0) continue;
    if (t.turn_id && roomTurnIds.has(t.turn_id)) continue;
    if (t.delivery_id && roomDeliveryIds.has(t.delivery_id)) continue;
    if (t.state !== "completed") continue;
    const dedupeKey = t.turn_id || t.delivery_id;
    if (dedupeKey) {
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
    }
    out.push(t);
  }
  return out;
}
