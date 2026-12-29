// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadPrefs, savePrefs, type DesktopPrefs } from "../src/desktop/desktop-prefs.ts";

interface MemoryStorage extends Pick<Storage, "getItem" | "setItem"> {
  readonly data: Map<string, string>;
}

function createMemoryStorage(initial?: Record<string, string>): MemoryStorage {
  const data = new Map<string, string>(
    initial ? Object.entries(initial) : undefined,
  );
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

describe("desktop-prefs", () => {
  it("returns default preferences when storage is empty", () => {
    const storage = createMemoryStorage();
    const first = loadPrefs(undefined, storage);
    assert.deepEqual(first, {
      compact: false,
      shortcuts: true,
      unpinned: [],
    });

    first.unpinned.push("mutated");
    const second = loadPrefs(undefined, storage);
    assert.deepEqual(second, {
      compact: false,
      shortcuts: true,
      unpinned: [],
    });
  });

  it("persists and reloads preferences under a versioned observer key", () => {
    const storage = createMemoryStorage();
    const prefs: DesktopPrefs = {
      compact: true,
      shortcuts: false,
      unpinned: ["panel-a", "panel-b"],
    };

    const saved = savePrefs("user-42", prefs, storage);
    assert.equal(saved, true);

    const keys = [...storage.data.keys()];
    assert.equal(keys.length, 1);
    const key = keys[0];
    assert.ok(key !== undefined);
    assert.match(key, /^observer:desktop-prefs:v\d+:/);

    assert.deepEqual(loadPrefs("user-42", storage), prefs);
  });

  it("separates anonymous preferences from authenticated users without key collisions", () => {
    const storage = createMemoryStorage();

    assert.equal(
      savePrefs(
        undefined,
        { compact: true, shortcuts: true, unpinned: ["anon-item"] },
        storage,
      ),
      true,
    );
    assert.equal(
      savePrefs(
        "anon",
        { compact: false, shortcuts: false, unpinned: ["literal-anon"] },
        storage,
      ),
      true,
    );
    assert.equal(
      savePrefs(
        "alice",
        { compact: true, shortcuts: false, unpinned: ["alice-item"] },
        storage,
      ),
      true,
    );

    assert.deepEqual(loadPrefs(undefined, storage), {
      compact: true,
      shortcuts: true,
      unpinned: ["anon-item"],
    });
    assert.deepEqual(loadPrefs("", storage), {
      compact: true,
      shortcuts: true,
      unpinned: ["anon-item"],
    });
    assert.deepEqual(loadPrefs("   ", storage), {
      compact: true,
      shortcuts: true,
      unpinned: ["anon-item"],
    });
    assert.deepEqual(loadPrefs("anon", storage), {
      compact: false,
      shortcuts: false,
      unpinned: ["literal-anon"],
    });
    assert.deepEqual(loadPrefs("alice", storage), {
      compact: true,
      shortcuts: false,
      unpinned: ["alice-item"],
    });
  });

  it("validates each field independently and falls back to defaults for invalid fields", () => {
    const storage = createMemoryStorage();
    savePrefs("u1", { compact: false, shortcuts: true, unpinned: [] }, storage);
    const key = [...storage.data.keys()][0];
    assert.ok(key !== undefined);

    storage.data.set(
      key,
      JSON.stringify({
        compact: true,
        shortcuts: "nope",
        unpinned: 123,
      }),
    );
    assert.deepEqual(loadPrefs("u1", storage), {
      compact: true,
      shortcuts: true,
      unpinned: [],
    });

    storage.data.set(
      key,
      JSON.stringify({
        compact: "yes",
        shortcuts: false,
        unpinned: ["logs", 42, null, "metrics"],
      }),
    );
    assert.deepEqual(loadPrefs("u1", storage), {
      compact: false,
      shortcuts: false,
      unpinned: ["logs", "metrics"],
    });

    storage.data.set(key, JSON.stringify(["not", "an", "object"]));
    assert.deepEqual(loadPrefs("u1", storage), {
      compact: false,
      shortcuts: true,
      unpinned: [],
    });

    storage.data.set(key, "null");
    assert.deepEqual(loadPrefs("u1", storage), {
      compact: false,
      shortcuts: true,
      unpinned: [],
    });
  });

  it("deduplicates nonempty strings in unpinned on save and load", () => {
    const storage = createMemoryStorage();
    const input: DesktopPrefs = {
      compact: true,
      shortcuts: true,
      unpinned: ["", "  ", "alpha", "beta", "alpha", " beta ", "gamma"],
    };

    assert.equal(savePrefs("u2", input, storage), true);
    assert.deepEqual(loadPrefs("u2", storage), {
      compact: true,
      shortcuts: true,
      unpinned: ["alpha", "beta", "gamma"],
    });

    const key = [...storage.data.keys()][0];
    assert.ok(key !== undefined);
    storage.data.set(
      key,
      JSON.stringify({
        compact: false,
        shortcuts: false,
        unpinned: ["", "   ", "one", 99, "two", "one", " two "],
      }),
    );
    assert.deepEqual(loadPrefs("u2", storage), {
      compact: false,
      shortcuts: false,
      unpinned: ["one", "two"],
    });
  });

  it("catches JSON parse errors and storage exceptions", () => {
    const storage = createMemoryStorage();
    savePrefs(
      "u3",
      { compact: true, shortcuts: false, unpinned: ["x"] },
      storage,
    );
    const key = [...storage.data.keys()][0];
    assert.ok(key !== undefined);
    storage.data.set(key, "{invalid-json");

    assert.deepEqual(loadPrefs("u3", storage), {
      compact: false,
      shortcuts: true,
      unpinned: [],
    });

    const throwingReader: Pick<Storage, "getItem"> = {
      getItem(): string | null {
        throw new Error("storage unavailable");
      },
    };
    assert.deepEqual(loadPrefs("u3", throwingReader), {
      compact: false,
      shortcuts: true,
      unpinned: [],
    });

    const throwingWriter: Pick<Storage, "setItem"> = {
      setItem(): void {
        throw new Error("quota exceeded");
      },
    };
    assert.equal(
      savePrefs(
        "u3",
        { compact: true, shortcuts: false, unpinned: ["a"] },
        throwingWriter,
      ),
      false,
    );
  });
});
