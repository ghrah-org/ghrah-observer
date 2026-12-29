import type { ObserverUser } from "./host-contract.ts";

export type DesktopWallpaper = "dawn" | "dusk" | "night";
export type DesktopColorMode = "system" | "light" | "dark";
export type DesktopTextScale = 90 | 100 | 110 | 125;

export interface DesktopPreferences {
  readonly wallpaper: DesktopWallpaper;
  readonly mode: DesktopColorMode;
  readonly text_scale: DesktopTextScale;
}

export interface DesktopAccount {
  readonly username: string;
  readonly display_name: string;
  readonly is_admin: boolean;
}

export const desktopWallpapers: readonly {
  readonly id: DesktopWallpaper;
  readonly label: string;
  readonly scene: number;
}[] = [
  { id: "dawn", label: "晨曦", scene: 0 },
  { id: "dusk", label: "暮光", scene: 1 },
  { id: "night", label: "夜色", scene: 2 },
];

export function wallpaperToScene(wallpaper: DesktopWallpaper): number {
  return desktopWallpapers.find((item) => item.id === wallpaper)?.scene ?? 0;
}

export function sceneToWallpaper(scene: number): DesktopWallpaper {
  return desktopWallpapers.find((item) => item.scene === scene)?.id ?? "dawn";
}

export const desktopColorModes: readonly { readonly id: DesktopColorMode; readonly label: string }[] = [
  { id: "system", label: "跟随系统" },
  { id: "light", label: "浅色" },
  { id: "dark", label: "深色" },
];

export const desktopTextScales: readonly DesktopTextScale[] = [90, 100, 110, 125];

export const DEFAULT_DESKTOP_PREFS: DesktopPreferences = {
  wallpaper: "dawn",
  mode: "system",
  text_scale: 100,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readDesktopPreferences(user: ObserverUser | null): DesktopPreferences {
  const raw = user?.preferences.desktop;
  if (!isRecord(raw)) return DEFAULT_DESKTOP_PREFS;
  const wallpaper: DesktopWallpaper =
    raw.wallpaper === "dusk" || raw.wallpaper === "night" ? raw.wallpaper : "dawn";
  const mode: DesktopColorMode =
    raw.mode === "light" || raw.mode === "dark" ? raw.mode : "system";
  const text_scale: DesktopTextScale =
    raw.text_scale === 90 || raw.text_scale === 110 || raw.text_scale === 125 ? raw.text_scale : 100;
  return { wallpaper, mode, text_scale };
}

export function applyDesktopPreferences(prefs: DesktopPreferences | null): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!prefs || prefs.mode === "system") delete root.dataset.ghrahColorMode;
  else root.dataset.ghrahColorMode = prefs.mode;

  if (!prefs || prefs.text_scale === 100) {
    delete root.dataset.ghrahTextScale;
    root.style.removeProperty("--ghrah-text-scale");
  } else {
    root.dataset.ghrahTextScale = "";
    root.style.setProperty("--ghrah-text-scale", String(prefs.text_scale / 100));
  }
}

export function avatarGlyph(displayName: string): string {
  return Array.from(displayName.trim())[0]?.toLocaleUpperCase() || "九";
}
