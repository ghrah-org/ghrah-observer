// SPDX-License-Identifier: Apache-2.0
type Vote = "ready" | "pending" | "unsaved";

/** 桌面命令尚无回执时保留窗口。应用和设置草稿均可离开后，再兼容旧版离页检查。 */
export function prepareExit(state: () => Vote, page: EventTarget, pending: boolean): Vote {
  if (pending) return "pending";
  const result = state();
  if (result !== "ready") return result;
  return page.dispatchEvent(new Event("beforeunload", { cancelable: true })) ? "ready" : "unsaved";
}
