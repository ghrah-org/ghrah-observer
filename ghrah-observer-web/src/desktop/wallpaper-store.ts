// SPDX-License-Identifier: Apache-2.0
import type { Photo } from "./wallpaper-images.ts";

export type Fit = "cover" | "contain";
export interface Gallery {
  version: number;
  current: string;
  ids: string[];
  fits: Record<string, Fit>;
}
export const emptyGallery = (): Gallery => ({ version: 0, current: "", ids: [], fits: {} });
interface Change { next: Gallery; photo?: Photo; remove?: string }
export interface GalleryStore {
  list(): Promise<Gallery>;
  read(id: string, small: boolean): Promise<string>;
  save(change: Change): Promise<void>;
}

interface Host extends Window {
  __GHRAH_WALLPAPER__?: number;
  __TAURI_INTERNALS__?: { invoke(command: string, args: unknown): Promise<unknown> };
}

function nativeStore(host: Host): GalleryStore {
  async function invoke<T>(request: object): Promise<T> {
    if (host.__GHRAH_WALLPAPER__ !== 1 || !host.__TAURI_INTERNALS__) throw Error("unsupported");
    return await host.__TAURI_INTERNALS__.invoke("desktop_wallpaper", { request }) as T;
  }
  return {
    list: () => invoke({ action: "list" }),
    read: (id, small) => invoke({ action: "read", id, small }),
    save: change => invoke({ action: "save", ...change }),
  };
}

function browserStore(): GalleryStore {
  function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("observer:wallpapers:v1:anon", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("gallery");
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => reject(Error("storage"));
    });
  }
  async function get(key: string) {
    const db = await open();
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const read = db.transaction("gallery").objectStore("gallery").get(key);
        read.onerror = () => reject(read.error);
        read.onsuccess = () => resolve(read.result);
      });
    } finally { db.close(); }
  }
  return {
    async list() { return (await get("index") ?? emptyGallery()) as Gallery; },
    async read(id, small) {
      const result = await get((small ? "thumb:" : "full:") + id);
      if (typeof result !== "string") throw Error("read");
      return result;
    },
    async save({ next, photo, remove }) {
      const db = await open();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("gallery", "readwrite");
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error ?? Error("stale"));
          const store = tx.objectStore("gallery");
          const current = store.get("index");
          current.onsuccess = () => {
            if ((current.result?.version ?? 0) + 1 !== next.version) return tx.abort();
            if (photo) {
              store.add(photo.full, "full:" + photo.id);
              store.add(photo.thumb, "thumb:" + photo.id);
            }
            if (remove) {
              store.delete("full:" + remove);
              store.delete("thumb:" + remove);
            }
            store.put(next, "index");
          };
        });
      } finally { db.close(); }
    },
  };
}

export function galleryStore(native: boolean): GalleryStore {
  return native ? nativeStore(window) : browserStore();
}
