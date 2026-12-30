// SPDX-License-Identifier: Apache-2.0
import { h, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { fields, type PublishedNode } from "./protocol.ts";
import { language, t } from "./locale.ts";
import type { useSession } from "./session.ts";
import type { DesktopSnapshot } from "./topology.ts";
import type { useWindows } from "./windows.ts";

const roots = {
  "system-settings": ["system.settings", "settings"],
  "text-editor": ["text-editor", "editor"],
  browser: ["browser.files", "browser"],
  "mei-store": ["mei.store", "store"],
} as const;
const connections = "system-settings/connections";
const stages = {
  confirmed: ["新版本已通过启动核对", "The new version passed its startup checks"],
  restored: ["已恢复原版本", "The previous version was restored"],
  unchanged: ["当前版本未变", "The current version is unchanged"],
};
type Stage = keyof typeof stages;
type Root = keyof typeof roots;
type WindowId = Root | typeof connections;
type Plan = { windows: WindowId[]; operation: string; stage: Stage };
type Vote = "ready" | "pending" | "unsaved";
type Bridge = Window & {
  __ghrahPrepareUpgrade?: () => Promise<{ state: Vote; windows: WindowId[] }>;
  __ghrahResumeUpgrade?: (value: unknown) => boolean;
};

function root(key: WindowId): Root {
  return key === connections ? "system-settings" : key;
}
function identify(node: PublishedNode, snapshot: DesktopSnapshot): Root | undefined {
  if (node.parent || node.slot !== "main" || !Object.hasOwn(roots, node.component)) return;
  const key = node.component as Root;
  const [id, file] = roots[key];
  const grant = snapshot.applications.get(node.publication);
  if (node.id !== id || !grant || grant.directoryPicker ||
    ((grant.tabs || grant.files) && key !== "text-editor")) return;
  if (new RegExp("^/components/" + key + "/" + file + "(?:-[a-f0-9]{64})?\\.js$").test(node.module)) return key;
}

/** 仅保留已开窗口的固定意图，不交接桌面标识、文件内容、路径、授权或发布代。 */
export function openWindows(snapshot: DesktopSnapshot, active?: string): WindowId[] {
  const result = new Set<WindowId>();
  for (const node of snapshot.nodes) {
    const key = identify(node, snapshot);
    if (key && snapshot.windows.some(win => win.entry === node.publication && !win.native)) {
      result.add(key === "system-settings" && active === "agentconf-client/connections" ? connections : key);
    }
  }
  return [...result];
}

export function readPlan(value: unknown): Plan | undefined {
  if (!fields(value, ["windows", "operation", "stage"])) return;
  const { windows, operation, stage } = value;
  if (!Array.isArray(windows) || windows.length > 4 || typeof operation !== "string" ||
    !/^[a-f0-9]{64}$/.test(operation) || typeof stage !== "string" || !Object.hasOwn(stages, stage)) return;
  const unique = new Set<Root>();
  for (const key of windows) {
    if (typeof key !== "string" || (key !== connections && !Object.hasOwn(roots, key))) return;
    const app = root(key as WindowId);
    if (unique.has(app)) return;
    unique.add(app);
  }
  return { windows: [...windows.filter(k => k !== "mei-store"), "mei-store"], operation, stage: stage as Stage };
}

export function useUpgrade(session: ReturnType<typeof useSession>, wm: ReturnType<typeof useWindows>,
  state: () => Vote, active: () => string | undefined,
  participants: Map<string, { openSettings?(id: string): boolean }>) {
  const desktop = window as Bridge;
  const plan = shallowRef<Plan>();
  const dismissed = ref(false);
  const incomplete = ref(false);
  let epoch: string | undefined;
  const sent = new Set<Root>();
  const waiting = new Set<WindowId>();
  let timer: number | undefined;
  function finish() {
    incomplete.value = waiting.size !== 0;
    waiting.clear();
    window.clearTimeout(timer);
  }
  desktop.__ghrahPrepareUpgrade = async () => {
    const snapshot = session.snapshot.value;
    if (!snapshot || !session.writable.value || waiting.size) return { state: "pending", windows: [] };
    const result = state();
    if (result !== "ready") return { state: result, windows: [] };
    return { state: result, windows: openWindows(snapshot, active()) };
  };
  desktop.__ghrahResumeUpgrade = value => {
    const resume = readPlan(value);
    if (!resume || plan.value) return false;
    for (const key of resume.windows) waiting.add(key);
    timer = window.setTimeout(finish, 15000);
    plan.value = resume;
    return true;
  };
  // 每次仅提交一个命令。等完整回执和视图挂载后再通知商店，拒绝跨会话重放。
  function advance() {
    const snapshot = session.snapshot.value;
    const item = plan.value;
    if (!item || !waiting.size || !snapshot || !session.writable.value) return;
    epoch ??= snapshot.desktop;
    if (epoch !== snapshot.desktop) return finish();
    for (const key of waiting) {
      const target = root(key);
      const node = snapshot.nodes.find(n => identify(n, snapshot) === target);
      if (!node) continue;
      const app = snapshot.apps.find(a => !a.native && a.entry === node.publication);
      const win = app?.windows[0];
      if (!app || !win) {
        if (sent.has(target)) continue;
        sent.add(target);
        session.send(app ? { action: "show", target: app.id } : { action: "launch", target: node.publication });
        return;
      }
      const content = app.contents[0];
      const view = content && participants.get(content.id);
      if (!view) continue;
      if (key === connections && !view.openSettings?.("agentconf-client/connections")) continue;
      waiting.delete(key);
      if (key === "mei-store") {
        wm.raise(win.id);
        const detail = Object.freeze({ operation: item.operation, stage: item.stage });
        void nextTick(() => {
          if (session.snapshot.value?.desktop === epoch && participants.get(content.id) === view) {
            window.dispatchEvent(new CustomEvent("ghrah:upgrade-resumed", { detail }));
          }
        });
      }
    }
    if (!waiting.size) finish();
  }
  watch([session.snapshot, session.writable, plan], advance, { flush: "post" });
  window.dispatchEvent(new Event("ghrah:upgrade-ready"));
  onBeforeUnmount(() => {
    finish();
    delete desktop.__ghrahPrepareUpgrade;
    delete desktop.__ghrahResumeUpgrade;
  });
  return {
    mounted() { if (waiting.size) void nextTick(advance); },
    notice() {
      const result = plan.value;
      if (dismissed.value || !result) return null;
      const en = language === "en";
      return h("div", { class: ["obs-notice", !incomplete.value && "obs-upgrade"], role: "status" }, [
        (en ? "Upgrade " : "升级操作 ") + result.operation.slice(0, 12) + (en ? " · Host report · " : " · 宿主报告 · ") +
          stages[result.stage][en ? 1 : 0],
        h("span", en ? "Check the receipt in the store." : "请在商店核对回执。"),
        incomplete.value && (en ? " · Some windows could not reopen" : " · 部分窗口未能恢复"),
        h("button", { onClick: () => { dismissed.value = true; } }, t.dismiss),
      ]);
    },
  };
}
