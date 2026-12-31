// SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import test from "node:test";
import type { ObserverDesktopInspection, ObserverDesktopTakeover } from "../src/host-contract.ts";
import { createHost } from "../src/host.ts";
import { viewHost } from "../src/view-host.ts";
import {
  buildDesktopContextPreamble,
  DESKTOP_CONTEXT_BEGIN,
  DESKTOP_CONTEXT_END,
  humanizeDesktopStep,
  parseTakeoverPlan,
  routeDesktopContext,
  SYSTEM_DESKTOP_ACTIONS,
} from "../src/desktop/takeover-protocol.ts";

const sampleInspection: ObserverDesktopInspection = {
  desktopId: "d-1",
  frontWindow: { windowId: "w-1", appId: "subject", title: "Agent" },
  availableApps: [
    { appId: "subject", entry: "pub-subject", title: "Agent", running: true, windowCount: 1, native: false },
    { appId: "preferences", entry: "@preferences", title: "桌面设置", running: false, windowCount: 0, native: false },
  ],
  windows: [
    { windowId: "w-1", appId: "subject", entry: "pub-subject", title: "Agent", minimized: false, maximized: false, front: true, tabCount: 1, hasGuestLoan: false },
  ],
  appStates: {
    preferences: { wallpaper: "blue-mystic", auto_hide: false },
    widgets: { note_visible: false, focus_visible: false, note_length: 0 },
  },
  capabilities: {
    desktop: SYSTEM_DESKTOP_ACTIONS,
    preferences: [
      {
        name: "set_wallpaper", title: "切换桌面壁纸", description: "切换壁纸", risk: "write",
        parameters: { wallpaper: "ID", fit: "mode" },
        paramSpecs: { wallpaper: { type: "string", required: true }, fit: { enum: ["cover", "contain"] } },
      },
      {
        name: "set_widgets", title: "切换桌面小组件显示", description: "切换小组件", risk: "write",
        parameters: { calendar: "bool", focus: "bool", note: "bool" },
        paramSpecs: { calendar: { type: "boolean" }, focus: { type: "boolean" }, note: { type: "boolean" } },
      },
    ],
    widgets: [
      { name: "read_widgets", title: "读取小组件内容", description: "读取", risk: "read" },
      { name: "write_note", title: "写入桌面便签", description: "写入", risk: "write", parameters: { text: "正文" }, contentRef: true },
      {
        name: "focus_timer", title: "控制专注计时", description: "计时", risk: "write",
        parameters: { action: "start" },
        paramSpecs: { action: { enum: ["start", "pause", "reset", "toggle"], required: true } },
      },
    ],
    music: [
      {
        name: "play_track", title: "播放曲目", description: "播放", risk: "write",
        paramSpecs: { title: { type: "string", required: true }, volume: { type: "number" } },
      },
    ],
  },
  appTitles: { desktop: "桌面", subject: "Agent", preferences: "桌面设置", widgets: "桌面小组件", music: "音乐播放器" },
  appKeywords: ["壁纸", "便签", "专注计时", "播放音乐"],
};

test("普通闲聊不附带桌面上下文，桌面/小组件/壁纸/已注册应用关键词触发上下文注入", () => {
  assert.equal(routeDesktopContext("帮我解释一下 Raft 共识算法", sampleInspection), false);
  assert.equal(routeDesktopContext("写一首关于春天的短诗", sampleInspection), false);
  assert.equal(routeDesktopContext("把壁纸换成海上清晨", sampleInspection), true);
  assert.equal(routeDesktopContext("在便签里记下明天十点开会", sampleInspection), true);
  assert.equal(routeDesktopContext("打开专注计时并开始", sampleInspection), true);
  assert.equal(routeDesktopContext("把桌面设置和 Agent 窗口左右并排", sampleInspection), true);
  assert.equal(routeDesktopContext("帮我播放音乐", sampleInspection), true);
  assert.equal(routeDesktopContext("普通文本", sampleInspection, { followup: true }), true);
});

test("上下文构造块使用自描述带类型 caps，新应用自动生效无需硬编码", () => {
  const preamble = buildDesktopContextPreamble(sampleInspection);
  assert.ok(preamble.startsWith(DESKTOP_CONTEXT_BEGIN));
  assert.ok(preamble.endsWith(DESKTOP_CONTEXT_END));
  const payload = JSON.parse(preamble.slice(DESKTOP_CONTEXT_BEGIN.length, -DESKTOP_CONTEXT_END.length).trim());
  assert.equal(payload.client_tools, "v2");
  assert.ok(payload.caps.widgets.includes("write_note(content_ref!)"));
  assert.ok(payload.caps.preferences.includes("set_wallpaper(wallpaper!,fit:cover|contain)"));
  assert.ok(payload.caps.music.includes("play_track(title!,volume:num)"));
  assert.deepEqual(
    humanizeDesktopStep({ target: "music", action: "play_track", reason: "" }, sampleInspection.capabilities, sampleInspection.appTitles),
    { appLabel: "音乐播放器", actionLabel: "播放曲目" },
  );
});

test("解析原生计划头与 content_ref 正文，并拒绝伪造或无效计划", () => {
  const nativeReply = '[[OBSERVER_PLAN_V1]]{"summary":"写便签并换壁纸","steps":[{"target":"widgets","action":"write_note","args":{"content_ref":"reply"}},{"target":"preferences","action":"set_wallpaper","args":{"wallpaper":"morning-at-sea"}}],"continue":false}\n明天 10:00 开会\\保留反斜杠';
  const parsed = parseTakeoverPlan(nativeReply, "chat1:d1", sampleInspection.capabilities);
  assert.equal(parsed.parseError, null);
  assert.equal(parsed.plan?.summary, "写便签并换壁纸");
  assert.equal(parsed.plan?.steps.length, 2);
  assert.equal(parsed.plan?.steps[0]?.args.text, "明天 10:00 开会\\保留反斜杠");
  assert.equal(parsed.plan?.steps[1]?.args.wallpaper, "morning-at-sea");

  const label = humanizeDesktopStep(parsed.plan!.steps[0]!, sampleInspection.capabilities);
  assert.deepEqual(label, { appLabel: "桌面小组件", actionLabel: "写入桌面便签" });

  assert.ok(parseTakeoverPlan("[[OBSERVER_INVALID_PLAN]]", "p").parseError);
  assert.ok(parseTakeoverPlan("```desktop-actions\n{\"steps\":[]}\n```", "p").parseError);
  assert.equal(parseTakeoverPlan("这是一段普通回复", "p").plan, null);
});

test("viewHost 撤回时同步解除 desktop.takeover 订阅并阻止迟到调用", async () => {
  let activeListeners = 0;
  let notified = 0;
  let rejected = 0;
  let listenerRef: (() => void) | null = null;
  const mockTakeover: ObserverDesktopTakeover = {
    isRunning: false,
    runningPlanId: null,
    inspect: () => sampleInspection,
    shouldAttachContext: () => true,
    buildContextPreamble: () => "ctx",
    parseReply: (text) => ({ prose: text, plan: null, parseError: null }),
    humanizeStep: () => ({ appLabel: "桌面", actionLabel: "打开应用" }),
    ensurePlanState: (plan, turnId) => ({ planId: plan.id, turnId, status: "pending", summary: plan.summary, steps: [] }),
    runPlan: async (plan, turnId) => ({ planId: plan.id, turnId, status: "executed", summary: plan.summary, steps: [] }),
    rejectPlan: async () => { rejected += 1; },
    undoPlan: async () => {},
    canUndo: () => true,
    stop: () => {},
    loadAudit: async () => {},
    subscribe(fn) {
      activeListeners += 1;
      listenerRef = fn;
      return () => { activeListeners -= 1; };
    },
  };
  const connection = { url: "/events", subscribe: () => () => {}, connect() {}, disconnect() {} };
  const base = createHost(connection, {
    desktop: {
      registerApp: () => () => {},
      sendContext() {},
      openAssistant() {},
      takeover: mockTakeover,
    },
  });
  const child = viewHost(base, false);
  assert.equal(child.host.desktop, undefined);

  const root = viewHost(base, true);
  const tk = root.host.desktop!.takeover!;
  tk.subscribe(() => { notified += 1; });
  listenerRef?.();
  assert.equal(notified, 1);
  assert.equal(tk.canUndo("x"), true);

  root.dispose();
  assert.equal(activeListeners, 0);
  listenerRef?.();
  assert.equal(notified, 1);
  assert.equal(tk.canUndo("x"), false);
  assert.equal(tk.shouldAttachContext("换壁纸"), false);
  await tk.rejectPlan({ id: "p", summary: "s", continueAfter: false, steps: [] }, "t");
  assert.equal(rejected, 0);
});
