import type {
  ObserverConnection, ObserverDesktopBridge, ObserverDesktopTakeover,
  ObserverHost, ObserverSession, ObserverTextFiles,
} from "./host-contract.ts";

/** 仅在视图内部使用，不把创建文件会话的工厂交给构件。 */
export interface MountHost extends ObserverHost {
  openFiles?(lifetime: AbortSignal): ObserverTextFiles;
}

/** 发布撤回时同步解除订阅和借用。已派发写入的业务结果仍由服务判定。 */
export function viewHost(base: MountHost, root = true) {
  const cleanup = new Set<() => void>();
  const controller = new AbortController();
  const lifetime = controller.signal;

  function track(release: () => void) {
    if (lifetime.aborted) release();
    else cleanup.add(release);
    return () => { if (cleanup.delete(release)) release(); };
  }

  const connection = Object.freeze<ObserverConnection>({
    url: base.connection.url,
    connect() { if (!lifetime.aborted) base.connection.connect(); },
    disconnect() { if (!lifetime.aborted) base.connection.disconnect(); },
    subscribe(listener) {
      if (lifetime.aborted) return () => {};
      return track(base.connection.subscribe(state => {
        if (!lifetime.aborted) return listener(state);
      }));
    },
  });
  // 提供方由壳在挂载时传入。子构件不继承根应用的账号或桌面能力。
  const account = root && base.session;
  const session = account && Object.freeze<ObserverSession>({
    get enabled() { return !lifetime.aborted && account.enabled; },
    get user() { return this.enabled ? account.user : null; },
    subscribe(listener) {
      if (lifetime.aborted) return () => {};
      return track(account.subscribe(user => {
        if (!lifetime.aborted) listener(account.enabled ? user : null);
      }));
    },
    async lookupUser(username) {
      if (lifetime.aborted || !account.enabled) return null;
      const user = await account.lookupUser(username);
      return !lifetime.aborted && account.enabled ? user : null;
    },
  });
  const bridge = root && base.desktop;
  const rawTakeover = bridge && bridge.takeover;
  const takeover = rawTakeover && Object.freeze<ObserverDesktopTakeover>({
    get isRunning() { return !lifetime.aborted && rawTakeover.isRunning; },
    get runningPlanId() { return lifetime.aborted ? null : rawTakeover.runningPlanId; },
    inspect: () => lifetime.aborted
      ? { desktopId: "", frontWindow: null, availableApps: [], windows: [], appStates: {}, capabilities: {} }
      : rawTakeover.inspect(),
    shouldAttachContext: (text, options) => !lifetime.aborted && rawTakeover.shouldAttachContext(text, options),
    buildContextPreamble: () => lifetime.aborted ? "" : rawTakeover.buildContextPreamble(),
    parseReply: (replyText, prefix) => lifetime.aborted
      ? { prose: replyText, plan: null, parseError: null }
      : rawTakeover.parseReply(replyText, prefix),
    humanizeStep: (step) => rawTakeover.humanizeStep(step),
    ensurePlanState: (plan, turnId) => rawTakeover.ensurePlanState(plan, turnId),
    runPlan: async (plan, turnId, onlyIndex) => lifetime.aborted
      ? rawTakeover.ensurePlanState(plan, turnId)
      : rawTakeover.runPlan(plan, turnId, onlyIndex),
    rejectPlan: async (plan, turnId) => { if (!lifetime.aborted) await rawTakeover.rejectPlan(plan, turnId); },
    undoPlan: async (planId) => { if (!lifetime.aborted) await rawTakeover.undoPlan(planId); },
    canUndo: (planId) => !lifetime.aborted && rawTakeover.canUndo(planId),
    stop() { if (!lifetime.aborted) rawTakeover.stop(); },
    loadAudit: async () => { if (!lifetime.aborted) await rawTakeover.loadAudit(); },
    subscribe(listener) {
      if (lifetime.aborted) return () => {};
      return track(rawTakeover.subscribe(() => { if (!lifetime.aborted) listener(); }));
    },
  });
  const desktop = bridge && Object.freeze<ObserverDesktopBridge>({
    registerApp(control) {
      if (lifetime.aborted) return () => {};
      let live = true;
      const release = bridge.registerApp({
        appId: control.appId, title: control.title, actions: control.actions,
        ...(control.keywords ? { keywords: control.keywords } : {}),
        getState: () => live && !lifetime.aborted ? control.getState() : {},
        invoke: (action, args) => live && !lifetime.aborted
          ? control.invoke(action, args) : { ok: false, summary: "应用已撤回" },
      });
      return track(() => { live = false; release(); });
    },
    sendContext(item) { if (!lifetime.aborted) bridge.sendContext(item); },
    openAssistant() { if (!lifetime.aborted) bridge.openAssistant(); },
    ...(takeover ? { takeover } : {}),
  });
  const host = Object.freeze<ObserverHost>({
    ...(session && { session }),
    ...(desktop && { desktop }),
    connection,
    contentId: base.contentId,
    pickDirectory: root && base.pickDirectory ? async () => {
      if (lifetime.aborted) return;
      const path = await base.pickDirectory!();
      return lifetime.aborted ? undefined : path;
    } : undefined,
    files: root ? base.openFiles?.(lifetime) : undefined,
    setTabLabel: root && base.setTabLabel
      ? name => { if (!lifetime.aborted) base.setTabLabel!(name); } : undefined,
    get borrowed() { return !lifetime.aborted && base.borrowed; },
    get hosting() { return root && !lifetime.aborted && base.hosting; },
    get quote() {
      const accept = root && !lifetime.aborted && base.quote;
      return accept ? (text: string) => !lifetime.aborted && accept(text) : undefined;
    },
    offer: base.offer && (value => lifetime.aborted ? () => {} : track(base.offer!(value))),
    request(path, method, options) {
      if (options?.signal) return base.request(path, method, {
        ...options, signal: AbortSignal.any([options.signal, lifetime]),
      });
      return base.request(path, method, options);
    },
    upload(path, file, options) {
      return base.upload(path, file, { ...options,
        signal: options?.signal ? AbortSignal.any([options.signal, lifetime]) : lifetime,
      });
    },
  });
  function dispose() {
    if (lifetime.aborted) return;
    if (root) base.setTabLabel?.();
    for (const release of cleanup) release();
    cleanup.clear();
    controller.abort();
  }
  return { host, dispose };
}
