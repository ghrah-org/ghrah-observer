// SPDX-License-Identifier: Apache-2.0
import { onBeforeUnmount } from "vue";

type Vote = "ready" | "pending" | "unsaved";
type View = { requestLeave?(): Vote };
type Host = Window & { __ghrahPrepareExit?: () => Promise<Vote> };

/** 先检查应用公开的保存状态，再兼容仅监听 beforeunload 的旧组件。 */
export function vote(views: Iterable<View>, page: EventTarget): Vote {
  let result: Vote = "ready";
  try {
    for (const view of views) {
      if (typeof view.requestLeave !== "function") continue;
      const state = view.requestLeave();
      if (state === "unsaved") result = state;
      else if (state !== "ready") return "pending";
    }
    return page.dispatchEvent(new Event("beforeunload", { cancelable: true })) ? result : "unsaved";
  } catch {
    return "pending";
  }
}

export function useExitCheck(pending: () => boolean) {
  const views = new Map<string, View>();
  const host = window as Host;
  const prepare = async () => pending() ? "pending" as const : vote(views.values(), host);
  host.__ghrahPrepareExit = prepare;
  onBeforeUnmount(() => {
    if (host.__ghrahPrepareExit === prepare) delete host.__ghrahPrepareExit;
    views.clear();
  });
  return (id: string) => ({
    ref: (view: View | null) => {
      if (view) views.set(id, view);
      else views.delete(id);
    },
  });
}
