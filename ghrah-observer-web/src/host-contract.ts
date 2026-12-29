/** 构建时的宿主接口版本，不代表本次挂载已获得可选能力。 */
export type ObserverHostVersion = 1;

/** 随服务发布声明交给组合方的桌面要求。未获准的必需能力会阻止启动。 */
export type ObserverCapability = "tabs" | "offer" | "quote" | "textFiles";

export interface ObserverApplication {
  readonly title: string;
  readonly minimumHost: ObserverHostVersion;
  readonly required?: readonly ObserverCapability[];
  readonly optional?: readonly ObserverCapability[];
}

/** Observer 向动态构件提供的范围有限的浏览器宿主接口。 */
export type ObserverJson =
  | null
  | boolean
  | number
  | string
  | readonly ObserverJson[]
  | { readonly [key: string]: ObserverJson };

export interface ObserverRequestOptions {
  readonly body?: ObserverJson;
  readonly signal?: AbortSignal;
}

export interface ObserverUser {
  readonly user_id: string;
  readonly username: string;
  readonly display_name: string;
  readonly is_admin: boolean;
  readonly preferences: Readonly<Record<string, ObserverJson>>;
}

export interface ObserverUserSummary {
  readonly user_id: string;
  readonly username: string;
  readonly display_name: string;
}

/** 桌面外壳向业务应用提供的只读会话上下文（认证与账号管理由桌面层独占）。 */
export interface ObserverSession {
  readonly enabled: boolean;
  readonly user: ObserverUser | null;
  subscribe(listener: (user: ObserverUser | null) => void): () => void;
  lookupUser(username: string): Promise<ObserverUserSummary | null>;
}

/** 当前内容主动提供的本地接收端，只能追加用户选中的文本。 */
export interface ObserverOffer {
  readonly title: string;
  appendQuote(text: string): boolean;
}

/** 业务应用向桌面 Agent 接管总线声明的单个可控动作规范。 */
export interface ObserverDesktopActionSpec {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly risk: "read" | "write" | "destructive";
  readonly parameters?: Readonly<Record<string, string>>;
}

/** 业务应用执行桌面接管动作后的结构化回执，可附带撤销回调。 */
export interface ObserverDesktopActionResult {
  readonly ok: boolean;
  readonly summary: string;
  readonly data?: ObserverJson;
  readonly undo?: () => Promise<void> | void;
}

/** 业务应用挂载到桌面窗口后向通用接管总线注册的状态读取与控制契约。 */
export interface ObserverDesktopAppControl {
  readonly appId: string;
  readonly title: string;
  getState(): Readonly<Record<string, ObserverJson>>;
  readonly actions: readonly ObserverDesktopActionSpec[];
  invoke(
    action: string,
    args: Readonly<Record<string, ObserverJson>>,
  ): Promise<ObserverDesktopActionResult> | ObserverDesktopActionResult;
}

/** 任意桌面窗口向常驻 Subject Agent 助手发送的可预览上下文引用。 */
export interface ObserverDesktopContextItem {
  readonly sourceApp: string;
  readonly sourceTitle: string;
  readonly label: string;
  readonly text: string;
  readonly data?: ObserverJson;
}

/** Observer 桌面外壳向业务应用提供的通用桌面接管与跨窗上下文桥接接口。 */
export interface ObserverDesktopBridge {
  registerApp(control: ObserverDesktopAppControl): () => void;
  sendContext(item: ObserverDesktopContextItem): void;
  openAssistant(): void;
}

/** 只允许将原对象交回本次挂载。宿主内部保管原生令牌或浏览器句柄。 */
export interface ObserverDocument {
  readonly name: string;
  readonly raw: string;
  /** 表示可尝试原位保存。文件已更改或授权撤回时仍会失败。 */
  readonly writable: boolean;
}

export interface ObserverTextFiles {
  readonly mode: "native" | "browser" | "download";
  /** 打开时须传入用户从文件输入框选中的 File。 */
  readonly inputOnly: boolean;
  /** 没有另存选择器。未绑定可写句柄的文档只能下载副本。 */
  readonly copyOnly: boolean;
  open(source?: File): Promise<ObserverDocument | undefined>;
  save(current: ObserverDocument | undefined, raw: string, saveAs: boolean): Promise<ObserverDocument | undefined>;
  release(current?: ObserverDocument): void;
}

export interface ObserverHost {
  /** 仅当前根挂载获得。缺省表示没有相应许可。 */
  readonly files?: ObserverTextFiles;
  setTabLabel?(name?: string): void;
  /** 由桌面按当前挂载提供，组件卸载时须撤回本次接收端。 */
  readonly borrowed?: boolean;
  offer?(value: ObserverOffer): () => void;
  /** 仅在多窗口桌面壳中提供，供业务应用接入通用 Agent 桌面接管协议。 */
  readonly desktop?: ObserverDesktopBridge;
  /** 同一内容及其子树共享一个宿主。移动、保管与恢复不换宿主，普通页面无桌面内容标识。 */
  readonly contentId?: string;
  /** 当前内容的所在窗口是否接纳了一份外借 Room。 */
  readonly hosting?: boolean;
  /** 将宿主窗口内的当前选区交给所接纳的 Room 草稿。 */
  quote?(text: string): boolean;
  request(path: string, method?: "GET" | "POST", options?: ObserverRequestOptions): Promise<unknown>;
  upload(path: string, file: File, options?: ObserverUploadOptions): Promise<unknown>;
  readonly connection: ObserverConnection;
  readonly session?: ObserverSession;
}

export interface ObserverUploadOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (ratio: number) => void;
}

export type ObserverConnectionState = "connecting" | "connected" | "reconnecting" | "disconnected" | "invalid";

export interface ObserverConnection {
  readonly url: string;
  subscribe(listener: (state: ObserverConnectionState) => void): () => void;
  connect(): void;
  disconnect(): void;
}

export interface ObserverRequestError extends Error {
  readonly status?: number;
  readonly kind?: "http" | "transport" | "decode" | "aborted" | "validation";
  readonly stage?: "begin" | "append" | "finish";
  readonly code?: string;
  readonly effect?: string;
}

/** 设置页通过父插槽报告影响切页和关闭的状态。 */
export interface ObserverSettingsPageScope {
  setDirty(dirty: boolean): void;
  setPending(pending: boolean): void;
}
