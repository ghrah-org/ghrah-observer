import type {
  ObserverDesktopActionSpec, ObserverDesktopContextItem, ObserverJson,
} from "../host-contract.ts";

export const DESKTOP_CONTEXT_BEGIN = "[[OBSERVER_DESKTOP_CONTEXT]]";
export const DESKTOP_CONTEXT_END = "[[/OBSERVER_DESKTOP_CONTEXT]]";
export const MAX_TAKEOVER_STEPS = 12;

export interface DesktopWindowOverview {
  readonly windowId: string;
  readonly appId: string;
  readonly entry: string;
  readonly title: string;
  readonly minimized: boolean;
  readonly maximized: boolean;
  readonly front: boolean;
  readonly tabCount: number;
  readonly hasGuestLoan: boolean;
}

export interface DesktopAvailableApp {
  readonly appId: string;
  readonly entry: string;
  readonly title: string;
  readonly running: boolean;
  readonly windowCount: number;
  readonly native: boolean;
}

export interface DesktopInspection {
  readonly desktopId: string;
  readonly frontWindow: { readonly windowId: string; readonly appId: string; readonly title: string } | null;
  readonly availableApps: readonly DesktopAvailableApp[];
  readonly windows: readonly DesktopWindowOverview[];
  readonly appStates: Readonly<Record<string, Readonly<Record<string, ObserverJson>>>>;
  readonly capabilities: Readonly<Record<string, readonly ObserverDesktopActionSpec[]>>;
}

export interface TakeoverStep {
  readonly target: string;
  readonly action: string;
  readonly args: Readonly<Record<string, ObserverJson>>;
  readonly reason: string;
}

export interface TakeoverPlan {
  readonly id: string;
  readonly summary: string;
  readonly continueAfter: boolean;
  readonly steps: readonly TakeoverStep[];
}

export interface MentionedFileContext {
  readonly path: string;
  readonly relativePath: string;
  readonly excerpt?: string;
  readonly truncated?: boolean;
}

export interface WorkspacePromptContext {
  readonly cwd: string | null;
  readonly readRoots: readonly string[];
  readonly writeRoots: readonly string[];
  readonly tools: readonly string[];
  readonly mentionedFiles?: readonly MentionedFileContext[];
}
export interface ParsedReply {
  readonly prose: string;
  readonly plan: TakeoverPlan | null;
  readonly parseError: string | null;
}

export const SYSTEM_DESKTOP_ACTIONS: readonly ObserverDesktopActionSpec[] = [
  {
    name: "open_app",
    title: "打开或聚焦应用",
    description: "启动或把指定桌面应用切到前台，参数 app 可填应用标识或标题（如 subject、editor、preferences 或任意已登记组件名）",
    risk: "write",
    parameters: { app: "应用标识或名称，如 subject / editor / preferences" },
  },
  {
    name: "focus_window",
    title: "聚焦窗口",
    description: "将已打开的指定窗口恢复并置于最前",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选，精确窗口 ID" },
  },
  {
    name: "minimize_window",
    title: "最小化窗口",
    description: "最小化指定窗口",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选，精确窗口 ID" },
  },
  {
    name: "maximize_window",
    title: "最大化/还原窗口",
    description: "切换或指定窗口的最大化状态",
    risk: "write",
    parameters: { app: "应用标识或名称", maximized: "可选布尔值，默认 true" },
  },
  {
    name: "close_window",
    title: "关闭窗口",
    description: "关闭指定窗口（后台保留应用与数据，不停止后端服务）",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选，精确窗口 ID" },
  },
  {
    name: "new_window",
    title: "新建同应用窗口",
    description: "为运行中的应用开启一个新窗口",
    risk: "write",
    parameters: { app: "应用标识或名称" },
  },
  {
    name: "new_tab",
    title: "新建窗口标签",
    description: "在指定应用窗口中新增标签页",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选，精确窗口 ID" },
  },
  {
    name: "arrange_windows",
    title: "排布多窗口布局",
    description: "自动排布多个桌面窗口（side-by-side 左右并排 / focus-split 左主右辅 / grid 网格 / cascade 层叠）",
    risk: "write",
    parameters: {
      layout: "side-by-side | focus-split | grid | cascade",
      apps: "可选字符串数组，指定参与排布的应用顺序，如 [\"subject\", \"editor\"]",
    },
  },
  {
    name: "lend_tab",
    title: "跨窗借入标签",
    description: "通过桌面协议将来源应用（如 Subject）当前可借出的 Room 标签借入文本编辑器并排协作",
    risk: "write",
    parameters: { from_app: "可选来源应用，默认 subject", to_app: "可选目标应用，默认 editor" },
  },
  {
    name: "return_tab",
    title: "归还借入标签",
    description: "将借入到目标窗口的标签归还来源应用",
    risk: "write",
    parameters: { app: "可选目标应用，默认 editor" },
  },
  {
    name: "transfer_text",
    title: "跨窗口内容流转",
    description: "读取来源窗口的当前选区或内容，并写入或引用到目标窗口",
    risk: "write",
    parameters: {
      from_app: "来源应用，如 editor 或 subject",
      to_app: "目标应用，如 subject 或 editor",
      mode: "可选 replace | append | quote",
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObserverJson(value: unknown): value is ObserverJson {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isObserverJson);
  if (isRecord(value)) return Object.values(value).every(isObserverJson);
  return false;
}

function hashPlan(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** 从 Subject Agent 回复中提取经过严格校验的 desktop-actions 接管计划。 */
export function parseTakeoverPlan(replyText: string, planKeyPrefix = "plan"): ParsedReply {
  const regex = /```desktop-actions?\s*\n([\s\S]*?)```/i;
  const match = regex.exec(replyText);
  if (!match) return { prose: replyText.trim(), plan: null, parseError: null };
  const prose = (replyText.slice(0, match.index) + replyText.slice(match.index + match[0].length)).trim();
  const rawJson = match[1]?.trim() ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { prose, plan: null, parseError: "Agent 返回的桌面动作 JSON 格式无效，未执行任何操作。" };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.steps)) {
    return { prose, plan: null, parseError: "桌面动作计划缺少 steps 数组。" };
  }
  if (!parsed.steps.length) {
    return { prose, plan: null, parseError: null };
  }
  if (parsed.steps.length > MAX_TAKEOVER_STEPS) {
    return { prose, plan: null, parseError: `单次接管步骤超过上限（最多 ${MAX_TAKEOVER_STEPS} 步）。` };
  }
  const steps: TakeoverStep[] = [];
  for (const rawStep of parsed.steps) {
    if (!isRecord(rawStep) || typeof rawStep.target !== "string" || typeof rawStep.action !== "string") {
      return { prose, plan: null, parseError: "存在缺少 target 或 action 字段的接管步骤。" };
    }
    const target = rawStep.target.trim().toLowerCase();
    const action = rawStep.action.trim();
    if (!target || !action) {
      return { prose, plan: null, parseError: "存在空的 target 或 action。" };
    }
    const argsRaw = rawStep.args ?? {};
    if (!isRecord(argsRaw) || !isObserverJson(argsRaw)) {
      return { prose, plan: null, parseError: `步骤 ${target}.${action} 的 args 必须为合法 JSON 对象。` };
    }
    const reason = typeof rawStep.reason === "string" ? rawStep.reason.trim() : "";
    steps.push({
      target,
      action,
      args: argsRaw as Readonly<Record<string, ObserverJson>>,
      reason,
    });
  }
  const summary = typeof parsed.summary === "string" && parsed.summary.trim()
    ? parsed.summary.trim()
    : `执行 ${steps.length} 项桌面操作`;
  const continueAfter = parsed.continue === true;
  const id = `${planKeyPrefix}:${hashPlan(rawJson)}`;
  return {
    prose,
    plan: { id, summary, continueAfter, steps },
    parseError: null,
  };
}

/** 为 Subject 桌面接管助手生成系统提示词，涵盖通用桌面动作与动态应用能力规范。 */
export function buildDesktopTakeoverSystemPrompt(): string {
  return [
    "你是运行在 Observer 桌面上的 Subject 桌面接管助手，可通过每条消息附带的实时桌面上下文感知所有窗口、应用状态与能力，并完成单窗口或跨窗口协作。",
    "系统桌面动作（target=\"desktop\"）：",
    "- open_app({app}) 打开或聚焦应用（如 subject/editor/preferences 或任意已登记组件名）",
    "- focus_window({app|window_id}) / minimize_window({app|window_id}) / maximize_window({app|window_id,maximized}) / close_window({app|window_id})",
    "- new_window({app}) / new_tab({app|window_id})",
    "- arrange_windows({layout:\"side-by-side\"|\"focus-split\"|\"grid\"|\"cascade\", apps?:string[]}) 多窗口排布",
    "- lend_tab({from_app?,to_app?}) / return_tab({}) 跨窗借入或归还 Room 标签",
    "- transfer_text({from_app,to_app,mode?:\"replace\"|\"append\"|\"quote\"}) 跨窗文本流转",
    "应用内部动作：以实时上下文 caps 中列出的 target 与 action 为准（含动态挂载的任意第三方应用）。",
    "回复规则：",
    "1. 先用简洁平实的中文说明判断与将执行的操作。",
    "2. 如果上下文中包含已授权工作区（workspace）并绑定了原生工具（list_directory / read_file / search_files / write_file / edit_file / execute_command），读写/修改文件或执行命令时直接调用对应原生工具，不要把它们包装进 desktop-actions。局部修改已有文件优先使用 edit_file；写入、修改与终端命令会由系统自动发起用户审批；完成后在回复中明确实际路径或执行结果。",
    "3. 需要操作桌面或窗口时，在回复末尾输出一个 ```desktop-actions JSON 代码块：",
    '{"summary":"简短总结","continue":false,"steps":[{"target":"desktop或应用ID","action":"动作名","args":{},"reason":"步骤目的"}]}',
    "4. 仅调用上下文 caps 中声明的动作；如需先读取窗口再继续改写，可设 continue=true，系统会自动回传真实结果。",
  ].join("\n");
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(JSON.stringify(text)).length;
}

function clipText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function compactState(state: Readonly<Record<string, ObserverJson>>, maxStr: number): Record<string, ObserverJson> {
  const out: Record<string, ObserverJson> = {};
  for (const [key, val] of Object.entries(state)) {
    if (typeof val === "string") out[key] = clipText(val, maxStr);
    else if (Array.isArray(val)) out[key] = val.slice(0, 8);
    else out[key] = val;
  }
  return out;
}

/** 构造发送给 Subject Agent 的紧凑实时桌面状态与能力上下文块（严控 UTF-8 字节预算）。 */
export function buildDesktopContextPreamble(
  inspection: DesktopInspection,
  chips: readonly ObserverDesktopContextItem[],
  maxBytes = 2600,
  workspace?: WorkspacePromptContext | null,
): string {
  const compactCaps: Record<string, string[]> = {};
  for (const [appId, specs] of Object.entries(inspection.capabilities)) {
    compactCaps[appId] = specs.map((spec) => {
      const keys = spec.parameters ? Object.keys(spec.parameters) : [];
      return keys.length ? `${spec.name}(${keys.join(",")})` : spec.name;
    });
  }
  const makeBlock = (strCap: number, includeStates: boolean, mentionCap: number) => {
    const states: Record<string, ObserverJson> = {};
    if (includeStates) {
      for (const [appId, st] of Object.entries(inspection.appStates)) {
        states[appId] = compactState(st, strCap);
      }
    }
    const mentioned = workspace?.mentionedFiles?.length
      ? workspace.mentionedFiles.map((item) => ({
        path: item.path,
        relative_path: item.relativePath,
        ...(mentionCap > 0 && item.excerpt ? {
          excerpt: clipText(item.excerpt, mentionCap),
          ...(item.truncated || item.excerpt.length > mentionCap ? { truncated: true } : {}),
        } : {}),
      }))
      : null;
    const payload = {
      front: inspection.frontWindow?.appId ?? null,
      apps: inspection.availableApps.map((a) => `${a.appId}${a.running ? "*" : ""}`),
      open_windows: inspection.windows.map((w) => ({
        app: w.appId,
        title: w.title,
        ...(w.front ? { front: true } : {}),
        ...(w.minimized ? { min: true } : {}),
        ...(w.hasGuestLoan ? { loan: true } : {}),
      })),
      ...(includeStates ? { states } : {}),
      ...(workspace && (workspace.readRoots.length || workspace.writeRoots.length || mentioned) ? {
        workspace: {
          cwd: workspace.cwd,
          read_roots: workspace.readRoots,
          write_roots: workspace.writeRoots,
          fs_tools: workspace.tools,
          ...(mentioned ? { mentioned_files: mentioned } : {}),
        },
      } : {}),
      caps: compactCaps,
      fmt: '如需操控窗口，在回复末尾输出 ```desktop-actions\\n{"summary":"...","continue":false,"steps":[{"target":"desktop或应用ID","action":"动作名","args":{},"reason":"目的"}]}\\n```',
      ...(chips.length ? {
        quoted_context: chips.map((chip) => ({
          app: chip.sourceApp,
          label: chip.label,
          text: chip.text,
        })),
      } : {}),
    };
    return `${DESKTOP_CONTEXT_BEGIN}\n${JSON.stringify(payload)}\n${DESKTOP_CONTEXT_END}`;
  };

  for (const [cap, includeStates, mentionCap] of [
    [360, true, 280],
    [140, true, 120],
    [60, true, 0],
    [80, false, 0],
  ] as const) {
    const candidate = makeBlock(cap, includeStates, mentionCap);
    if (utf8ByteLength(candidate) <= maxBytes) return candidate;
  }
  return makeBlock(40, false, 0);
}

/** 把用户可见提问与附带的桌面实时上下文拆开，保持对话气泡整洁可读。 */
export function splitMessageContext(raw: string): {
  readonly userText: string;
  readonly hasContext: boolean;
  readonly windowCount: number;
  readonly quoteCount: number;
  readonly observation: boolean;
} {
  const start = raw.indexOf(DESKTOP_CONTEXT_BEGIN);
  const end = raw.indexOf(DESKTOP_CONTEXT_END);
  if (start === -1 || end === -1 || end < start) {
    return {
      userText: raw,
      hasContext: false,
      windowCount: 0,
      quoteCount: 0,
      observation: raw.startsWith("[桌面执行回执]"),
    };
  }
  const jsonSlice = raw.slice(start + DESKTOP_CONTEXT_BEGIN.length, end).trim();
  const userText = (raw.slice(0, start) + raw.slice(end + DESKTOP_CONTEXT_END.length)).trim();
  let windowCount = 0;
  let quoteCount = 0;
  try {
    const parsed: unknown = JSON.parse(jsonSlice);
    if (isRecord(parsed)) {
      if (Array.isArray(parsed.open_windows)) windowCount = parsed.open_windows.length;
      if (Array.isArray(parsed.quoted_context)) quoteCount = parsed.quoted_context.length;
    }
  } catch { /* 忽略非结构化上下文块。 */ }
  return {
    userText,
    hasContext: true,
    windowCount,
    quoteCount,
    observation: userText.startsWith("[桌面执行回执]"),
  };
}

/** 解析单个动作的风险等级，未知动作按 write 保守处理。 */
export function resolveStepRisk(
  step: TakeoverStep,
  capabilities: Readonly<Record<string, readonly ObserverDesktopActionSpec[]>>,
): "read" | "write" | "destructive" {
  const list = capabilities[step.target] ?? [];
  return list.find((spec) => spec.name === step.action)?.risk ?? "write";
}

const APP_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  desktop: "桌面",
  subject: "Subject",
  editor: "文本编辑器",
  preferences: "桌面设置",
};

const ACTION_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  open_app: "打开应用",
  focus_window: "切换前台窗口",
  minimize_window: "最小化窗口",
  maximize_window: "调整窗口大小",
  close_window: "关闭窗口",
  new_window: "新建窗口",
  new_tab: "新建标签页",
  arrange_windows: "排布多窗口",
  lend_tab: "跨窗借入标签",
  return_tab: "归还借入标签",
  transfer_text: "跨窗传递内容",
  read_document: "读取文档内容",
  write_document: "更新文档内容",
  append_text: "追加内容",
  replace_selection: "替换选中内容",
  clear_document: "清空文档",
  send_selection_to_room: "引用内容到对话",
  set_wallpaper: "切换桌面壁纸",
  set_layout: "调整桌面布局",
  set_theme: "调整外观主题",
  open_project: "切换项目",
  create_project: "创建项目",
  open_room: "打开对话",
  create_room: "新建对话",
  switch_view: "切换视图",
  insert_draft: "填入输入框",
};

function extractPartialActionSummary(block: string): string {
  const match = /"summary"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(block);
  if (!match?.[1]) return "";
  try {
    const parsed = JSON.parse(`"${match[1]}"`);
    return typeof parsed === "string" ? parsed.trim() : "";
  } catch {
    return match[1].trim();
  }
}

/** 将流式预览正文与完整或尚未闭合的 desktop-actions 块分离，避免流式阶段闪烁原始 JSON，并提取当前规划摘要。 */
export function splitStreamingPreview(raw: string): {
  readonly prose: string;
  readonly planningActions: boolean;
  readonly actionSummary: string;
  readonly actionBytes: number;
} {
  const closed = /```desktop-actions?[ \t]*\r?\n([\s\S]*?)```/g;
  let planningActions = false;
  let actionSummary = "";
  let actionBytes = 0;
  let cleaned = raw.replace(closed, (_whole, body: string) => {
    planningActions = true;
    actionBytes += new TextEncoder().encode(body).length;
    if (!actionSummary) actionSummary = extractPartialActionSummary(body);
    return "";
  });
  const openIdx = cleaned.search(/(?:^|\r?\n)[ \t]*```desktop-actions?\b/);
  if (openIdx !== -1) {
    planningActions = true;
    const tail = cleaned.slice(openIdx);
    const bodyStart = tail.indexOf("\n");
    const body = bodyStart === -1 ? "" : tail.slice(bodyStart + 1);
    actionBytes += new TextEncoder().encode(body).length;
    if (!actionSummary) actionSummary = extractPartialActionSummary(body);
    cleaned = cleaned.slice(0, openIdx);
  } else {
    const partialFence = /(?:^|\r?\n)[ \t]*```(?:d(?:e(?:s(?:k(?:t(?:o(?:p(?:-a?(?:c(?:t(?:i(?:o(?:n(?:s)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/;
    if (partialFence.test(cleaned)) {
      cleaned = cleaned.replace(partialFence, "");
    }
  }
  return { prose: cleaned.trimEnd(), planningActions, actionSummary, actionBytes };
}

/** 将步骤的 target/action 转为平实可读的中文动作标签，隐藏底层协议命名。 */
export function humanizeStep(
  step: Pick<TakeoverStep, "target" | "action" | "reason">,
  capabilities: Readonly<Record<string, readonly ObserverDesktopActionSpec[]>>,
): { readonly appLabel: string; readonly actionLabel: string } {
  const appLabel = APP_DISPLAY_NAMES[step.target] ?? step.target;
  const spec = (capabilities[step.target] ?? []).find((item) => item.name === step.action);
  const actionLabel = spec?.title ?? ACTION_DISPLAY_NAMES[step.action] ?? step.action;
  return { appLabel, actionLabel };
}
