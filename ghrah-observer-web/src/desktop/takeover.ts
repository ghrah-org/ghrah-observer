import { computed, nextTick, ref, shallowReactive, shallowRef, watch, type ComputedRef } from "vue";
import type {
  ObserverDesktopActionResult, ObserverDesktopActionSpec, ObserverDesktopAppControl,
  ObserverDesktopBridge, ObserverDesktopContextItem, ObserverJson,
} from "../host-contract.ts";
import type { Entry } from "./entries.ts";
import type { useLoans } from "./loans.ts";
import { preferences } from "./protocol.ts";
import type { useSession } from "./session.ts";
import type {
  DesktopAvailableApp, DesktopInspection, DesktopWindowOverview, TakeoverPlan, TakeoverStep,
} from "./takeover-protocol.ts";
import { resolveStepRisk, SYSTEM_DESKTOP_ACTIONS } from "./takeover-protocol.ts";
import type { useWindows } from "./windows.ts";

export interface StepExecutionRecord {
  readonly index: number;
  readonly target: string;
  readonly action: string;
  readonly args: Readonly<Record<string, ObserverJson>>;
  readonly reason: string;
  readonly risk: "read" | "write" | "destructive";
  readonly status: "pending" | "running" | "done" | "failed" | "skipped" | "undone";
  readonly summary: string;
  readonly data?: ObserverJson;
  readonly canUndo: boolean;
}

export interface PlanExecutionState {
  readonly planId: string;
  readonly turnId: string;
  readonly status: "pending" | "running" | "executed" | "partial" | "failed" | "rejected" | "undone";
  readonly summary: string;
  readonly steps: readonly StepExecutionRecord[];
}

export interface ContextChip extends ObserverDesktopContextItem {
  readonly id: string;
}

interface RegisteredControl {
  readonly id: string;
  readonly entryKey: string;
  readonly contentId?: string;
  readonly control: ObserverDesktopAppControl;
}

function appIdForEntry(item: Pick<Entry, "key" | "node">): string {
  if (item.node) return item.node.component.toLowerCase();
  if (item.key === preferences) return "preferences";
  return item.key.toLowerCase();
}

function matchesApp(item: Entry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  const aliases = [appIdForEntry(item), item.key.toLowerCase(), item.title.toLowerCase()];
  if (item.key === preferences) aliases.push("桌面设置", "desktop settings", "settings", "preferences");
  if (item.node) {
    const comp = item.node.component.toLowerCase();
    aliases.push(item.node.id.toLowerCase(), comp);
    if (comp.includes("editor")) aliases.push("文本编辑器", "text editor", "editor");
  }
  return aliases.some((candidate) => candidate === needle || candidate.includes(needle));
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

/** 通用桌面接管与跨窗口协作引擎：统一编排桌面协议、窗口布局与所有已注册应用。 */
export function useDesktopTakeover(deps: {
  readonly session: ReturnType<typeof useSession>;
  readonly wm: ReturnType<typeof useWindows>;
  readonly entries: ComputedRef<Entry[]>;
  readonly loans: ReturnType<typeof useLoans>;
  readonly selected: ReadonlyMap<string, string>;
  readonly openAssistant: () => void;
}) {
  const controls = shallowReactive(new Map<string, RegisteredControl>());
  const contextChips = shallowRef<ContextChip[]>([]);
  const activeTargetWindowId = ref<string | null>(null);
  const runningPlanId = ref<string | null>(null);
  const planStates = shallowReactive(new Map<string, PlanExecutionState>());
  const undoHandles = new Map<string, Array<{ index: number; undo: () => Promise<void> | void }>>();
  let abortController: AbortController | null = null;
  let seq = 0;

  function registerControl(entryKey: string, control: ObserverDesktopAppControl, contentId?: string) {
    const id = contentId ? `${control.appId}:${contentId}` : `${control.appId}:${++seq}`;
    controls.set(id, { id, entryKey, contentId, control });
    return () => {
      if (controls.get(id)?.control === control) controls.delete(id);
    };
  }

  function createBridge(entryKey: string, contentId?: string): ObserverDesktopBridge {
    return Object.freeze({
      registerApp(control: ObserverDesktopAppControl) {
        return registerControl(entryKey, control, contentId);
      },
      sendContext(item: ObserverDesktopContextItem) {
        addContextChip(item);
        deps.openAssistant();
      },
      openAssistant() {
        deps.openAssistant();
      },
    });
  }

  function addContextChip(item: ObserverDesktopContextItem) {
    const id = `ctx-${++seq}`;
    const trimmed = item.text.trim();
    if (!trimmed) return;
    contextChips.value = [...contextChips.value.slice(-5), { ...item, text: trimmed, id }];
  }

  function removeContextChip(id: string) {
    contextChips.value = contextChips.value.filter((item) => item.id !== id);
  }

  function clearContextChips() {
    contextChips.value = [];
  }

  function findEntry(query: string): Entry | undefined {
    const list = deps.entries.value;
    const exact = list.find((item) => appIdForEntry(item) === query.trim().toLowerCase() || item.key === query);
    return exact ?? list.find((item) => matchesApp(item, query));
  }

  function findControl(appQuery: string): RegisteredControl | undefined {
    const needle = appQuery.trim().toLowerCase();
    const list = Array.from(controls.values());
    const frontId = deps.wm.front.value;
    const snapshot = deps.session.snapshot.value;
    const frontWin = snapshot?.windows.find((win) => win.id === frontId);
    const matching = list.filter(item => {
      const id = item.control.appId.toLowerCase();
      return id === needle || item.control.title.toLowerCase() === needle
        || (needle === "editor" && id.includes("editor"));
    });
    const active = matching.find(item => item.contentId && frontWin && deps.selected.get(frontWin.id) === item.contentId);
    if (active) return active;
    const visible = matching.filter(item => !item.contentId ||
      snapshot?.windows.some(win => deps.selected.get(win.id) === item.contentId));
    return visible.length === 1 ? visible[0] : undefined;
  }

  // 只保留本轮的目标引用，不把其他窗口的正文送入对话。
  function editorSelection() {
    return findControl("editor")?.control.getState().selection;
  }

  function captureTargets() {
    const targets = new Map<string, RegisteredControl | undefined>();
    for (const { control } of controls.values()) targets.set(control.appId, findControl(control.appId));
    const front = deps.wm.front.value;
    const editorState = targets.get("editor")?.control.getState();
    const selection = editorState && {
      start: editorState.selection_start, end: editorState.selection_end, version: editorState.version,
    };
    return (step: TakeoverStep) => {
      const { target, action, args } = step;
      const changed = "目标窗口或选区已改变，请重新选择后再试。";
      if (target === "desktop" && !args.app && !args.window_id &&
        ["focus_window", "maximize_window", "minimize_window", "close_window", "new_tab"].includes(action)
        && front !== deps.wm.front.value) throw new Error(changed);
      const names = target !== "desktop" ? [target] : action === "transfer_text" ? [args.from_app, args.to_app] : [];
      for (const name of names) {
        if (typeof name !== "string" || !targets.has(name)) continue;
        const original = targets.get(name);
        if (!original || original !== findControl(name)) throw new Error(changed);
        if (name === "editor" && (action === "replace_selection" || action === "transfer_text")) {
          const now = original.control.getState();
          if (now.selection_start !== selection?.start || now.selection_end !== selection?.end
            || now.version !== selection?.version) throw new Error(changed);
        }
      }
    };
  }

  function windowIdForEntry(entryKey: string): string | null {
    const item = deps.entries.value.find((e) => e.key === entryKey);
    return item?.frame?.id ?? item?.app?.windows[0]?.id ?? null;
  }

  async function waitUntil(check: () => boolean, timeoutMs = 4500, signal?: AbortSignal): Promise<boolean> {
    if (check()) return true;
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      const stopWatch = watch([deps.session.snapshot, deps.entries, () => controls.size], () => {
        if (check()) cleanup(true);
      }, { flush: "post" });
      const timer = window.setInterval(() => {
        if (signal?.aborted) cleanup(false);
        else if (check()) cleanup(true);
        else if (Date.now() >= deadline) cleanup(false);
      }, 60);
      function cleanup(ok: boolean) {
        stopWatch();
        window.clearInterval(timer);
        resolve(ok);
      }
    });
  }

  function inspectDesktop(): DesktopInspection {
    const snapshot = deps.session.snapshot.value;
    const list = deps.entries.value;
    const byKey = new Map(list.map((item) => [item.key, item]));
    const frontId = deps.wm.front.value;
    const availableApps: DesktopAvailableApp[] = list.map((item) => ({
      appId: appIdForEntry(item),
      entry: item.key,
      title: item.title,
      running: Boolean(item.app),
      windowCount: item.app?.windows.length ?? 0,
      native: Boolean(item.app?.native),
    }));
    const windows: DesktopWindowOverview[] = (snapshot?.windows ?? []).map((win) => {
      const item = byKey.get(win.entry);
      const frame = deps.wm.lookup(win.id);
      return {
        windowId: win.id,
        appId: item ? appIdForEntry(item) : win.entry,
        entry: win.entry,
        title: item?.title ?? win.entry,
        minimized: Boolean(frame?.minimized),
        maximized: Boolean(frame?.maximized),
        front: win.id === frontId,
        tabCount: win.tabs.length,
        hasGuestLoan: Boolean(win.guest),
      };
    });
    const frontWin = windows.find((win) => win.front) ?? null;
    const appStates: Record<string, Readonly<Record<string, ObserverJson>>> = {};
    const capabilities: Record<string, readonly ObserverDesktopActionSpec[]> = {
      desktop: SYSTEM_DESKTOP_ACTIONS,
    };
    for (const reg of controls.values()) {
      const id = reg.control.appId.toLowerCase();
      capabilities[id] = reg.control.actions;
    }
    return {
      desktopId: snapshot?.desktop ?? "",
      frontWindow: frontWin ? { windowId: frontWin.windowId, appId: frontWin.appId, title: frontWin.title } : null,
      availableApps,
      windows,
      appStates,
      capabilities,
    };
  }

  async function ensureAppOpen(appQuery: string, signal?: AbortSignal): Promise<{ entry: Entry; windowId: string | null }> {
    signal?.throwIfAborted();
    const entry = findEntry(appQuery);
    if (!entry) throw new Error(`未找到桌面应用「${appQuery}」`);
    if (entry.frame) {
      deps.wm.raise(entry.frame.id);
      deps.wm.focus(entry.frame);
      await nextTick();
      return { entry, windowId: entry.frame.id };
    }
    if (!deps.session.writable.value) throw new Error("桌面通道尚未就绪，暂时无法操作窗口。");
    if (entry.app) {
      deps.session.send({ action: "show", target: entry.app.id });
    } else {
      deps.session.send({ action: "launch", target: entry.key });
    }
    const opened = await waitUntil(() => Boolean(findEntry(entry.key)?.frame), 4500, signal);
    const updated = findEntry(entry.key) ?? entry;
    const winId = updated.frame?.id ?? null;
    if (opened && winId) {
      deps.wm.raise(winId);
      await nextTick();
    }
    return { entry: updated, windowId: winId };
  }

  function resolveWindow(args: Readonly<Record<string, ObserverJson>>): { entry?: Entry; windowId: string } | null {
    const winArg = typeof args.window_id === "string" ? args.window_id.trim() : "";
    if (winArg && !deps.wm.lookup(winArg)) return null;
    if (winArg) {
      const snapWin = deps.session.snapshot.value?.windows.find((w) => w.id === winArg);
      const entry = snapWin ? deps.entries.value.find((e) => e.key === snapWin.entry) : undefined;
      return { entry, windowId: winArg };
    }
    const appArg = typeof args.app === "string" ? args.app.trim() : "";
    if (appArg) {
      const entry = findEntry(appArg);
      const id = entry?.frame?.id ?? entry?.app?.windows[0]?.id;
      return id ? { entry, windowId: id } : null;
    }
    const front = deps.wm.front.value;
    if (front) {
      const snapWin = deps.session.snapshot.value?.windows.find((w) => w.id === front);
      const entry = snapWin ? deps.entries.value.find((e) => e.key === snapWin.entry) : undefined;
      return { entry, windowId: front };
    }
    return null;
  }

  async function executeSystemAction(
    action: string,
    args: Readonly<Record<string, ObserverJson>>,
    signal?: AbortSignal,
  ): Promise<ObserverDesktopActionResult> {
    if (action === "open_app") {
      const appName = typeof args.app === "string" ? args.app : "";
      if (!appName) return { ok: false, summary: "缺少参数 app。" };
      const { entry, windowId } = await ensureAppOpen(appName, signal);
      if (windowId) activeTargetWindowId.value = windowId;
      return {
        ok: Boolean(windowId),
        summary: windowId ? `已打开并聚焦「${entry.title}」` : `未能打开「${entry.title}」`,
        data: { app: appIdForEntry(entry), title: entry.title, window_id: windowId },
      };
    }
    if (action === "focus_window") {
      const resolved = resolveWindow(args);
      if (!resolved) return { ok: false, summary: "未找到可聚焦的目标窗口。" };
      deps.wm.raise(resolved.windowId);
      activeTargetWindowId.value = resolved.windowId;
      return { ok: true, summary: `已聚焦窗口「${resolved.entry?.title ?? resolved.windowId}」` };
    }
    if (action === "minimize_window") {
      const resolved = resolveWindow(args);
      if (!resolved) return { ok: false, summary: "未找到可最小化的目标窗口。" };
      const wasMinimized = Boolean(deps.wm.lookup(resolved.windowId)?.minimized);
      deps.wm.minimize(resolved.windowId);
      return {
        ok: true,
        summary: `已最小化「${resolved.entry?.title ?? resolved.windowId}」`,
        undo: () => { if (!wasMinimized) deps.wm.raise(resolved.windowId); },
      };
    }
    if (action === "maximize_window") {
      const resolved = resolveWindow(args);
      if (!resolved) return { ok: false, summary: "未找到目标窗口。" };
      const desired = typeof args.maximized === "boolean" ? args.maximized : true;
      const prev = Boolean(deps.wm.lookup(resolved.windowId)?.maximized);
      deps.wm.setMaximized(resolved.windowId, desired);
      activeTargetWindowId.value = resolved.windowId;
      return {
        ok: true,
        summary: desired ? `已最大化「${resolved.entry?.title ?? resolved.windowId}」` : `已还原「${resolved.entry?.title ?? resolved.windowId}」`,
        undo: () => deps.wm.setMaximized(resolved.windowId, prev),
      };
    }
    if (action === "close_window") {
      const resolved = resolveWindow(args);
      if (!resolved) return { ok: false, summary: "未找到可关闭的目标窗口。" };
      if (!deps.session.writable.value) return { ok: false, summary: "桌面连接不可写。" };
      const appInstanceId = resolved.entry?.app?.id;
      deps.session.send({ action: "close", target: resolved.windowId });
      await waitUntil(() => !deps.wm.lookup(resolved.windowId), 3000, signal);
      return {
        ok: true,
        summary: `已关闭「${resolved.entry?.title ?? resolved.windowId}」窗口（后台保留应用状态）`,
        undo: appInstanceId ? () => {
          if (deps.session.writable.value) deps.session.send({ action: "show", target: appInstanceId });
        } : undefined,
      };
    }
    if (action === "new_window" || action === "new_tab") {
      const appName = typeof args.app === "string" ? args.app : "";
      const { entry, windowId } = appName ? await ensureAppOpen(appName, signal) : (() => {
        const res = resolveWindow(args);
        if (!res?.entry) throw new Error("未找到目标应用。");
        return { entry: res.entry, windowId: res.windowId };
      })();
      if (!entry.app || !deps.session.writable.value) return { ok: false, summary: "目标应用尚未运行。" };
      const beforeCount = action === "new_window" ? entry.app.windows.length : entry.app.contents.length;
      if (action === "new_window") {
        deps.session.send({ action: "newWindow", target: entry.app.id });
      } else {
        if (!windowId) return { ok: false, summary: "缺少目标窗口以新建标签。" };
        deps.session.send({ action: "newTab", target: windowId });
      }
      await waitUntil(() => {
        const cur = findEntry(entry.key)?.app;
        return cur ? (action === "new_window" ? cur.windows.length : cur.contents.length) > beforeCount : false;
      }, 3000, signal);
      return {
        ok: true,
        summary: action === "new_window" ? `已为「${entry.title}」新建窗口` : `已在「${entry.title}」中新建标签`,
      };
    }
    if (action === "arrange_windows") {
      const rawLayout = typeof args.layout === "string" ? args.layout : "side-by-side";
      const layout = (["side-by-side", "focus-split", "grid", "cascade"] as const).includes(
        rawLayout as "side-by-side" | "focus-split" | "grid" | "cascade",
      ) ? rawLayout as "side-by-side" | "focus-split" | "grid" | "cascade" : "side-by-side";
      const targetIds: string[] = [];
      if (Array.isArray(args.apps) && args.apps.length) {
        for (const item of args.apps) {
          if (typeof item !== "string") continue;
          const opened = await ensureAppOpen(item, signal);
          if (opened.windowId && !targetIds.includes(opened.windowId)) targetIds.push(opened.windowId);
        }
      } else {
        for (const win of deps.session.snapshot.value?.windows ?? []) {
          const frame = deps.wm.lookup(win.id);
          if (frame && !frame.minimized) targetIds.push(win.id);
        }
      }
      if (!targetIds.length) return { ok: false, summary: "当前没有可排布的窗口。" };
      signal?.throwIfAborted();
      const previous = deps.wm.arrange(targetIds, layout);
      return {
        ok: true,
        summary: `已按 ${layout} 排布 ${targetIds.length} 个窗口`,
        data: { layout, window_ids: targetIds },
        undo: () => deps.wm.restoreFrames(previous),
      };
    }
    if (action === "lend_tab") {
      const toApp = typeof args.to_app === "string" ? args.to_app : "editor";
      const fromApp = typeof args.from_app === "string" ? args.from_app : "subject";
      const target = await ensureAppOpen(toApp, signal);
      await ensureAppOpen(fromApp, signal);
      await nextTick();
      const snapshot = deps.session.snapshot.value;
      const destWin = snapshot?.windows.find((w) => w.id === target.windowId);
      if (!destWin || !snapshot?.hosts.includes(destWin.entry)) {
        return { ok: false, summary: "目标窗口不支持借入 Room 标签。" };
      }
      if (destWin.guest) {
        activeTargetWindowId.value = destWin.id;
        return { ok: true, summary: `「${target.entry.title}」已存在借入标签，无需重复借入。` };
      }
      const offer = deps.loans.firstOffer(fromApp);
      if (!offer) {
        return { ok: false, summary: "来源应用当前没有可借出的 Room 标签，请先在 Subject 中打开一个 Room。" };
      }
      signal?.throwIfAborted();
      deps.loans.lend(offer.tab, destWin, offer.value);
      const ok = await waitUntil(
        () => Boolean(deps.session.snapshot.value?.windows.find((w) => w.id === destWin.id)?.guest),
        3500,
        signal,
      );
      activeTargetWindowId.value = destWin.id;
      return {
        ok,
        summary: ok ? `已将「${offer.value.title}」跨窗借入到「${target.entry.title}」` : "借入标签请求未确认。",
      };
    }
    if (action === "return_tab") {
      const snapshot = deps.session.snapshot.value;
      const hostWin = snapshot?.windows.find((w) => Boolean(w.guest));
      if (!hostWin?.guest) return { ok: false, summary: "当前没有已借入的标签。" };
      const loan = hostWin.guest;
      deps.session.send({ action: "return", target: loan.surface, binding: loan.binding });
      await waitUntil(
        () => !deps.session.snapshot.value?.windows.find((w) => w.id === hostWin.id)?.guest,
        3000,
        signal,
      );
      return { ok: true, summary: "已将借入标签归还来源窗口。" };
    }
    if (action === "transfer_text") {
      const fromApp = typeof args.from_app === "string" ? args.from_app : "";
      const toApp = typeof args.to_app === "string" ? args.to_app : "";
      const mode = typeof args.mode === "string" ? args.mode : "append";
      if (!fromApp || !toApp) return { ok: false, summary: "transfer_text 需要同时指定 from_app 和 to_app。" };
      const fromCtrl = findControl(fromApp);
      if (!fromCtrl) return { ok: false, summary: `来源窗口「${fromApp}」未打开或未接入控制桥接。` };
      const state = fromCtrl.control.getState();
      const rawText = (typeof state.selection === "string" && state.selection.trim())
        ? state.selection
        : (typeof state.text === "string" && state.text.trim())
          ? state.text
          : JSON.stringify(state, null, 2);
      if (!rawText.trim()) return { ok: false, summary: `来源窗口「${fromCtrl.control.title}」当前没有可传递的文本。` };
      await ensureAppOpen(toApp, signal);
      await waitUntil(() => Boolean(findControl(toApp)), 3500, signal);
      signal?.throwIfAborted();
      const toCtrl = findControl(toApp);
      if (!toCtrl) return { ok: false, summary: `目标窗口「${toApp}」未接入文本写入能力。` };
      const allowed = mode === "replace" ? ["write_document"] : mode === "quote" ? ["insert_draft"] : ["append_text", "insert_draft"];
      const targetAction = toCtrl.control.actions.find(a => allowed.includes(a.name));
      if (!targetAction) return { ok: false, summary: `目标窗口「${toCtrl.control.title}」不支持文本写入。` };
      return toCtrl.control.invoke(targetAction.name, { text: rawText });
    }
    return { ok: false, summary: `不支持的桌面系统动作：${action}` };
  }

  async function executeSingleStep(
    step: TakeoverStep,
    signal?: AbortSignal,
  ): Promise<ObserverDesktopActionResult> {
    if (step.target === "desktop") {
      return executeSystemAction(step.action, step.args, signal);
    }
    let reg = findControl(step.target);
    if (!reg) {
      await ensureAppOpen(step.target, signal);
      await waitUntil(() => Boolean(findControl(step.target)), 4000, signal);
      reg = findControl(step.target);
    }
    if (!reg) {
      return { ok: false, summary: `未找到可控制的应用「${step.target}」，请确认该窗口已打开并支持桌面接管。` };
    }
    signal?.throwIfAborted();
    const winId = deps.session.snapshot.value?.windows.find(win => reg.contentId &&
      deps.selected.get(win.id) === reg.contentId)?.id ?? windowIdForEntry(reg.entryKey);
    if (winId) {
      deps.wm.raise(winId);
      activeTargetWindowId.value = winId;
    }
    await nextTick();
    signal?.throwIfAborted();
    if (findControl(step.target) !== reg || !reg.control.actions.some(a => a.name === step.action)) {
      throw new Error("目标应用已变化或不再支持此操作。");
    }
    return reg.control.invoke(step.action, step.args);
  }

  async function persistAudit(state: PlanExecutionState) {
    try {
      await fetch("/observer/desktop/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan_id: state.planId,
          turn_id: state.turnId,
          status: state.status === "pending" || state.status === "running" ? "partial" : state.status,
          summary: state.summary,
          steps: state.steps.map((s) => ({
            target: s.target, action: s.action, risk: s.risk, status: s.status, summary: s.summary,
          })),
        }),
      });
    } catch { /* 审计写入失败不阻断本地展示。 */ }
  }

  async function loadAudit() {
    try {
      const res = await fetch("/observer/desktop/audit?limit=80", { cache: "no-store" });
      if (!res.ok) return;
      const body = await res.json();
      if (!Array.isArray(body?.items)) return;
      for (const item of body.items) {
        if (typeof item?.plan_id !== "string" || planStates.has(item.plan_id)) continue;
        const steps: StepExecutionRecord[] = Array.isArray(item.steps)
          ? item.steps.map((s: Record<string, unknown>, idx: number) => ({
            index: idx,
            target: String(s.target ?? ""),
            action: String(s.action ?? ""),
            args: {},
            reason: "",
            risk: s.risk === "read" || s.risk === "destructive" ? s.risk : "write",
            status: (s.status as StepExecutionRecord["status"]) ?? "done",
            summary: String(s.summary ?? ""),
            canUndo: false,
          }))
          : [];
        planStates.set(item.plan_id, {
          planId: item.plan_id,
          turnId: String(item.turn_id ?? ""),
          status: item.status as PlanExecutionState["status"],
          summary: String(item.summary ?? ""),
          steps,
        });
      }
    } catch { /* 忽略网络异常。 */ }
  }

  function ensurePlanState(plan: TakeoverPlan, turnId: string): PlanExecutionState {
    const existing = planStates.get(plan.id);
    if (existing) return existing;
    const caps = inspectDesktop().capabilities;
    const initial: PlanExecutionState = {
      planId: plan.id,
      turnId,
      status: "pending",
      summary: plan.summary,
      steps: plan.steps.map((step, index) => ({
        index,
        target: step.target,
        action: step.action,
        args: step.args,
        reason: step.reason,
        risk: resolveStepRisk(step, caps),
        status: "pending",
        summary: "",
        canUndo: false,
      })),
    };
    planStates.set(plan.id, initial);
    return initial;
  }

  async function rejectPlan(plan: TakeoverPlan, turnId: string) {
    const base = ensurePlanState(plan, turnId);
    const rejected: PlanExecutionState = {
      ...base,
      status: "rejected",
      steps: base.steps.map((step) => ({
        ...step,
        status: step.status === "pending" ? "skipped" : step.status,
        summary: step.summary || "用户已拒绝执行",
      })),
    };
    planStates.set(plan.id, rejected);
    await persistAudit(rejected);
  }

  async function runPlan(plan: TakeoverPlan, turnId: string, onlyIndex?: number, validate?: (step: TakeoverStep) => void): Promise<PlanExecutionState> {
    const current = ensurePlanState(plan, turnId);
    if (runningPlanId.value) return current;
    const controller = new AbortController();
    abortController = controller;
    runningPlanId.value = plan.id;
    const records = current.steps.map((s) => ({ ...s }));
    const undos = undoHandles.get(plan.id) ?? [];
    undoHandles.set(plan.id, undos);

    const indices = onlyIndex !== undefined
      ? [onlyIndex]
      : records.map((_, idx) => idx).filter((idx) => records[idx]!.status === "pending" || records[idx]!.status === "failed");

    planStates.set(plan.id, { ...current, status: "running", steps: [...records] });
    try {
      for (const idx of indices) {
        if (controller.signal.aborted) {
          records[idx] = { ...records[idx]!, status: "skipped", summary: "已停止接管" };
          continue;
        }
        const step = plan.steps[idx]!;
        records[idx] = { ...records[idx]!, status: "running", summary: "正在执行…" };
        planStates.set(plan.id, { ...current, status: "running", steps: [...records] });
        try {
          validate?.(step);
          const outcome = await executeSingleStep(step, controller.signal);
          if (outcome.undo) undos.push({ index: idx, undo: outcome.undo });
          records[idx] = {
            ...records[idx]!,
            status: outcome.ok ? "done" : "failed",
            summary: outcome.summary,
            data: outcome.data,
            canUndo: Boolean(outcome.undo),
          };
        } catch (err) {
          records[idx] = {
            ...records[idx]!,
            status: "failed",
            summary: err instanceof Error ? err.message : "步骤执行失败",
            canUndo: false,
          };
        }
        planStates.set(plan.id, { ...current, status: "running", steps: [...records] });
        if (records[idx]?.status === "failed") break;
        if (indices.length > 1) await sleep(120);
      }
    } finally {
      abortController = null;
      runningPlanId.value = null;
      window.setTimeout(() => {
        if (!runningPlanId.value) activeTargetWindowId.value = null;
      }, 900);
    }

    const doneCount = records.filter((r) => r.status === "done").length;
    const failedCount = records.filter((r) => r.status === "failed").length;
    const pendingCount = records.filter((r) => r.status === "pending").length;
    const finalStatus: PlanExecutionState["status"] = doneCount === records.length
      ? "executed"
      : failedCount === records.length
        ? "failed"
        : doneCount > 0 || pendingCount > 0
          ? "partial"
          : "failed";
    const finalState: PlanExecutionState = { ...current, status: finalStatus, steps: records };
    planStates.set(plan.id, finalState);
    await persistAudit(finalState);
    return finalState;
  }

  async function undoPlan(planId: string) {
    const state = planStates.get(planId);
    const handles = undoHandles.get(planId);
    if (!state || !handles?.length) return;
    undoHandles.delete(planId);
    const steps = [...state.steps];
    for (const { index, undo } of [...handles].reverse()) {
      const step = steps[index]!;
      try {
        await undo();
        steps[index] = { ...step, status: "undone", summary: "已撤销", canUndo: false };
      } catch {
        steps[index] = { ...step, summary: "撤销失败，请检查原窗口", canUndo: false };
      }
    }
    const undone: PlanExecutionState = { ...state, status: "undone", steps };
    planStates.set(planId, undone);
    await persistAudit(undone);
  }

  function stopTakeover() {
    abortController?.abort();
    activeTargetWindowId.value = null;
  }

  async function openEditorWithText(content: string, fileName?: string): Promise<boolean> {
    await ensureAppOpen("editor");
    const ready = await waitUntil(() => Boolean(findControl("editor")), 3000);
    if (!ready) return false;
    let control = findControl("editor");
    if (!control) return false;
    const state = control.control.getState();
    const shouldNewTab = Boolean(state.dirty === true || state.has_file === true);
    if (shouldNewTab && deps.session.writable.value) {
      const editorEntry = findEntry("editor");
      const winId = editorEntry?.frame?.id ?? editorEntry?.app?.windows[0]?.id;
      if (winId) {
        const previous = control;
        deps.session.send({ action: "newTab", target: winId });
        const switched = await waitUntil(() => {
          const next = findControl("editor");
          return Boolean(next && next !== previous);
        }, 2500);
        if (switched) {
          control = findControl("editor") ?? control;
        }
      }
    }
    const result = await control.control.invoke("write_document", {
      text: content,
      ...(fileName ? { file_name: fileName } : {}),
    });
    return result.ok;
  }

  return {
    controls,
    contextChips,
    activeTargetWindowId,
    runningPlanId,
    isRunning: computed(() => runningPlanId.value !== null),
    planStates,
    registerControl,
    createBridge,
    addContextChip,
    removeContextChip,
    clearContextChips,
    inspectDesktop,
    captureTargets,
    editorSelection,
    openSubject: () => ensureAppOpen("subject"),
    openEditorWithText,
    ensurePlanState,
    runPlan,
    rejectPlan,
    undoPlan,
    stopTakeover,
    loadAudit,
    canUndo: (planId: string) => (undoHandles.get(planId)?.length ?? 0) > 0,
  };
}

export type DesktopTakeover = ReturnType<typeof useDesktopTakeover>;
