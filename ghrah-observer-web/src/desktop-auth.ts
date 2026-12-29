import { onUnmounted, ref, shallowRef, watch } from "vue";
import type { DesktopAccount, DesktopPreferences } from "./desktop-theme.ts";
import { applyDesktopPreferences, readDesktopPreferences } from "./desktop-theme.ts";
import type { ObserverJson, ObserverSession, ObserverUser, ObserverUserSummary } from "./host-contract.ts";

export type ShellPhase = "checking" | "greeter" | "locked" | "desktop";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeUser(value: unknown): ObserverUser | null {
  if (!isRecord(value)) return null;
  if (typeof value.user_id !== "string" || typeof value.username !== "string"
    || typeof value.display_name !== "string" || typeof value.is_admin !== "boolean") {
    return null;
  }
  const preferences = isRecord(value.preferences)
    ? value.preferences as Readonly<Record<string, ObserverJson>>
    : {};
  return {
    user_id: value.user_id,
    username: value.username,
    display_name: value.display_name,
    is_admin: value.is_admin,
    preferences,
  };
}

function decodeSummary(value: unknown): ObserverUserSummary | null {
  if (!isRecord(value)) return null;
  if (typeof value.user_id !== "string" || typeof value.username !== "string"
    || typeof value.display_name !== "string") {
    return null;
  }
  return { user_id: value.user_id, username: value.username, display_name: value.display_name };
}

function decodeAccounts(value: unknown): DesktopAccount[] {
  if (!Array.isArray(value)) return [];
  const items: DesktopAccount[] = [];
  for (const row of value) {
    if (isRecord(row) && typeof row.username === "string"
      && typeof row.display_name === "string" && typeof row.is_admin === "boolean") {
      items.push({ username: row.username, display_name: row.display_name, is_admin: row.is_admin });
    }
  }
  return items;
}

function authErrorMessage(payload: unknown, fallback: string): string {
  if (isRecord(payload) && typeof payload.message === "string" && payload.message.trim()) {
    return payload.message;
  }
  const code = isRecord(payload) && typeof payload.error === "string" ? payload.error : "";
  if (code === "INVALID_CREDENTIALS") return "用户名或密码错误。";
  if (code === "CONFLICT") return "用户名已存在。";
  if (code === "UNAUTHENTICATED") return "桌面会话已失效，请重新登录。";
  if (code === "SESSION_LOCKED") return "桌面已锁定，请输入密码解锁。";
  if (code === "INVALID_ARGUMENT") return "输入格式不符合要求，请检查后重试。";
  return fallback;
}

function clearBrowserSession() {
  try {
    const keys: string[] = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith("ghrah.")) keys.push(key);
    }
    for (const key of keys) sessionStorage.removeItem(key);
  } catch { /* 存储不可用时跳过。 */ }
  try {
    const next = new URL(window.location.href);
    if (next.searchParams.has("project") || next.searchParams.has("room")) {
      next.searchParams.delete("project");
      next.searchParams.delete("room");
      window.history.replaceState(null, "", next);
    }
  } catch { /* 历史记录不可用时跳过。 */ }
}

/** Observer 桌面级会话、锁屏、用户切换与个人偏好控制器（供 /desktop 与 / 共用）。 */
export function useDesktopAuth() {
  const phase = ref<ShellPhase>("checking");
  const enabled = ref(false);
  const hasUsers = ref(false);
  const accounts = shallowRef<DesktopAccount[]>([]);
  const user = shallowRef<ObserverUser | null>(null);
  const busy = ref(false);
  const error = ref("");
  const sessionListeners = new Set<(next: ObserverUser | null) => void>();

  watch([enabled, user], ([active, current]) => {
    if (!active) applyDesktopPreferences(null);
    else applyDesktopPreferences(current ? readDesktopPreferences(current) : null);
  }, { immediate: true });

  function setUser(next: ObserverUser | null) {
    user.value = next;
    for (const listener of sessionListeners) listener(next);
  }

  function enterGreeter(message = "") {
    if (!enabled.value) return;
    clearBrowserSession();
    setUser(null);
    error.value = message;
    phase.value = "greeter";
  }

  function enterLockScreen(message = "") {
    if (!enabled.value || !user.value) return;
    error.value = message;
    phase.value = "locked";
  }

  async function postAuth(path: string, body?: Record<string, unknown>) {
    const response = await fetch(path, {
      method: "POST",
      cache: "no-store",
      ...(body === undefined ? {} : {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    const data: unknown = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }

  async function refreshStatusAccounts() {
    try {
      const res = await fetch("/observer/auth/status", { cache: "no-store" });
      const payload: unknown = await res.json().catch(() => null);
      if (res.ok && isRecord(payload)) {
        hasUsers.value = payload.has_users === true;
        accounts.value = decodeAccounts(payload.accounts);
      }
    } catch { /* 忽略账户列表刷新异常。 */ }
  }

  async function lock() {
    if (!enabled.value || !user.value) return;
    try {
      const { ok, status, data } = await postAuth("/observer/auth/lock");
      if (status === 401) {
        await refreshStatusAccounts();
        enterGreeter("桌面会话已失效，请重新登录。");
        return;
      }
      if (ok && isRecord(data)) {
        const next = decodeUser(data.user);
        if (next) setUser(next);
      }
    } catch { /* 仍切到锁屏状态。 */ }
    enterLockScreen("");
  }

  async function unlock(password: string) {
    busy.value = true;
    error.value = "";
    try {
      const { ok, status, data } = await postAuth("/observer/auth/unlock", { password });
      if (status === 401 && isRecord(data) && data.error === "UNAUTHENTICATED") {
        await refreshStatusAccounts();
        enterGreeter("桌面会话已失效，请重新登录。");
        return;
      }
      const next = ok && isRecord(data) ? decodeUser(data.user) : null;
      if (!ok || !next) {
        error.value = authErrorMessage(data, "解锁失败，请重试。");
        return;
      }
      setUser(next);
      phase.value = "desktop";
    } catch {
      error.value = "无法连接服务，请稍后重试。";
    } finally {
      busy.value = false;
    }
  }

  async function logout() {
    if (!enabled.value) return;
    try {
      const { ok, data } = await postAuth("/observer/auth/logout");
      if (ok && isRecord(data) && Array.isArray(data.accounts)) {
        accounts.value = decodeAccounts(data.accounts);
        hasUsers.value = accounts.value.length > 0;
      }
    } catch { /* 仍清空本地会话。 */ }
    enterGreeter("");
  }

  async function submitAuth(path: string, body: Record<string, unknown>, fallback: string) {
    busy.value = true;
    error.value = "";
    try {
      const { ok, data } = await postAuth(path, body);
      const next = ok && isRecord(data) ? decodeUser(data.user) : null;
      if (!ok || !next) {
        error.value = authErrorMessage(data, fallback);
        return;
      }
      clearBrowserSession();
      hasUsers.value = true;
      if (isRecord(data) && Array.isArray(data.accounts)) accounts.value = decodeAccounts(data.accounts);
      setUser(next);
      phase.value = "desktop";
    } catch {
      error.value = "无法连接服务，请稍后重试。";
    } finally {
      busy.value = false;
    }
  }

  async function saveProfile(displayName: string, desktop: DesktopPreferences): Promise<void> {
    const { ok, status, data } = await postAuth("/observer/auth/profile", {
      display_name: displayName,
      preferences: { desktop },
    });
    if (status === 401) {
      await refreshStatusAccounts();
      enterGreeter("桌面会话已失效，请重新登录。");
      throw new Error("桌面会话已失效");
    }
    if (status === 423) {
      enterLockScreen("桌面已锁定，请先解锁。");
      throw new Error("桌面已锁定");
    }
    const next = ok && isRecord(data) ? decodeUser(data.user) : null;
    if (!ok || !next) throw new Error(authErrorMessage(data, "保存桌面设置失败。"));
    setUser(next);
    if (isRecord(data) && Array.isArray(data.accounts)) accounts.value = decodeAccounts(data.accounts);
  }

  async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const { ok, status, data } = await postAuth("/observer/auth/password", {
      current_password: currentPassword,
      new_password: newPassword,
    });
    if (status === 401 && isRecord(data) && data.error === "UNAUTHENTICATED") {
      await refreshStatusAccounts();
      enterGreeter("桌面会话已失效，请重新登录。");
      throw new Error("桌面会话已失效");
    }
    if (status === 423) {
      enterLockScreen("桌面已锁定，请先解锁。");
      throw new Error("桌面已锁定");
    }
    if (!ok) throw new Error(authErrorMessage(data, "修改密码失败。"));
  }

  async function lookupUser(username: string): Promise<ObserverUserSummary | null> {
    const { ok, status, data } = await postAuth("/observer/auth/users", { username });
    if (status === 401) {
      await refreshStatusAccounts();
      enterGreeter("桌面会话已失效，请重新登录。");
      throw new Error("桌面会话已失效");
    }
    if (status === 423) {
      enterLockScreen("桌面已锁定，请先解锁。");
      throw new Error("桌面已锁定");
    }
    if (!ok || !isRecord(data)) throw new Error(authErrorMessage(data, "查询本机用户失败。"));
    return data.user === null ? null : decodeSummary(data.user);
  }

  const session: ObserverSession = {
    get enabled() { return enabled.value; },
    get user() { return user.value; },
    subscribe(listener) {
      sessionListeners.add(listener);
      listener(user.value);
      return () => { sessionListeners.delete(listener); };
    },
    lookupUser,
  };

  async function bootstrap() {
    try {
      const response = await fetch("/observer/auth/status", { cache: "no-store" });
      if (!response.ok) {
        enabled.value = false;
        phase.value = "desktop";
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!isRecord(payload) || payload.enabled !== true) {
        enabled.value = false;
        phase.value = "desktop";
        return;
      }
      enabled.value = true;
      hasUsers.value = payload.has_users === true;
      accounts.value = decodeAccounts(payload.accounts);
      const next = payload.authenticated === true ? decodeUser(payload.user) : null;
      if (next && payload.locked === true) {
        setUser(next);
        phase.value = "locked";
      } else if (next) {
        setUser(next);
        phase.value = "desktop";
      } else {
        setUser(null);
        phase.value = "greeter";
      }
    } catch {
      enabled.value = false;
      phase.value = "desktop";
    }
  }

  void bootstrap();
  onUnmounted(() => { sessionListeners.clear(); });

  return {
    phase,
    enabled,
    hasUsers,
    accounts,
    user,
    busy,
    error,
    session,
    clearError: () => { error.value = ""; },
    lock,
    unlock,
    logout,
    login: (username: string, password: string) =>
      submitAuth("/observer/auth/login", { username, password }, "登录失败，请重试。"),
    register: (username: string, password: string, displayName: string) =>
      submitAuth(
        "/observer/auth/register",
        { username, password, ...(displayName ? { display_name: displayName } : {}) },
        "创建用户失败，请检查输入。",
      ),
    saveProfile,
    changePassword,
    onUnauthorized: () => { void refreshStatusAccounts(); enterGreeter("桌面会话已失效，请重新登录。"); },
    onLocked: () => enterLockScreen("桌面已锁定，请输入密码解锁。"),
  };
}

export type DesktopAuthController = ReturnType<typeof useDesktopAuth>;
