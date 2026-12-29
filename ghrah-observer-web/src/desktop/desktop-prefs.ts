// SPDX-License-Identifier: Apache-2.0
import { readTools, type ToolState } from "./widget-state.ts";
import { calendarDefault, calendarMin, readLayout, type WidgetLayout } from "./widget-geometry.ts";

export const scenes = ["dawn", "sunset", "night"] as const;

export interface DesktopPrefs {
  autoHide: boolean;
  compact: boolean;
  shortcuts: boolean;
  calendarVisible: boolean;
  calendarLayout: WidgetLayout;
  unpinned: string[];
  scene: typeof scenes[number];
}

export function buildStorageKey(userId?: string): string {
  const user = userId?.trim();
  return "observer:desktop-prefs:v1:" + (user ? "user:" + encodeURIComponent(user) : "anon");
}

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

export function normalizePrefs(raw: unknown): DesktopPrefs {
  const prefs = record(raw);
  const names = Array.isArray(prefs.unpinned) ? prefs.unpinned : [];
  const scene = typeof prefs.scene === "number" ? scenes[prefs.scene] : prefs.scene;
  return {
    autoHide: prefs.autoHide !== false,
    compact: prefs.compact === true,
    shortcuts: prefs.shortcuts !== false,
    calendarVisible: prefs.calendarVisible === true,
    calendarLayout: readLayout(prefs.calendarLayout, calendarDefault, calendarMin),
    unpinned: [...new Set(names.flatMap(name => typeof name === "string" && name.trim() ? [name.trim()] : []))],
    scene: scenes.find(name => name === scene) ?? "dawn",
  };
}

type Patch = Partial<DesktopPrefs>;
interface Environment {
  readonly sessionStorage: Pick<Storage, "getItem" | "setItem">;
  readonly localStorage: Pick<Storage, "getItem" | "setItem">;
  __GHRAH_EDITOR__?: boolean;
  __GHRAH_WIDGETS__?: number;
  __GHRAH_FOCUS_NOTE__?: number;
  readonly top?: unknown;
  __GHRAH_DESKTOP_PREFS__?: number;
  __TAURI_INTERNALS__?: { invoke(command: string, args: { patch: Patch | Partial<ToolState> | null }): Promise<unknown> };
}

function webStorage(env: Environment, key: string) {
  function read() {
    const json = env.localStorage.getItem(key);
    if (!json) return {};
    try { return record(JSON.parse(json)); } catch { return {}; }
  }
  return {
    read,
    // 按改动字段合并，避免一个标签页改背景时覆盖另一个标签页的 Dock 配置。
    write(patch: Patch | Partial<ToolState>) {
      env.localStorage.setItem(key, JSON.stringify({ ...read(), ...patch }));
    },
  };
}

function nativeStorage(env: Environment, command = "desktop_preferences") {
  // 由宿主选择实例，网页不能指定实例、文件名或路径。
  let timedOut = false;
  async function invoke(patch: Patch | Partial<ToolState> | null) {
    const bridge = env.__TAURI_INTERNALS__;
    if (!bridge || env.__GHRAH_DESKTOP_PREFS__ !== 1) throw Error("unsupported");
    // 存储桥接无响应时仍要能进入桌面。超时后停止提交，避免迟到写入打乱顺序。
    if (timedOut) throw Error("timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        bridge.invoke(command, { patch }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { timedOut = true; reject(Error("timeout")); }, 2000);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }
  return { read: () => invoke(null), write: (patch: Patch | Partial<ToolState>) => invoke(patch) };
}

function legacyDock(env: Environment, saved: Record<string, unknown>): Patch {
  const patch: Patch = {};
  for (const name of ["autoHide", "compact"] as const) {
    if (typeof saved[name] === "boolean") continue;
    try {
      const value = env.sessionStorage.getItem("observer.dock." + name);
      if (value === "true" || value === "false") patch[name] = value === "true";
    } catch { /* 会话存储可能独立禁用。 */ }
  }
  return patch;
}

async function openTools(env: Environment, native: boolean) {
  // 不在嵌入页读取私人便签。旧宿主不能用端口代替本机实例标识。
  const temporary = !!(env.top && env.top !== env) || native && env.__GHRAH_FOCUS_NOTE__ !== 1;
  const storage = native ? nativeStorage(env, "desktop_widgets") : webStorage(env, buildStorageKey() + ":widgets");
  let raw: Record<string, unknown> = {};
  let failed = false;
  if (!temporary) {
    try { raw = record(await storage.read()); }
    catch { failed = true; }
  }

  // 合并等待中的输入，只写发生变化的字段。失败时保留草稿，后续改动可重试。
  let pending: Partial<ToolState> = {};
  let writing: Promise<boolean> | undefined;
  async function flush() {
    while (Object.keys(pending).length) {
      const patch = pending;
      pending = {};
      try { await storage.write(patch); }
      catch {
        const changed = Object.keys(pending).length > 0;
        pending = { ...patch, ...pending };
        if (!changed) {
          writing = undefined;
          return false;
        }
      }
    }
    writing = undefined;
    return true;
  }
  function save(change: Partial<ToolState>): Promise<boolean> {
    if (temporary) return Promise.resolve(false);
    Object.assign(pending, change);
    writing ??= Promise.resolve().then(flush);
    return writing;
  }
  return { initial: readTools(raw), temporary, failed, save };
}

export async function openPreferences(env: Environment) {
  const native = !!(env.__GHRAH_DESKTOP_PREFS__ || env.__GHRAH_EDITOR__);
  const tools = openTools(env, native);
  const legacy = native && env.__GHRAH_DESKTOP_PREFS__ !== 1;
  const temporaryWidgets = native && (legacy || env.__GHRAH_WIDGETS__ !== 1);
  const storage = native ? nativeStorage(env) : webStorage(env, buildStorageKey());
  let saved: Record<string, unknown> = {};
  let failed = false;
  if (!legacy) {
    try { saved = record(await storage.read()); }
    catch { failed = true; }
  }
  const migration = legacyDock(env, saved);
  const initial = normalizePrefs({ ...saved, ...migration });
  // 旧宿主没有可信的实例存储，保留原来的标签页开关，不能把端口当作实例。
  let pending: Patch = {};
  let queue = Promise.resolve();
  function save(change: Patch) {
    // 旧宿主会整批拒绝未知字段，月历的临时调整不能影响其他偏好。
    if (temporaryWidgets) {
      change = { ...change };
      delete change.calendarVisible;
      delete change.calendarLayout;
      if (!Object.keys(change).length) return queue.then(() => !failed);
    }
    const write = async () => {
      Object.assign(pending, change);
      try {
        if (legacy) {
          for (const name of ["autoHide", "compact"] as const) {
            if (name in pending) env.sessionStorage.setItem("observer.dock." + name, String(pending[name]));
          }
        } else await storage.write(pending);
        pending = {};
        failed = false;
      } catch { failed = true; }
    };
    queue = queue.then(write);
    return queue.then(() => !failed);
  }
  if (!legacy && !failed && Object.keys(migration).length) await save(migration);
  return { initial, tools: await tools, failed, legacy, native, save, temporaryWidgets, previousScene: saved.scene == null ? undefined : initial.scene };
}

export type PreferenceStore = Awaited<ReturnType<typeof openPreferences>>;
