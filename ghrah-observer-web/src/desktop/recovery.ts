// SPDX-License-Identifier: Apache-2.0
import { h, onBeforeUnmount, ref, watch } from "vue";
import type { PublishedNode } from "../directory.ts";
import type { useSession } from "./session.ts";
import type { DesktopSnapshot } from "./topology.ts";
import type { Frame, useWindows } from "./windows.ts";
import { useUpgrade } from "./upgrade.ts";
import { t } from "./locale.ts";

type Vote = "ready" | "unsaved" | "pending";
type Participant = { requestLeave?(): Vote; openSettings?(id: string): boolean };
type Snapshot = { state: Vote; active?: string };
type Desktop = Window & { __ghrahPrepareExit?: () => Promise<Vote> };

function settings(snapshot: DesktopSnapshot) {
  const node = snapshot.nodes.find(isSettings);
  const app = node && snapshot.applications.get(node.publication);
  return app && !app.tabs && !app.files && !app.directoryPicker ? node : undefined;
}

function isSettings(n: PublishedNode) {
  return !n.parent && n.slot === "main" && n.id === "system.settings" && n.component === "system-settings"
    && /^\/components\/system-settings\/settings(?:-[0-9a-f]{64})?\.js$/.test(n.module);
}

/** 只接受同步明确的答复，异常、未知结果均要求用户稍后重试。 */
export function vote(views: Iterable<Participant>, fallback: Vote = "ready"): Vote {
  let result = fallback;
  try {
    for (const view of views) {
      if (typeof view.requestLeave !== "function") continue;
      const state = view.requestLeave();
      if (state === "unsaved" && result === "ready") result = state;
      else if (state !== "unsaved" && state !== "ready") return "pending";
    }
    return result;
  } catch {
    return "pending";
  }
}

/** 单桌面、单设置内容的内存交接。保留用户意图，不复用发布标识和挂载能力。 */
export function recoveryState() {
  let desktop: string | undefined;
  let tracked: { entry: string; window?: string } | undefined;
  let rootAsset: string | undefined;
  let childAsset: string | undefined;
  let content: string | undefined;
  let generation = 0;
  let saved: Snapshot | undefined;
  let missing: { frame?: Frame; attempted?: string } | undefined;
  function clear() {
    tracked = undefined;
    rootAsset = undefined;
    childAsset = undefined;
    saved = undefined;
    missing = undefined;
    generation++;
    content = undefined;
  }
  function reconcile(next: DesktopSnapshot, lookup: (id: string) => Frame | undefined) {
    if (desktop !== next.desktop) {
      clear();
      desktop = next.desktop;
    }
    const node = settings(next);
    const app = node && next.apps.find(item => item.entry === node.publication);
    if (node && rootAsset && node.module !== rootAsset) clear();
    const previous = tracked;
    tracked = undefined;
    if (!node && next.nodes.some(n => n.component === "system-settings" || n.id === "system.settings")) {
      clear();
      return;
    }
    if (previous && node?.publication !== previous.entry) {
      missing = { frame: previous.window ? lookup(previous.window) : undefined };
      generation++;
      content = undefined;
    }
    if (!app) {
      // 仍在目录中而应用消失是主动退出。外框关闭只停放内容。
      if (previous && previous.entry === node?.publication) clear();
      return;
    }
    const tab = app.contents[0];
    if (!tab || app.contents.length !== 1 || app.native) return clear();
    if (content && tab.id !== content) clear();
    rootAsset = node.module;
    content = tab.id;
    const window = app.windows[0]?.id;
    tracked = { entry: app.entry, window };
    const frame = missing?.frame;
    missing = undefined;
    return frame && window ? { window, frame } : undefined;
  }
  return {
    connections(entries: PublishedNode[]) {
      const child = entries.find(node => node.slot === "connections");
      if (child?.component !== "agentconf-client" || child.id !== "agentconf.connections" ||
          !/^\/components\/agentconf-client\/connections(?:-[0-9a-f]{64})?\.js$/.test(child.module)) return;
      childAsset ??= child.module;
      return child.module === childAsset ? child : undefined;
    },
    reconcile,
    waiting: () => !!missing,
    discard() { if (missing) clear(); },
    target(snapshot: DesktopSnapshot) {
      const node = settings(snapshot);
      if (!missing?.frame || !node || missing.attempted === node.publication) return;
      missing.attempted = node.publication;
      return node.publication;
    },
    active: () => saved?.active,
    state: () => saved?.state ?? "ready",
    belongs: (id: string) => id === content,
    mount(id: string) {
      const epoch = generation;
      const live = () => epoch === generation && content === id;
      if (!live()) return;
      return Object.freeze({
        load: () => live() ? structuredClone(saved) : undefined,
        save(snapshot: Snapshot) {
          if (live()) saved = structuredClone(snapshot);
        },
        clear() { if (live()) saved = undefined; },
      });
    },
  };
}

export function useRecovery(session: ReturnType<typeof useSession>, wm: ReturnType<typeof useWindows>) {
  const cache = recoveryState();
  const waiting = ref(false);
  const participants = new Map<string, Participant>();
  watch(session.snapshot, next => {
    if (!next) return;
    const restore = cache.reconcile(next, wm.lookup);
    waiting.value = cache.waiting();
    if (restore) wm.restore(restore.window, restore.frame);
    const live = new Set(next.apps.flatMap(app => app.contents.map(tab => tab.id)));
    for (const id of participants.keys()) if (!live.has(id)) participants.delete(id);
  }, { flush: "sync", immediate: true });
  watch([session.snapshot, session.writable], ([snapshot, writable]) => {
    if (!snapshot || !writable) return;
    const target = cache.target(snapshot);
    if (target) session.send({ action: "launch", target });
  }, { flush: "post" });

  const state = () => {
    const result = vote(participants.values(), cache.state());
    if (result !== "ready") return result;
    const snapshot = session.snapshot.value;
    if (waiting.value || !snapshot || snapshot.apps.some(app =>
      !app.native && snapshot.applications.has(app.entry) &&
      app.contents.some(content => !participants.has(content.id)))) return "pending";
    return "ready";
  };
  function prepare(): Vote {
    const result = state();
    if (result !== "ready") return result;
    // 兼容只监听离页事件的旧应用。此事件不执行退出。
    return window.dispatchEvent(new Event("beforeunload", { cancelable: true })) ? "ready" : "unsaved";
  }
  const upgrade = useUpgrade(session, wm, prepare, cache.active, participants);
  const desktop = window as Desktop;
  desktop.__ghrahPrepareExit = async () => prepare();
  function prevent(event: BeforeUnloadEvent) {
    if (state() !== "ready") {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  window.addEventListener("beforeunload", prevent);
  onBeforeUnmount(() => {
    delete desktop.__ghrahPrepareExit;
    window.removeEventListener("beforeunload", prevent);
    participants.clear();
  });
  return {
    notice() {
      if (!waiting.value) return upgrade.notice();
      return h("div", { class: "obs-notice", role: "status" }, [
        t.recovering, h("button", { onClick() {
          if (!waiting.value || (cache.state() !== "ready" && !window.confirm(t.discardRecovery))) return;
          cache.discard();
          waiting.value = false;
        } }, t.cancelRecovery),
      ]);
    },
    allow(ids?: string[]) {
      const result = ids ? vote(ids.flatMap(id => participants.get(id) ?? []),
        ids.some(cache.belongs) ? cache.state() : "ready") : prepare();
      if (result !== "ready") window.alert(result === "pending" ? t.exitBusy : t.exitDirty);
      return result === "ready";
    },
    props(id: string) {
      const recovery = cache.mount(id);
      const ref = (target: unknown) => {
        if (target) {
          participants.set(id, target as Participant);
          upgrade.mounted();
        }
        else participants.delete(id);
      };
      return (entries: PublishedNode[]) => {
        if (!recovery) return { ref };
        const connections = cache.connections(entries);
        // 只交给核定过的设置根。子视图仍由 views 根据父链挂载，不透传业务授权。
        const settingsModules = entries.filter(n => n.slot !== "connections" || n === connections)
          .map(({ component, id, module, publication, slot }) => ({ component, id, module, publication, slot }));
        return { ref, recovery, connections, settingsModules };
      };
    },
  };
}
