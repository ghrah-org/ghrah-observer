// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

import { computed, nextTick, ref, shallowReactive, watch, type ComputedRef } from "vue";
import type {
  ObserverDesktopActionResult,
  ObserverDesktopActionSpec,
  ObserverDesktopAppControl,
  ObserverDesktopAvailableApp,
  ObserverDesktopBridge,
  ObserverDesktopContextItem,
  ObserverDesktopInspection,
  ObserverDesktopTakeover,
  ObserverDesktopWindowOverview,
  ObserverJson,
  ObserverPlanState,
  ObserverStepExecution,
  ObserverTakeoverPlan,
  ObserverTakeoverStep,
} from "../host-contract.ts";
import type { Entry } from "./entries.ts";
import type { useLoans } from "./loans.ts";
import { preferences } from "./protocol.ts";
import type { useSession } from "./session.ts";
import {
  buildDesktopContextPreamble,
  humanizeDesktopStep,
  parseTakeoverPlan,
  resolveStepRisk,
  routeDesktopContext,
  SYSTEM_DESKTOP_ACTIONS,
} from "./takeover-protocol.ts";
import type { ArrangeLayout, useWindows } from "./windows.ts";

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
  if (item.key === preferences) aliases.push("桌面设置", "偏好设置", "desktop settings", "settings", "preferences");
  if (item.node) aliases.push(item.node.id.toLowerCase(), item.node.component.toLowerCase());
  return aliases.some((candidate) => candidate === needle || candidate.includes(needle));
}

/** Observer 桌面操作与审计执行引擎：统一编排窗口协议、内置小组件/设置与所有已注册应用。 */
export function useDesktopTakeover(deps: {
  readonly session: ReturnType<typeof useSession>;
  readonly wm: ReturnType<typeof useWindows>;
  readonly entries: ComputedRef<Entry[]>;
  readonly loans: ReturnType<typeof useLoans>;
  readonly selected: ReadonlyMap<string, string>;
  readonly openAssistant: () => void;
}) {
  const controls = shallowReactive(new Map<string, RegisteredControl>());
  const activeTargetWindowId = ref<string | null>(null);
  const runningPlanId = ref<string | null>(null);
  const planStates = shallowReactive(new Map<string, ObserverPlanState>());
  const undoHandles = new Map<string, Array<{ index: number; undo: () => Promise<void> | void }>>();
  const listeners = new Set<() => void>();
  let abortController: AbortController | null = null;
  let seq = 0;

  function notify() {
    for (const fn of [...listeners]) {
      try { fn(); } catch { /* 单个监听异常不阻断通知。 */ }
    }
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function registerControl(entryKey: string, control: ObserverDesktopAppControl, contentId?: string) {
    const id = contentId ? `${control.appId}:${contentId}` : `${control.appId}:${++seq}`;
    controls.set(id, { id, entryKey, contentId, control });
    notify();
    return () => {
      if (controls.get(id)?.control === control) {
        controls.delete(id);
        notify();
      }
    };
  }

  function findEntry(query: string): Entry | undefined {
    const list = deps.entries.value;
    const needle = query.trim().toLowerCase();
    const exact = list.find((item) => appIdForEntry(item) === needle || item.key === query);
    return exact ?? list.find((item) => matchesApp(item, query));
  }

  function findControl(appQuery: string): RegisteredControl | undefined {
    const needle = appQuery.trim().toLowerCase();
    const list = Array.from(controls.values());
    const frontId = deps.wm.front.value;
    const snapshot = deps.session.snapshot.value;
    const frontWin = snapshot?.windows.find((win) => win.id === frontId);
    const matching = list.filter((item) => item.control.appId.toLowerCase() === needle
      || item.control.title.toLowerCase() === needle);
    const active = matching.find((item) => item.contentId && frontWin && deps.selected.get(frontWin.id) === item.contentId);
    if (active) return active;
    const visible = matching.filter((item) => !item.contentId ||
      snapshot?.windows.some((win) => deps.selected.get(win.id) === item.contentId));
    return visible.length === 1 ? visible[0] : matching[0];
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

  function inspectDesktop(): ObserverDesktopInspection {
    const snapshot = deps.session.snapshot.value;
    const list = deps.entries.value;
    const byKey = new Map(list.map((item) => [item.key, item]));
    const frontId = deps.wm.front.value;
    const availableApps: ObserverDesktopAvailableApp[] = list.map((item) => ({
      appId: appIdForEntry(item),
      entry: item.key,
      title: item.title,
      running: Boolean(item.app),
      windowCount: item.app?.windows.length ?? 0,
      native: Boolean(item.app?.native),
    }));
    const windows: ObserverDesktopWindowOverview[] = (snapshot?.windows ?? []).map((win) => {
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
    const appTitles: Record<string, string> = { desktop: "桌面" };
    const keywordSet = new Set<string>();
    for (const app of availableApps) {
      appTitles[app.appId] = app.title;
    }
    for (const reg of controls.values()) {
      const id = reg.control.appId.toLowerCase();
      capabilities[id] = reg.control.actions;
      appTitles[id] = reg.control.title;
      for (const kw of reg.control.keywords ?? []) {
        if (kw.trim()) keywordSet.add(kw.trim());
      }
      try {
        appStates[id] = reg.control.getState();
      } catch { /* 读取单个应用状态失败不阻断整体巡检。 */ }
    }
    return {
      desktopId: snapshot?.desktop ?? "",
      frontWindow: frontWin ? { windowId: frontWin.windowId, appId: frontWin.appId, title: frontWin.title } : null,
      availableApps,
      windows,
      appStates,
      capabilities,
      appTitles,
      appKeywords: Array.from(keywordSet),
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
      const existing = findEntry(appName);
      const wasOpen = Boolean(existing?.frame);
      const { entry, windowId } = await ensureAppOpen(appName, signal);
      if (windowId) activeTargetWindowId.value = windowId;
      return {
        ok: Boolean(windowId),
        summary: windowId ? `已打开并聚焦「${entry.title}」` : `未能打开「${entry.title}」`,
        data: { app: appIdForEntry(entry), title: entry.title, window_id: windowId },
        undo: !wasOpen && windowId ? () => {
          if (deps.session.writable.value) deps.session.send({ action: "close", target: windowId });
        } : undefined,
      };
    }
    if (action === "focus_window") {
      const resolved = resolveWindow(args);
      if (!resolved) return { ok: false, summary: "未找到可聚焦的目标窗口。" };
      const prevFront = deps.wm.front.value;
      deps.wm.raise(resolved.windowId);
      activeTargetWindowId.value = resolved.windowId;
      return {
        ok: true,
        summary: `已聚焦窗口「${resolved.entry?.title ?? resolved.windowId}」`,
        undo: prevFront && prevFront !== resolved.windowId ? () => deps.wm.raise(prevFront) : undefined,
      };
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
      const validLayouts: readonly ArrangeLayout[] = ["side-by-side", "focus-split", "grid", "cascade"];
      const layout: ArrangeLayout = validLayouts.includes(rawLayout as ArrangeLayout)
        ? rawLayout as ArrangeLayout : "side-by-side";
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
      const toApp = typeof args.to_app === "string" ? args.to_app : "";
      const fromApp = typeof args.from_app === "string" ? args.from_app : "subject";
      const snapshot = deps.session.snapshot.value;
      const hostEntry = toApp ? findEntry(toApp)?.key : snapshot?.hosts[0];
      if (!hostEntry) return { ok: false, summary: "当前桌面没有支持借入标签的目标应用。" };
      const target = await ensureAppOpen(hostEntry, signal);
      await ensureAppOpen(fromApp, signal);
      await nextTick();
      const destWin = deps.session.snapshot.value?.windows.find((w) => w.id === target.windowId);
      if (!destWin || !deps.session.snapshot.value?.hosts.includes(destWin.entry)) {
        return { ok: false, summary: "目标窗口不支持跨窗借入标签。" };
      }
      if (destWin.guest) {
        activeTargetWindowId.value = destWin.id;
        return { ok: true, summary: "目标窗口已存在借入标签，无需重复借入。" };
      }
      const offer = deps.loans.firstOffer(fromApp);
      if (!offer) {
        return { ok: false, summary: "来源应用当前没有可借出的标签。" };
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
      if (!fromCtrl) return { ok: false, summary: `来源应用「${fromApp}」未接入控制桥接。` };
      const state = fromCtrl.control.getState();
      const rawText = (typeof state.selection === "string" && state.selection.trim())
        ? state.selection
        : (typeof state.text === "string" && state.text.trim())
          ? state.text
          : (typeof state.note_preview === "string" && state.note_preview.trim())
            ? state.note_preview
            : JSON.stringify(state, null, 2);
      if (!rawText.trim()) return { ok: false, summary: `来源应用「${fromCtrl.control.title}」当前没有可传递的文本。` };
      let toCtrl = findControl(toApp);
      if (!toCtrl) {
        await ensureAppOpen(toApp, signal);
        await waitUntil(() => Boolean(findControl(toApp)), 3500, signal);
        toCtrl = findControl(toApp);
      }
      if (!toCtrl) return { ok: false, summary: `目标应用「${toApp}」未接入文本写入能力。` };
      const allowed = mode === "replace"
        ? ["write_document", "write_note"]
        : ["append_text", "append_note", "insert_draft"];
      const targetAction = toCtrl.control.actions.find((a) => allowed.includes(a.name));
      if (!targetAction) return { ok: false, summary: `目标应用「${toCtrl.control.title}」不支持文本写入。` };
      return toCtrl.control.invoke(targetAction.name, { text: rawText });
    }
    return { ok: false, summary: `不支持的桌面系统动作：${action}` };
  }

  async function executeSingleStep(
    step: ObserverTakeoverStep,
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
      return { ok: false, summary: `未找到可控制的应用「${step.target}」，请确认该应用已支持桌面操作。` };
    }
    signal?.throwIfAborted();
    if (reg.contentId) {
      const winId = deps.session.snapshot.value?.windows.find((win) =>
        deps.selected.get(win.id) === reg!.contentId)?.id ?? windowIdForEntry(reg.entryKey);
      if (winId) {
        deps.wm.raise(winId);
        activeTargetWindowId.value = winId;
      }
    }
    await nextTick();
    signal?.throwIfAborted();
    if (!reg.control.actions.some((a) => a.name === step.action)) {
      throw new Error(`应用「${reg.control.title}」不支持操作 ${step.action}。`);
    }
    return reg.control.invoke(step.action, step.args);
  }

  async function persistAudit(state: ObserverPlanState) {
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
      let changed = false;
      for (const item of body.items) {
        if (typeof item?.plan_id !== "string" || planStates.has(item.plan_id)) continue;
        const steps: ObserverStepExecution[] = Array.isArray(item.steps)
          ? item.steps.map((s: Record<string, unknown>, idx: number) => ({
            index: idx,
            target: String(s.target ?? ""),
            action: String(s.action ?? ""),
            args: {},
            reason: "",
            risk: s.risk === "read" || s.risk === "destructive" ? s.risk : "write",
            status: (s.status as ObserverStepExecution["status"]) ?? "done",
            summary: String(s.summary ?? ""),
            canUndo: false,
          }))
          : [];
        planStates.set(item.plan_id, {
          planId: item.plan_id,
          turnId: String(item.turn_id ?? ""),
          status: item.status as ObserverPlanState["status"],
          summary: String(item.summary ?? ""),
          steps,
        });
        changed = true;
      }
      if (changed) notify();
    } catch { /* 忽略网络异常。 */ }
  }

  function ensurePlanState(plan: ObserverTakeoverPlan, turnId: string): ObserverPlanState {
    const existing = planStates.get(plan.id);
    if (existing) return existing;
    const caps = inspectDesktop().capabilities;
    const initial: ObserverPlanState = {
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

  async function rejectPlan(plan: ObserverTakeoverPlan, turnId: string) {
    const base = ensurePlanState(plan, turnId);
    if (["executed", "rejected", "undone"].includes(base.status)) return;
    const rejected: ObserverPlanState = {
      ...base,
      status: "rejected",
      steps: base.steps.map((step) => ({
        ...step,
        status: step.status === "pending" ? "skipped" : step.status,
        summary: step.summary || "用户已拒绝执行",
      })),
    };
    planStates.set(plan.id, rejected);
    notify();
    await persistAudit(rejected);
  }

  async function runPlan(plan: ObserverTakeoverPlan, turnId: string, onlyIndex?: number): Promise<ObserverPlanState> {
    const current = ensurePlanState(plan, turnId);
    if (runningPlanId.value || !["pending", "partial", "failed"].includes(current.status)) return current;
    if (onlyIndex !== undefined && current.steps[onlyIndex]?.status !== "pending") return current;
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
    notify();
    try {
      for (const idx of indices) {
        if (controller.signal.aborted) {
          records[idx] = { ...records[idx]!, status: "skipped", summary: "已停止执行" };
          continue;
        }
        const step = plan.steps[idx]!;
        records[idx] = { ...records[idx]!, status: "running", summary: "正在执行…" };
        planStates.set(plan.id, { ...current, status: "running", steps: [...records] });
        notify();
        try {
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
        notify();
        if (records[idx]?.status === "failed") break;
        if (idx !== indices.at(-1)) await nextTick();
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
    const finalStatus: ObserverPlanState["status"] = doneCount === records.length
      ? "executed"
      : failedCount === records.length
        ? "failed"
        : doneCount > 0 || pendingCount > 0
          ? "partial"
          : "failed";
    const finalState: ObserverPlanState = { ...current, status: finalStatus, steps: records };
    planStates.set(plan.id, finalState);
    notify();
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
    const undone: ObserverPlanState = { ...state, status: "undone", steps };
    planStates.set(planId, undone);
    notify();
    await persistAudit(undone);
  }

  function stopTakeover() {
    abortController?.abort();
    activeTargetWindowId.value = null;
    notify();
  }

  const hostTakeover: ObserverDesktopTakeover = Object.freeze({
    get isRunning() { return runningPlanId.value !== null; },
    get runningPlanId() { return runningPlanId.value; },
    inspect: inspectDesktop,
    shouldAttachContext(text: string, options?: { readonly followup?: boolean }) {
      return routeDesktopContext(text, inspectDesktop(), options);
    },
    buildContextPreamble() {
      return buildDesktopContextPreamble(inspectDesktop());
    },
    parseReply(replyText: string, planKeyPrefix: string) {
      const inspection = inspectDesktop();
      return parseTakeoverPlan(replyText, planKeyPrefix, inspection.capabilities, inspection.appTitles);
    },
    humanizeStep(step: Pick<ObserverTakeoverStep, "target" | "action" | "reason">) {
      const inspection = inspectDesktop();
      return humanizeDesktopStep(step, inspection.capabilities, inspection.appTitles);
    },
    ensurePlanState,
    runPlan,
    rejectPlan,
    undoPlan,
    canUndo: (planId: string) => (undoHandles.get(planId)?.length ?? 0) > 0,
    stop: stopTakeover,
    loadAudit,
    subscribe,
  });

  function createBridge(entryKey: string, contentId?: string, allowTakeover = false): ObserverDesktopBridge {
    return Object.freeze({
      registerApp(control: ObserverDesktopAppControl) {
        return registerControl(entryKey, control, contentId);
      },
      sendContext(_item: ObserverDesktopContextItem) {
        deps.openAssistant();
      },
      openAssistant() {
        deps.openAssistant();
      },
      ...(allowTakeover ? { takeover: hostTakeover } : {}),
    });
  }

  return {
    activeTargetWindowId,
    runningPlanId,
    isRunning: computed(() => runningPlanId.value !== null),
    registerControl,
    createBridge,
    inspectDesktop,
    loadAudit,
    stopTakeover,
    hostTakeover,
  };
}
