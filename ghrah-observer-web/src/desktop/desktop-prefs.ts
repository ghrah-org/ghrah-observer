// SPDX-License-Identifier: Apache-2.0

export interface DesktopPrefs {
  compact: boolean;
  shortcuts: boolean;
  unpinned: string[];
  widgets?: number;
  scene?: number;
}

const STORAGE_KEY_PREFIX = "observer:desktop-prefs:v1";

function createDefaultPrefs(): DesktopPrefs {
  return {
    compact: false,
    shortcuts: true,
    unpinned: [],
  };
}

export function buildStorageKey(userId: string | undefined): string {
  const normalized = typeof userId === "string" ? userId.trim() : "";
  if (normalized.length === 0) {
    return `${STORAGE_KEY_PREFIX}:anon`;
  }
  return `${STORAGE_KEY_PREFIX}:user:${encodeURIComponent(normalized)}`;
}

function normalizeUnpinned(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function normalizePrefs(raw: unknown): DesktopPrefs {
  const defaults = createDefaultPrefs();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }

  const record = raw as Record<string, unknown>;
  const compact =
    Object.prototype.hasOwnProperty.call(record, "compact") &&
    typeof record["compact"] === "boolean"
      ? record["compact"]
      : defaults.compact;
  const shortcuts =
    Object.prototype.hasOwnProperty.call(record, "shortcuts") &&
    typeof record["shortcuts"] === "boolean"
      ? record["shortcuts"]
      : defaults.shortcuts;
  const unpinned = Object.prototype.hasOwnProperty.call(record, "unpinned")
    ? normalizeUnpinned(record["unpinned"])
    : defaults.unpinned;

  const prefs: DesktopPrefs = { compact, shortcuts, unpinned };
  for (const key of ["widgets", "scene"] as const) {
    const n = record[key];
    if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= (key === "widgets" ? 7 : 5)) {
      prefs[key] = n;
    }
  }
  return prefs;
}

export function loadPrefs(
  userId: string | undefined,
  storage: Pick<Storage, "getItem">,
): DesktopPrefs {
  try {
    const raw = storage.getItem(buildStorageKey(userId));
    if (typeof raw !== "string") {
      return createDefaultPrefs();
    }
    const parsed: unknown = JSON.parse(raw);
    return normalizePrefs(parsed);
  } catch {
    return createDefaultPrefs();
  }
}

export function savePrefs(
  userId: string | undefined,
  prefs: DesktopPrefs,
  storage: Pick<Storage, "setItem">,
): boolean {
  try {
    const normalized = normalizePrefs(prefs);
    storage.setItem(buildStorageKey(userId), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}
