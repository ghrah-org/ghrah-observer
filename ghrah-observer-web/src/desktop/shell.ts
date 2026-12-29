import type { PropType } from "vue";
import { computed, defineComponent, Fragment, h, onMounted, onUnmounted, reactive, ref, Teleport, watch } from "vue";
import type { DesktopAuthController } from "../desktop-auth.ts";
import { DesktopUserMenu } from "../desktop-bar.ts";
import {
  type DesktopColorMode, type DesktopTextScale, type DesktopWallpaper,
  applyDesktopPreferences, readDesktopPreferences, sceneToWallpaper, wallpaperToScene,
} from "../desktop-theme.ts";
import { createHost } from "../host.ts";
import { useViews } from "../views.ts";
import { icon } from "./art.ts";
import { DesktopAssistant } from "./assistant-panel.ts";
import { useControls } from "./controls.ts";
import { useEntries, type Entry } from "./entries.ts";
import { application } from "./frame.ts";
import { language, t } from "./locale.ts";
import { usePreferences } from "./preferences.ts";
import { textFiles } from "./files.ts";
import type { MountHost } from "../view-host.ts";
import { useLoans } from "./loans.ts";
import type { ObserverJson, ObserverOffer } from "../host-contract.ts";
import { activeNodes, preferences } from "./protocol.ts";
import { waiting } from "./native.ts";
import { useSession } from "./session.ts";
import { type DesktopTakeover, useDesktopTakeover } from "./takeover.ts";
import { useWindows } from "./windows.ts";
import { useTabs } from "./tabs.ts";

type Session = ReturnType<typeof useSession>;

function statusMessage(session: Session) {
  const status = session.status.value;
  const notice = session.notice.value;
  if (status === "connected" && !notice) return null;
  const text = notice ? t[notice.action] + " · " + t[notice.error]
    : status === "connecting" ? t.connecting : status === "invalid" ? t.invalid : t.disconnected;
  return h("div", { class: "obs-notice", role: "status" }, [
    status === "invalid" && notice ? t.protocolError + " · " + text : text,
    status === "connected" && h("button", { onClick: session.dismiss }, t.dismiss),
    status !== "connected" && status !== "connecting" && h("button", { onClick: session.connect }, t.newDesktop),
  ]);
}

function useContent(
  session: Session,
  loans: ReturnType<typeof useLoans>,
  selected: Map<string, string>,
  labels: Map<string, string>,
  takeover: DesktopTakeover,
  auth?: DesktopAuthController,
) {
  const base = createHost(session.api, auth ? {
    session: auth.session,
    onUnauthorized: auth.onUnauthorized,
    onLocked: auth.onLocked,
  } : {});
  const views = useViews(base, t);
  watch(session.snapshot, snapshot => views.update(snapshot ? activeNodes(snapshot) : [], snapshot?.desktop,
    new Set(snapshot?.apps.flatMap(app => app.contents.map(content => content.id)))),
    { immediate: true, flush: "sync" });
  // 移动外框或更新时钟时，应用的渲染依赖保持独立。
  return defineComponent({
    props: {
      entry: { type: String, required: true },
      contentId: { type: String, required: true },
    },
    setup(props) {
      const desktopBridge = takeover.createBridge(props.entry, props.contentId);
      const containingWindow = () => session.snapshot.value?.windows.find(win =>
        win.tabs.some(tab => tab.id === props.contentId));
      const grant = session.snapshot.value!.applications.get(props.entry)!;
      const host = Object.freeze<MountHost>({
        ...base,
        contentId: props.contentId,
        desktop: desktopBridge,
        get borrowed() {
          return session.snapshot.value?.windows.some(win => win.guest?.surface === props.contentId);
        },
        setTabLabel: grant.tabs ? name => {
          if (name) labels.set(props.contentId, name);
          else labels.delete(props.contentId);
        } : undefined,
        openFiles: grant.files ? lifetime => textFiles(window, lifetime) : undefined,
        get hosting() { return !!containingWindow()?.guest; },
        get quote() {
          const win = containingWindow();
          if (!win?.guest || !session.writable.value) return undefined;
          return loans.quote(win.guest, props.contentId, () => selected.get(win.id));
        },
        offer: session.snapshot.value!.lenders.includes(props.entry)
          ? (value: ObserverOffer) => loans.offer(props.contentId, value) : undefined,
      });
      return () => {
        const node = session.snapshot.value?.nodes.find(n => n.publication === props.entry);
        return node ? views.render(node, undefined, host) : null;
      };
    },
  });
}

function useDesktop(auth?: DesktopAuthController) {
  const session = useSession(
    () => window.confirm(t.restart),
    (code) => {
      if (code === 4423) auth?.onLocked();
      else if (code === 4401) auth?.onUnauthorized();
    },
  );
  const apps = computed(() => session.snapshot.value?.apps ?? []);
  const windows = computed(() => session.snapshot.value?.windows ?? []);
  const wm = useWindows(windows);
  const selected = useTabs(apps);
  const entries = useEntries(() => session.snapshot.value, wm.lookup);
  function open(item: Entry) {
    if (item.frame) {
      wm.raise(item.frame.id);
      wm.focus(item.frame);
    } else if (item.app) {
      if (!item.app.native) session.send({ action: "show", target: item.app.id });
    } else session.send({ action: "launch", target: item.key });
  }
  const controls = useControls({
    open,
    canExit: item => session.writable.value && !waiting(item.app?.session?.exit),
    disabled: item => !item.frame && (!!item.app?.native || !session.writable.value),
    toggle(item) {
      if (item.frame && wm.front.value === item.frame.id) wm.minimize(item.frame.id);
      else open(item);
    },
    exit(item) {
      if (!item.app || !session.writable.value) return;
      const confirmation = !item.app.native ? t.confirmExit : item.node ? t.requestExit : t.discard;
      if (window.confirm(confirmation(item.title))) {
        session.send({ action: "exit", target: item.app.id });
      }
    },
  });
  return { session, wm, entries, controls, selected, windows };
}

export const Desktop = defineComponent({
  props: {
    auth: Object as PropType<DesktopAuthController>,
  },
  setup(props) {
    const auth = props.auth;
    const { session, wm, entries, controls, selected, windows } = useDesktop(auth);
    const initialPrefs = auth?.user.value ? readDesktopPreferences(auth.user.value) : null;
    const settings = usePreferences(
      auth?.user.value?.user_id, controls.unpinned,
      initialPrefs ? wallpaperToScene(initialPrefs.wallpaper) : 0,
      (nextScene) => {
        if (nextScene >= 3 || !auth?.enabled.value || !auth.user.value) return;
        const current = readDesktopPreferences(auth.user.value);
        const wallpaper = sceneToWallpaper(nextScene);
        if (wallpaper !== current.wallpaper) {
          void auth.saveProfile(auth.user.value.display_name, { ...current, wallpaper }).catch(() => {});
        }
      },
    );
    if (auth) {
      watch(() => auth.user.value && readDesktopPreferences(auth.user.value).wallpaper, (wallpaper) => {
        if (wallpaper) settings.setScene(wallpaperToScene(wallpaper));
      });
    }
    const loans = useLoans(session);
    const labels = reactive(new Map<string, string>());
    const assistantOpen = ref(false);
    const takeover = useDesktopTakeover({
      session,
      wm,
      entries,
      loans,
      selected,
      openAssistant: () => { assistantOpen.value = true; },
    });

    const unregisterPrefs = takeover.registerControl(preferences, {
      appId: "preferences",
      title: t.settings,
      getState() {
        const prefs = auth?.user.value ? readDesktopPreferences(auth.user.value) : null;
        return {
          wallpaper: settings.scene.value < 3 ? sceneToWallpaper(settings.scene.value) : ["aurora", "dunes", "tide"][settings.scene.value - 3]!,
          compact_dock: settings.compact.value,
          show_shortcuts: settings.shortcuts.value,
          color_mode: prefs?.mode ?? "system",
          text_scale: prefs?.text_scale ?? 100,
        };
      },
      actions: [
        {
          name: "set_wallpaper",
          title: "切换桌面壁纸",
          description: "切换桌面背景与锁屏山湖壁纸（dawn 晨雾 / dusk 暮霞 / night 月夜）",
          risk: "write",
          parameters: { wallpaper: "dawn | dusk | night" },
        },
        {
          name: "set_layout",
          title: "调整桌面布局选项",
          description: "开关紧凑 Dock 或桌面快捷方式图标",
          risk: "write",
          parameters: { compact_dock: "可选布尔值", show_shortcuts: "可选布尔值" },
        },
        {
          name: "set_theme",
          title: "切换明暗模式与字号",
          description: "切换系统明暗主题（system / light / dark）与界面字号（90 / 100 / 110 / 125）",
          risk: "write",
          parameters: { mode: "system | light | dark", text_scale: "90 | 100 | 110 | 125" },
        },
      ],
      async invoke(action, args: Readonly<Record<string, ObserverJson>>) {
        if (action === "set_wallpaper") {
          const wp = args.wallpaper;
          if (wp !== "dawn" && wp !== "dusk" && wp !== "night") {
            return { ok: false, summary: "wallpaper 须为 dawn、dusk 或 night。" };
          }
          const prevScene = settings.scene.value;
          settings.setScene(wallpaperToScene(wp as DesktopWallpaper), true);
          return {
            ok: true,
            summary: `已将桌面壁纸切换为「${wp}」`,
            undo: () => settings.setScene(prevScene, true),
          };
        }
        if (action === "set_layout") {
          const prevCompact = settings.compact.value;
          const prevShortcuts = settings.shortcuts.value;
          if (typeof args.compact_dock === "boolean") settings.setCompact(args.compact_dock);
          if (typeof args.show_shortcuts === "boolean") settings.setShortcuts(args.show_shortcuts);
          return {
            ok: true,
            summary: "已更新桌面布局选项",
            undo: () => {
              settings.setCompact(prevCompact);
              settings.setShortcuts(prevShortcuts);
            },
          };
        }
        if (action === "set_theme") {
          const current = readDesktopPreferences(auth?.user.value ?? null);
          const nextMode = args.mode === "system" || args.mode === "light" || args.mode === "dark"
            ? args.mode as DesktopColorMode : current.mode;
          const nextScale = args.text_scale === 90 || args.text_scale === 100
            || args.text_scale === 110 || args.text_scale === 125
            ? args.text_scale as DesktopTextScale : current.text_scale;
          const nextPrefs = { ...current, mode: nextMode, text_scale: nextScale };
          if (auth?.enabled.value && auth.user.value) {
            await auth.saveProfile(auth.user.value.display_name, nextPrefs);
          } else {
            applyDesktopPreferences(nextPrefs);
          }
          return {
            ok: true,
            summary: `已更新外观主题（模式：${nextMode}，字号：${nextScale}%）`,
            undo: async () => {
              if (auth?.enabled.value && auth.user.value) {
                await auth.saveProfile(auth.user.value.display_name, current);
              } else {
                applyDesktopPreferences(current);
              }
            },
          };
        }
        return { ok: false, summary: `桌面设置不支持动作：${action}` };
      },
    });

    function onGlobalKeydown(event: KeyboardEvent) {
      if (!event.isComposing && !event.repeat && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        assistantOpen.value = !assistantOpen.value;
      }
    }
    onMounted(() => { document.addEventListener("keydown", onGlobalKeydown); });
    onUnmounted(() => {
      document.removeEventListener("keydown", onGlobalKeydown);
      unregisterPrefs();
    });

    const Content = useContent(session, loans, selected, labels, takeover, auth);
    return () => {
      const list = entries.value;
      const byEntry = new Map(list.map(item => [item.key, item]));
      const active = list.find(item => item.frame && item.frame.id === wm.front.value);
      const connected = session.status.value === "connected";
      const userMenu = auth?.enabled.value && auth.user.value
        ? h(DesktopUserMenu, {
          user: auth.user.value,
          onLock: auth.lock,
          onLogout: auth.logout,
          onSaveProfile: auth.saveProfile,
          onChangePassword: auth.changePassword,
        })
        : null;
      const assistantControl = h("button", {
        type: "button",
        class: ["obs-bar-assistant", assistantOpen.value && "is-open", takeover.isRunning.value && "is-running"],
        "aria-label": "打开九夏",
        title: "九夏 · ⌘ / Ctrl + K",
        "aria-pressed": assistantOpen.value,
        onClick: () => { assistantOpen.value = !assistantOpen.value; },
      }, [
        icon("spark"),
        takeover.isRunning.value ? "九夏执行中" : "九夏",
      ]);
      return h("main", {
        lang: language,
        class: ["obs-desktop", { compact: settings.compact.value, "has-assistant": assistantOpen.value }],
      }, [
        settings.background.value,
        controls.bar(list, active?.title ?? t.desktop, connected, userMenu, assistantControl),
        h("div", { class: "obs-workspace" }, [
          h("div", { class: "obs-stage", ref: wm.stage }, [
            settings.shortcuts.value && h("nav", { class: "obs-shortcuts", "aria-label": t.shortcuts },
              list.map(controls.shortcut)),
            settings.widgets(),
            wm.preview.value && h("div", {
              class: "obs-snap-preview", "aria-hidden": true,
              style: Object.fromEntries(Object.entries(wm.preview.value).map(([key, value]) => [key, value + "px"])),
            }),
            h("div", { id: "obs-parked", hidden: true, inert: true }),
            // 先更新所有窗口目标，再移动独立内容。移入新窗和归还时复用同一份组件状态。
            h(Fragment, windows.value.map(win =>
              application(byEntry.get(win.entry)!, win, wm, selected, session.send, session.writable.value,
                !win.single && session.snapshot.value?.hosts.includes(win.entry)
                  && (win.guest || session.snapshot.value.lenders.some(key => key !== win.entry))
                  ? loans.toolbar(win) : null,
                labels,
                takeover.activeTargetWindowId.value === win.id))),
            h(Fragment, list.flatMap(item => item.app?.contents.map(tab => {
              const parent = tab.source?.parent;
              const unavailable = !!tab.loan && !loans.recipient(tab.loan);
              const hidden = tab.loan ? unavailable : !parent || selected.get(parent) !== tab.id;
              const to = tab.loan ? "#obs-guest-" + tab.loan.destination.parent
                : parent ? "#obs-slot-" + parent : "#obs-parked";
              const view = item.node ? h(Content, { entry: item.key, contentId: tab.id })
                : settings.render();
              return h(Teleport, { key: tab.id, to }, [
                unavailable && h("p", { class: "obs-empty", role: "status" }, t.withdrawn),
                h("div", { class: "obs-view", "data-content": tab.id, hidden, inert: hidden },
                  [view]),
              ]);
            }) ?? [])),
          ]),
          h(DesktopAssistant, {
            open: assistantOpen.value,
            takeover,
            auth,
            onClose: () => { assistantOpen.value = false; },
          }),
        ]),
        controls.dock(list, wm.front.value),
        controls.launcher(list),
        statusMessage(session),
      ]);
    };
  },
});
