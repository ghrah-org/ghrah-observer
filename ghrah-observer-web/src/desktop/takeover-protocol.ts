// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

import type {
  ObserverDesktopActionSpec,
  ObserverDesktopInspection,
  ObserverDesktopParamSpec,
  ObserverJson,
  ObserverParsedDesktopReply,
  ObserverTakeoverPlan,
  ObserverTakeoverStep,
} from "../host-contract.ts";

export const DESKTOP_CONTEXT_BEGIN = "[[OBSERVER_DESKTOP_CONTEXT]]";
export const DESKTOP_CONTEXT_END = "[[/OBSERVER_DESKTOP_CONTEXT]]";
export const MAX_TAKEOVER_STEPS = 12;

export const SYSTEM_DESKTOP_ACTIONS: readonly ObserverDesktopActionSpec[] = [
  {
    name: "open_app",
    title: "打开或聚焦应用",
    description: "启动或把指定桌面应用切到前台，参数 app 可填应用标识或标题（如 preferences、subject 或已登记应用名）",
    risk: "write",
    parameters: { app: "应用标识或名称" },
    paramSpecs: { app: { type: "string", required: true } },
  },
  {
    name: "focus_window",
    title: "聚焦窗口",
    description: "将已打开的指定窗口恢复并置于最前",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
    paramSpecs: { app: { type: "string" }, window_id: { type: "string" } },
  },
  {
    name: "minimize_window",
    title: "最小化窗口",
    description: "最小化指定窗口",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
    paramSpecs: { app: { type: "string" }, window_id: { type: "string" } },
  },
  {
    name: "maximize_window",
    title: "最大化或还原窗口",
    description: "切换或指定窗口的最大化状态",
    risk: "write",
    parameters: { app: "应用标识或名称", maximized: "可选布尔值，默认 true" },
    paramSpecs: { app: { type: "string", required: true }, maximized: { type: "boolean" } },
  },
  {
    name: "close_window",
    title: "关闭窗口",
    description: "关闭指定窗口（后台保留应用与数据）",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
    paramSpecs: { app: { type: "string" }, window_id: { type: "string" } },
  },
  {
    name: "new_window",
    title: "新建窗口",
    description: "为运行中的应用开启一个新窗口",
    risk: "write",
    parameters: { app: "应用标识或名称" },
    paramSpecs: { app: { type: "string", required: true } },
  },
  {
    name: "new_tab",
    title: "新建标签页",
    description: "在指定应用窗口中新增标签页",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
    paramSpecs: { app: { type: "string" }, window_id: { type: "string" } },
  },
  {
    name: "arrange_windows",
    title: "排布多窗口",
    description: "排布多个桌面窗口（side-by-side 左右并排 / focus-split 左主右辅 / grid 网格 / cascade 层叠）",
    risk: "write",
    parameters: {
      layout: "side-by-side | focus-split | grid | cascade",
      apps: "可选字符串数组，指定参与排布的应用顺序",
    },
    paramSpecs: {
      layout: { enum: ["side-by-side", "focus-split", "grid", "cascade"], required: true },
      apps: { type: "string[]" },
    },
  },
  {
    name: "lend_tab",
    title: "跨窗借入标签",
    description: "将来源应用可借出的标签借入支持接纳的目标窗口",
    risk: "write",
    parameters: { from_app: "可选来源应用", to_app: "可选目标应用" },
    paramSpecs: { from_app: { type: "string" }, to_app: { type: "string" } },
  },
  {
    name: "return_tab",
    title: "归还借入标签",
    description: "将借入到目标窗口的标签归还来源应用",
    risk: "write",
    parameters: { app: "可选目标应用" },
    paramSpecs: { app: { type: "string" } },
  },
  {
    name: "transfer_text",
    title: "跨窗传递文本",
    description: "读取来源窗口的当前选区或正文并写入目标窗口",
    risk: "write",
    parameters: {
      from_app: "来源应用",
      to_app: "目标应用",
      mode: "可选 replace | append | quote",
    },
    paramSpecs: {
      from_app: { type: "string", required: true },
      to_app: { type: "string", required: true },
      mode: { enum: ["replace", "append", "quote"] },
    },
  },
];

const FALLBACK_APP_NAMES: Readonly<Record<string, string>> = {
  desktop: "桌面",
  subject: "Agent",
  preferences: "桌面设置",
  widgets: "桌面小组件",
};

const FALLBACK_ACTION_NAMES: Readonly<Record<string, string>> = {
  open_app: "打开应用",
  focus_window: "聚焦窗口",
  minimize_window: "最小化窗口",
  maximize_window: "调整窗口大小",
  close_window: "关闭窗口",
  new_window: "新建窗口",
  new_tab: "新建标签页",
  arrange_windows: "排布多窗口",
  lend_tab: "跨窗借入标签",
  return_tab: "归还借入标签",
  transfer_text: "跨窗传递文本",
};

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

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function clipText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function compactState(state: Readonly<Record<string, ObserverJson>>, maxStr: number): Record<string, ObserverJson> {
  const out: Record<string, ObserverJson> = {};
  for (const [key, val] of Object.entries(state)) {
    if (typeof val === "string") out[key] = clipText(val, maxStr);
    else if (Array.isArray(val)) out[key] = val.slice(0, 12);
    else out[key] = val;
  }
  return out;
}

function encodeParamToken(name: string, spec?: ObserverDesktopParamSpec): string {
  if (!spec) return name;
  let suffix = "";
  if (spec.enum?.length) {
    suffix = ":" + spec.enum.join("|");
  } else if (spec.type === "boolean") {
    suffix = ":bool";
  } else if (spec.type === "number") {
    suffix = ":num";
  } else if (spec.type === "string[]") {
    suffix = ":str[]";
  }
  return `${name}${suffix}${spec.required ? "!" : ""}`;
}

/** 将应用自描述动作编码为紧凑带类型 cap 串，新应用无需改动协议白名单。 */
export function encodeActionCap(spec: ObserverDesktopActionSpec): string {
  if (spec.contentRef) return `${spec.name}(content_ref!)`;
  const names = new Set<string>([
    ...Object.keys(spec.parameters ?? {}),
    ...Object.keys(spec.paramSpecs ?? {}),
  ]);
  if (!names.size) return spec.name;
  const tokens = Array.from(names).map((key) => encodeParamToken(key, spec.paramSpecs?.[key]));
  return `${spec.name}(${tokens.join(",")})`;
}

/** 按本地语义和已注册应用关键词决定是否附带桌面上下文，普通聊天零开销。 */
export function routeDesktopContext(
  text: string,
  desktop: ObserverDesktopInspection,
  options: { readonly followup?: boolean } = {},
): boolean {
  if (options.followup) return true;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  const windowIntent = /桌面|窗口|分屏|并排|层叠|网格布局|最小化|最大化|还原窗口|关闭窗口|切换窗口|打开设置|切换应用|\b(?:desktop|windows?)\b/i.test(trimmed);
  if (windowIntent) return true;
  if (desktop.appKeywords?.some((kw) => kw.length > 1 && lower.includes(kw.toLowerCase()))) {
    return true;
  }
  const namedApp = desktop.availableApps.some((app) =>
    (app.title.length > 1 && trimmed.includes(app.title))
    || (app.appId.length > 1 && app.appId !== "subject" && lower.includes(app.appId.toLowerCase())),
  );
  if (namedApp && /打开|启动|切到|切换|关闭|最小化|最大化|聚焦|显示|隐藏|查看|新建|操作|\b(?:open|launch|close|switch|focus|show|hide)\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

/** 构造紧凑桌面实时状态与自描述能力声明块，严控 UTF-8 字节预算。 */
export function buildDesktopContextPreamble(
  inspection: ObserverDesktopInspection,
  maxBytes = 2800,
): string {
  const compactCaps: Record<string, string[]> = {};
  for (const [appId, specs] of Object.entries(inspection.capabilities)) {
    compactCaps[appId] = specs.map(encodeActionCap);
  }
  const makeBlock = (strCap: number, includeStates: boolean) => {
    const states: Record<string, ObserverJson> = {};
    if (includeStates) {
      for (const [appId, st] of Object.entries(inspection.appStates)) {
        states[appId] = compactState(st, strCap);
      }
    }
    const payload = {
      front: inspection.frontWindow?.appId ?? null,
      apps: inspection.availableApps.map((a) => `${a.appId}(${a.title})${a.running ? "*" : ""}`),
      open_windows: inspection.windows.map((w) => ({
        app: w.appId,
        title: w.title,
        ...(w.front ? { front: true } : {}),
        ...(w.minimized ? { min: true } : {}),
        ...(w.maximized ? { max: true } : {}),
        ...(w.hasGuestLoan ? { loan: true } : {}),
      })),
      ...(includeStates ? { states } : {}),
      caps: compactCaps,
      client_tools: "v2",
      fmt: '只调用 desktop_batch 工具提交步骤：{"summary":"简短中文摘要","steps":[{"target":"desktop","action":"open_app","args":{"app":"preferences"}}],"continue":false}。打开/关闭/排布应用一律用 target="desktop"；应用内操作用对应 caps 键名；标有 (content_ref!) 的写正文动作把正文放回复文本且 args 仅传 {"content_ref":"reply"}；可选参数不需要时直接省略勿传 null；仅末步读取后还需分析时设 continue=true。',
    };
    return `${DESKTOP_CONTEXT_BEGIN}\n${JSON.stringify(payload)}\n${DESKTOP_CONTEXT_END}`;
  };
  for (const [cap, includeStates] of [[240, true], [100, true], [60, false]] as const) {
    const candidate = makeBlock(cap, includeStates);
    if (utf8ByteLength(candidate) <= maxBytes) return candidate;
  }
  return makeBlock(40, false);
}

/** 从助手回复中提取经过严格校验的桌面操作计划（支持原生计划头和兼容围栏）。 */
export function parseTakeoverPlan(
  replyText: string,
  planKeyPrefix = "plan",
  capabilities: Readonly<Record<string, readonly ObserverDesktopActionSpec[]>> = {},
  appTitles: Readonly<Record<string, string>> = {},
): ObserverParsedDesktopReply {
  const header = "[[OBSERVER_PLAN_V1]]";
  const native = replyText.startsWith(header);
  const invalid: ObserverParsedDesktopReply = {
    prose: "",
    plan: null,
    parseError: "桌面动作参数无效，未执行任何操作。",
  };
  if (replyText.trim() === "[[OBSERVER_INVALID_PLAN]]") return invalid;
  const boundary = replyText.indexOf("\n");
  const match = native ? null : /```desktop-actions?\s*\n([\s\S]*?)```/i.exec(replyText);
  if (!native && !match) {
    if (/```desktop-actions?\b/i.test(replyText)) return invalid;
    return { prose: replyText.trim(), plan: null, parseError: null };
  }
  const prose = match
    ? (replyText.slice(0, match.index) + replyText.slice(match.index + match[0].length)).trim()
    : "";
  if (/```desktop-actions?\b/i.test(prose)) return invalid;
  const rawJson = match ? match[1]!.trim() : replyText.slice(header.length, boundary < 0 ? undefined : boundary);
  const draft = native && boundary >= 0 ? replyText.slice(boundary + 1) : "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { prose, plan: null, parseError: "桌面动作 JSON 格式无效，未执行任何操作。" };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.steps)) {
    return { prose, plan: null, parseError: "桌面动作计划缺少 steps 数组。" };
  }
  if (!parsed.steps.length) return invalid;
  if (parsed.steps.length > MAX_TAKEOVER_STEPS) {
    return { prose, plan: null, parseError: `单次桌面操作步骤超过上限（最多 ${MAX_TAKEOVER_STEPS} 步）。` };
  }
  let usedDraft = false;
  const steps: ObserverTakeoverStep[] = [];
  for (const rawStep of parsed.steps) {
    if (!isRecord(rawStep) || typeof rawStep.target !== "string" || typeof rawStep.action !== "string") {
      return { prose, plan: null, parseError: "存在缺少 target 或 action 字段的桌面操作步骤。" };
    }
    const target = rawStep.target.trim().toLowerCase();
    const action = rawStep.action.trim();
    if (!target || !action) return { prose, plan: null, parseError: "存在空的 target 或 action。" };
    let argsRaw = rawStep.args ?? {};
    if (!isRecord(argsRaw) || !isObserverJson(argsRaw)) {
      return { prose, plan: null, parseError: `步骤 ${target}.${action} 的参数必须为合法 JSON 对象。` };
    }
    const spec = (capabilities[target] ?? []).find((item) => item.name === action);
    const needsContentRef = spec?.contentRef === true
      || (!spec && "content_ref" in argsRaw);
    if (needsContentRef && (native || argsRaw.content_ref === "reply")) {
      const content = native ? draft : prose;
      if (usedDraft || argsRaw.content_ref !== "reply" || Object.keys(argsRaw).length !== 1 || !content.trim()) {
        return invalid;
      }
      usedDraft = true;
      argsRaw = { text: content };
    } else if ("content_ref" in argsRaw || (needsContentRef && (typeof argsRaw.text !== "string" || !argsRaw.text.trim()))) {
      return invalid;
    }
    const reason = typeof rawStep.reason === "string" ? rawStep.reason.trim() : "";
    steps.push({
      target,
      action,
      args: argsRaw as Readonly<Record<string, ObserverJson>>,
      reason,
    });
  }
  if (draft && !usedDraft) return invalid;
  const fallbackSummary = steps
    .slice(0, 2)
    .map((s) => humanizeDesktopStep(s, capabilities, appTitles).actionLabel)
    .join(" · ") + (steps.length > 2 ? ` 等 ${steps.length} 项操作` : "");
  const summary = typeof parsed.summary === "string" && parsed.summary.trim()
    ? parsed.summary.trim()
    : fallbackSummary || `执行 ${steps.length} 项桌面操作`;
  const continueAfter = parsed.continue === true;
  const id = `${planKeyPrefix}:${hashPlan(native || rawJson.includes("content_ref") ? replyText : rawJson)}`;
  const plan: ObserverTakeoverPlan = { id, summary, continueAfter, steps };
  return { prose, plan, parseError: null };
}

export function resolveStepRisk(
  step: ObserverTakeoverStep,
  capabilities: Readonly<Record<string, readonly ObserverDesktopActionSpec[]>>,
): "read" | "write" | "destructive" {
  const list = capabilities[step.target] ?? [];
  return list.find((spec) => spec.name === step.action)?.risk ?? "write";
}

export function humanizeDesktopStep(
  step: Pick<ObserverTakeoverStep, "target" | "action" | "reason">,
  capabilities: Readonly<Record<string, readonly ObserverDesktopActionSpec[]>> = {},
  appTitles: Readonly<Record<string, string>> = {},
): { readonly appLabel: string; readonly actionLabel: string } {
  const appLabel = appTitles[step.target] ?? FALLBACK_APP_NAMES[step.target] ?? step.target;
  const spec = (capabilities[step.target] ?? []).find((item) => item.name === step.action);
  const actionLabel = spec?.title ?? FALLBACK_ACTION_NAMES[step.action] ?? step.action;
  return { appLabel, actionLabel };
}
