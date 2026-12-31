import type { PropType } from "vue";
import { computed, defineComponent, Fragment, h, onUnmounted, reactive, Teleport, watch } from "vue";
import type { DesktopAuthController } from "../desktop-auth.ts";
import { DesktopUserMenu } from "../desktop-bar.ts";
import { createHost } from "../host.ts";
import { useViews } from "../views.ts";
import { useControls } from "./controls.ts";
import { useEntries, type Entry } from "./entries.ts";
import { application } from "./frame.ts";
import { language, t } from "./locale.ts";
import type { PreferenceStore } from "./desktop-prefs.ts";
import { usePreferences } from "./preferences.ts";
import { directoryPicker, textFiles } from "./files.ts";
import type { MountHost } from "../view-host.ts";
import { useLoans } from "./loans.ts";
import type { ObserverOffer } from "../host-contract.ts";
import { activeNodes, preferences } from "./protocol.ts";
import { waiting } from "./native.ts";
import { useSession } from "./session.ts";
import { useDesktopTakeover } from "./takeover.ts";
import { geometry, useWindows } from "./windows.ts";
import { useRecovery } from "./recovery.ts";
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
  takeover: ReturnType<typeof useDesktopTakeover>,
  selected: Map<string, string>,
  labels: Map<string, string>,
  recovery: ReturnType<typeof useRecovery>,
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
      const containingWindow = () => session.snapshot.value?.windows.find(win =>
        win.tabs.some(tab => tab.id === props.contentId));
      const rootProps = recovery.props(props.contentId);
      const grant = session.snapshot.value!.applications.get(props.entry)!;
      const initialNode = session.snapshot.value?.nodes.find(n => n.publication === props.entry);
      const desktop = takeover.createBridge(props.entry, props.contentId, initialNode?.component === "subject");
      const pick = grant.directoryPicker && directoryPicker(window);
      const mayPick = () => session.writable.value &&
        session.snapshot.value?.applications.get(props.entry)?.directoryPicker;
      const host = Object.freeze<MountHost>({
        ...base,
        desktop,
        contentId: props.contentId,
        get borrowed() {
          return session.snapshot.value?.windows.some(win => win.guest?.surface === props.contentId);
        },
        setTabLabel: grant.tabs ? name => {
          if (name) labels.set(props.contentId, name);
          else labels.delete(props.contentId);
        } : undefined,
        pickDirectory: pick ? async () => {
          if (!mayPick()) throw new Error("当前连接无法选择目录");
          const path = await pick();
          return mayPick() ? path : undefined;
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
        return node ? views.render(node, undefined, host, rootProps) : null;
      };
    },
  });
}

function useDesktop(store: PreferenceStore, auth?: DesktopAuthController) {
  const session: Session = useSession(
    () => recovery.allow() && window.confirm(t.restart),
    (code) => {
      if (code === 4423) auth?.onLocked();
      else if (code === 4401) auth?.onUnauthorized();
    },
  );
  const apps = computed(() => session.snapshot.value?.apps ?? []);
  const windows = computed(() => session.snapshot.value?.windows ?? []);
  const wm = useWindows(windows);
  const recovery = useRecovery(session, wm);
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
  const settings = usePreferences(store, () => session.status.value === "connected", wm.stage);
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
      if (!recovery.allow(item.app.contents.map(tab => tab.id))) return;
      const confirmation = !item.app.native ? t.confirmExit : item.node ? t.requestExit : t.discard;
      if (window.confirm(confirmation(item.title))) {
        session.send({ action: "exit", target: item.app.id });
      }
    },
  }, () => settings.autoHide.value && !!wm.front.value, () => {
    const front = wm.front.value && wm.lookup(wm.front.value);
    if (front) wm.focus(front);
  }, settings);
  return { session, wm, entries, controls, selected, windows, settings, recovery, open };
}

export const Desktop = defineComponent({
  props: { auth: Object as PropType<DesktopAuthController>, preferences: { type: Object as PropType<PreferenceStore>, required: true } },
  setup(props) {
    const auth = props.auth;
    const { session, wm, entries, controls, selected, windows, settings, recovery, open } = useDesktop(props.preferences, auth);
    const loans = useLoans(session);
    const takeover = useDesktopTakeover({
      session, wm, entries, loans, selected,
      openAssistant: () => {
        const subject = entries.value.find(item => item.node?.component === "subject");
        if (subject) open(subject);
      },
    });
    const releases = settings.createControls().map(ctrl => takeover.registerControl(preferences, ctrl));
    onUnmounted(() => {
      takeover.stopTakeover();
      for (const release of releases) release();
    });
    watch(() => session.status.value, status => {
      if (status === "connected") void takeover.loadAudit();
    }, { immediate: true });
    const labels = reactive(new Map<string, string>());
    const Content = useContent(session, loans, takeover, selected, labels, recovery, auth);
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
      return h("main", {
        lang: language, class: ["obs-desktop", { compact: settings.compact.value, "auto-hide": settings.autoHide.value }],
        onContextmenu: controls.contextMenu,
        onPointermoveCapture: controls.move, onPointerleave: controls.leave, onPointercancel: controls.leave,
      }, [
        settings.background.value,
        controls.bar(list, active, connected, userMenu),
        h("div", { class: "obs-stage", ref: wm.stage }, [
          wm.preview.value && h("div", { class: "obs-snap-preview", "aria-hidden": true,
            style: geometry(wm.preview.value) }),
          settings.shortcuts.value && h("nav", { class: "obs-shortcuts", ref: settings.widgetArea.shortcuts, "aria-label": t.shortcuts },
            list.map(controls.shortcut)),
          settings.widgets(),
          h("div", { id: "obs-parked", hidden: true, inert: true }),
          // 先更新所有窗口目标，再移动独立内容。移入新窗和归还时复用同一份组件状态。
          h(Fragment, windows.value.map(win =>
            application(byEntry.get(win.entry)!, win, wm, selected, session.send, session.writable.value,
              !win.single && session.snapshot.value?.hosts.includes(win.entry)
                && (win.guest || session.snapshot.value.lenders.some(key => key !== win.entry))
                ? loans.toolbar(win, list) : null, labels))),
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
        h("div", { class: "obs-shelf", ref: settings.widgetArea.shelf }, [
          controls.dock(list, wm.front.value), controls.launcher(list),
        ]),
        controls.menu(list, wm.front.value),
        statusMessage(session) ?? recovery.notice(),
        controls.topMenu(list), controls.borders(),
      ]);
    };
  },
});
