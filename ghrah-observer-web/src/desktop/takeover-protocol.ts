// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

import type {
  ObserverDesktopActionSpec,
  ObserverDesktopInspection,
  ObserverJson,
  ObserverParsedDesktopReply,
  ObserverTakeoverPlan,
  ObserverTakeoverStep,
} from "../host-contract.ts";

export const DESKTOP_CONTEXT_BEGIN = "[[OBSERVER_DESKTOP_CONTEXT]]";
export const DESKTOP_CONTEXT_END = "[[/OBSERVER_DESKTOP_CONTEXT]]";
export const MAX_TAKEOVER_STEPS = 12;

const CONTENT_REF_ACTIONS = new Set([
  "editor.write_document",
  "editor.append_text",
  "editor.replace_selection",
  "widgets.write_note",
  "widgets.append_note",
]);

export const SYSTEM_DESKTOP_ACTIONS: readonly ObserverDesktopActionSpec[] = [
  {
    name: "open_app",
    title: "打开或聚焦应用",
    description: "启动或把指定桌面应用切到前台，参数 app 可填应用标识或标题（如 preferences、subject 或已登记应用名）",
    risk: "write",
    parameters: { app: "应用标识或名称" },
  },
  {
    name: "focus_window",
    title: "聚焦窗口",
    description: "将已打开的指定窗口恢复并置于最前",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
  },
  {
    name: "minimize_window",
    title: "最小化窗口",
    description: "最小化指定窗口",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
  },
  {
    name: "maximize_window",
    title: "最大化或还原窗口",
    description: "切换或指定窗口的最大化状态",
    risk: "write",
    parameters: { app: "应用标识或名称", maximized: "可选布尔值，默认 true" },
  },
  {
    name: "close_window",
    title: "关闭窗口",
    description: "关闭指定窗口（后台保留应用与数据）",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
  },
  {
    name: "new_window",
    title: "新建窗口",
    description: "为运行中的应用开启一个新窗口",
    risk: "write",
    parameters: { app: "应用标识或名称" },
  },
  {
    name: "new_tab",
    title: "新建标签页",
    description: "在指定应用窗口中新增标签页",
    risk: "write",
    parameters: { app: "应用标识或名称", window_id: "可选窗口 ID" },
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
  },
  {
    name: "lend_tab",
    title: "跨窗借入标签",
    description: "将来源应用可借出的标签借入支持接纳的目标窗口",
    risk: "write",
    parameters: { from_app: "可选来源应用", to_app: "可选目标应用" },
  },
  {
    name: "return_tab",
    title: "归还借入标签",
    description: "将借入到目标窗口的标签归还来源应用",
    risk: "write",
    parameters: { app: "可选目标应用" },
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
  },
];

const APP_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  desktop: "桌面",
  subject: "Agent",
  editor: "文本编辑器",
  preferences: "桌面设置",
  widgets: "桌面小组件",
};

const ACTION_DISPLAY_NAMES: Readonly<Record<string, string>> = {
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
  set_wallpaper: "切换桌面壁纸",
  set_layout: "调整桌面布局",
  set_widgets: "切换小组件显示",
  read_widgets: "读取小组件内容",
  write_note: "写入桌面便签",
  append_note: "追加桌面便签",
  clear_note: "清空桌面便签",
  focus_timer: "控制专注计时",
  read_document: "读取文档内容",
  write_document: "更新文档内容",
  append_text: "追加文档内容",
  replace_selection: "替换选中内容",
  clear_document: "清空文档",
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

/** 按本地语义决定是否附带桌面上下文，普通聊天零开销。 */
export function routeDesktopContext(
  text: string,
  desktop: ObserverDesktopInspection,
  options: { readonly followup?: boolean } = {},
): boolean {
  if (options.followup) return true;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const directIntent = /桌面|窗口|分屏|并排|层叠|网格布局|壁纸|小组件|月历|日历|专注计时|番茄钟|倒计时|便签|便笺|桌面图标|快捷方式|紧凑\s*dock|隐藏\s*dock|桌面设置|偏好设置|最小化|最大化|还原窗口|关闭窗口|切换窗口|打开设置|编辑器|选区|\b(?:desktop|windows?|wallpaper|widgets?|calendar|focus\s*timer|sticky\s*note|dock|editor)\b/i.test(trimmed);
  if (directIntent) return true;
  const namedApp = desktop.availableApps.some((app) =>
    (app.title.length > 1 && trimmed.includes(app.title))
    || (app.appId.length > 1 && app.appId !== "subject" && trimmed.toLowerCase().includes(app.appId.toLowerCase())),
  );
  if (namedApp && /打开|启动|切到|切换|关闭|最小化|最大化|聚焦|显示|隐藏|查看|新建|\b(?:open|launch|close|switch|focus|show|hide)\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

/** 构造紧凑桌面实时状态与能力声明块，严控 UTF-8 字节预算。 */
export function buildDesktopContextPreamble(
  inspection: ObserverDesktopInspection,
  maxBytes = 2800,
): string {
  const compactCaps: Record<string, string[]> = {};
  for (const [appId, specs] of Object.entries(inspection.capabilities)) {
    compactCaps[appId] = specs.map((spec) => {
      if (CONTENT_REF_ACTIONS.has(`${appId}.${spec.name}`)) {
        return `${spec.name}(content_ref)`;
      }
      const keys = spec.parameters ? Object.keys(spec.parameters) : [];
      return keys.length ? `${spec.name}(${keys.join(",")})` : spec.name;
    });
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
      apps: inspection.availableApps.map((a) => `${a.appId}${a.running ? "*" : ""}`),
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
      fmt: '只调用 desktop_batch：{"summary":"简短中文摘要","steps":[{"target":"preferences","action":"set_wallpaper","args":{"wallpaper":"morning-at-sea"}}],"continue":false}。一次提交所有已确定步骤。写便签/编辑器正文放回复文本，args 仅传 {"content_ref":"reply"}。仅末步读取后还需分析时 continue=true。无此工具时将同格式 JSON 放文末 desktop-actions 围栏。',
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
    const needsContentRef = CONTENT_REF_ACTIONS.has(`${target}.${action}`);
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
    .map((s) => humanizeDesktopStep(s, capabilities).actionLabel)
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
): { readonly appLabel: string; readonly actionLabel: string } {
  const appLabel = APP_DISPLAY_NAMES[step.target] ?? step.target;
  const spec = (capabilities[step.target] ?? []).find((item) => item.name === step.action);
  const actionLabel = spec?.title ?? ACTION_DISPLAY_NAMES[step.action] ?? step.action;
  return { appLabel, actionLabel };
}
