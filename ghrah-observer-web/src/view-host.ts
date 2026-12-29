import type {
  ObserverConnection, ObserverDesktopAppControl, ObserverDesktopContextItem,
  ObserverHost, ObserverTextFiles, ObserverUser,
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
  const session = base.session && Object.freeze({
    get enabled() { return base.session!.enabled; },
    get user() { return base.session!.user; },
    subscribe(listener: (user: ObserverUser | null) => void) {
      if (lifetime.aborted) return () => {};
      return track(base.session!.subscribe(user => {
        if (!lifetime.aborted) listener(user);
      }));
    },
    lookupUser(username: string) { return base.session!.lookupUser(username); },
  });
  const desktop = base.desktop && Object.freeze({
    registerApp(control: ObserverDesktopAppControl) {
      if (lifetime.aborted) return () => {};
      return track(base.desktop!.registerApp(control));
    },
    sendContext(item: ObserverDesktopContextItem) {
      if (!lifetime.aborted) base.desktop!.sendContext(item);
    },
    openAssistant() {
      if (!lifetime.aborted) base.desktop!.openAssistant();
    },
  });
  const host = Object.freeze<ObserverHost>({
    connection,
    ...(session ? { session } : {}),
    ...(desktop ? { desktop } : {}),
    contentId: base.contentId,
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
