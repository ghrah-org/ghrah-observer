/** 构建时的宿主接口版本，不代表本次挂载已获得可选能力。 */
export type ObserverHostVersion = 1;

/** 随服务发布声明交给组合方的桌面要求。未获准的必需能力会阻止启动。 */
export type ObserverCapability = "tabs" | "offer" | "quote" | "textFiles" | "directoryPicker";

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

/** 单个动作参数的结构化类型约束，随应用自描述声明自动传递，无需在服务端硬编码。 */
export interface ObserverDesktopParamSpec {
  readonly type?: "string" | "boolean" | "number" | "string[]";
  readonly required?: boolean;
  readonly enum?: readonly string[];
  readonly description?: string;
}

/** 应用声明的动作与风险提示。注册动作不等于用户授权执行。 */
export interface ObserverDesktopActionSpec {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly risk: "read" | "write" | "destructive";
  readonly parameters?: Readonly<Record<string, string>>;
  readonly paramSpecs?: Readonly<Record<string, ObserverDesktopParamSpec>>;
  /** 为 true 时，大段文本正文通过回复正文 + content_ref=reply 传输，避免 JSON 转义问题。 */
  readonly contentRef?: boolean;
}

/** 应用执行后的回执，可附带撤销回调。 */
export interface ObserverDesktopActionResult {
  readonly ok: boolean;
  readonly summary: string;
  readonly data?: ObserverJson;
  readonly undo?: () => Promise<void> | void;
}

/** 由所在挂载注册的应用动作。宿主按实际来源校验身份、权限和目标。 */
export interface ObserverDesktopAppControl {
  readonly appId: string;
  readonly title: string;
  /** 可选业务触发关键词，辅助前端在普通聊天与桌面操作之间自动路由。 */
  readonly keywords?: readonly string[];
  getState(): Readonly<Record<string, ObserverJson>>;
  readonly actions: readonly ObserverDesktopActionSpec[];
  invoke(
    action: string,
    args: Readonly<Record<string, ObserverJson>>,
  ): Promise<ObserverDesktopActionResult> | ObserverDesktopActionResult;
}

/** 用户主动转交的草稿素材。来源字段仅供展示。 */
export interface ObserverDesktopContextItem {
  readonly sourceApp: string;
  readonly sourceTitle: string;
  readonly label: string;
  readonly text: string;
  readonly data?: ObserverJson;
}

/** 桌面实时巡检摘要，仅供宿主授权的助手构建按需上下文。 */
export interface ObserverDesktopWindowOverview {
  readonly windowId: string;
  readonly appId: string;
  readonly entry: string;
  readonly title: string;
  readonly minimized: boolean;
  readonly maximized: boolean;
  readonly front: boolean;
  readonly tabCount: number;
  readonly hasGuestLoan: boolean;
}

export interface ObserverDesktopAvailableApp {
  readonly appId: string;
  readonly entry: string;
  readonly title: string;
  readonly running: boolean;
  readonly windowCount: number;
  readonly native: boolean;
}

export interface ObserverDesktopInspection {
  readonly desktopId: string;
  readonly frontWindow: { readonly windowId: string; readonly appId: string; readonly title: string } | null;
  readonly availableApps: readonly ObserverDesktopAvailableApp[];
  readonly windows: readonly ObserverDesktopWindowOverview[];
  readonly appStates: Readonly<Record<string, Readonly<Record<string, ObserverJson>>>>;
  readonly capabilities: Readonly<Record<string, readonly ObserverDesktopActionSpec[]>>;
  readonly appTitles?: Readonly<Record<string, string>>;
  readonly appKeywords?: readonly string[];
}

export interface ObserverTakeoverStep {
  readonly target: string;
  readonly action: string;
  readonly args: Readonly<Record<string, ObserverJson>>;
  readonly reason: string;
}

export interface ObserverTakeoverPlan {
  readonly id: string;
  readonly summary: string;
  readonly continueAfter: boolean;
  readonly steps: readonly ObserverTakeoverStep[];
}

export interface ObserverStepExecution {
  readonly index: number;
  readonly target: string;
  readonly action: string;
  readonly args: Readonly<Record<string, ObserverJson>>;
  readonly reason: string;
  readonly risk: "read" | "write" | "destructive";
  readonly status: "pending" | "running" | "done" | "failed" | "skipped" | "undone";
  readonly summary: string;
  readonly data?: ObserverJson;
  readonly canUndo: boolean;
}

export interface ObserverPlanState {
  readonly planId: string;
  readonly turnId: string;
  readonly status: "pending" | "running" | "executed" | "partial" | "failed" | "rejected" | "undone";
  readonly summary: string;
  readonly steps: readonly ObserverStepExecution[];
}

export interface ObserverParsedDesktopReply {
  readonly prose: string;
  readonly plan: ObserverTakeoverPlan | null;
  readonly parseError: string | null;
}

/** 仅向桌面内受信任助手暴露的受控桌面执行桥，具体执行与审计仍留在 Observer 宿主。 */
export interface ObserverDesktopTakeover {
  readonly isRunning: boolean;
  readonly runningPlanId: string | null;
  inspect(): ObserverDesktopInspection;
  shouldAttachContext(text: string, options?: { readonly followup?: boolean }): boolean;
  buildContextPreamble(): string;
  parseReply(replyText: string, planKeyPrefix: string): ObserverParsedDesktopReply;
  humanizeStep(step: Pick<ObserverTakeoverStep, "target" | "action" | "reason">): {
    readonly appLabel: string;
    readonly actionLabel: string;
  };
  ensurePlanState(plan: ObserverTakeoverPlan, turnId: string): ObserverPlanState;
  runPlan(plan: ObserverTakeoverPlan, turnId: string, onlyIndex?: number): Promise<ObserverPlanState>;
  rejectPlan(plan: ObserverTakeoverPlan, turnId: string): Promise<void>;
  undoPlan(planId: string): Promise<void>;
  canUndo(planId: string): boolean;
  stop(): void;
  loadAudit(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

/** 只在桌面提供方就绪时交给获准的根应用。传递素材不触发发送。 */
export interface ObserverDesktopBridge {
  registerApp(control: ObserverDesktopAppControl): () => void;
  sendContext(item: ObserverDesktopContextItem): void;
  openAssistant(): void;
  readonly takeover?: ObserverDesktopTakeover;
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
  /** 仅在宿主具备对应提供方时出现，旧版或普通页面可以省略。 */
  readonly desktop?: ObserverDesktopBridge;
  readonly session?: ObserverSession;
  /** 仅当前根挂载获得。缺省表示没有相应许可。 */
  readonly files?: ObserverTextFiles;
  /** 在本机桌面选择目录，取消返回 undefined。路径本身不授予文件访问权限。 */
  pickDirectory?(): Promise<string | undefined>;
  setTabLabel?(name?: string): void;
  /** 由桌面按当前挂载提供，组件卸载时须撤回本次接收端。 */
  readonly borrowed?: boolean;
  offer?(value: ObserverOffer): () => void;
  /** 同一内容及其子树共享一个宿主。移动、保管与恢复不换宿主，普通页面无桌面内容标识。 */
  readonly contentId?: string;
  /** 当前内容的所在窗口是否接纳了一份外借 Room。 */
  readonly hosting?: boolean;
  /** 将宿主窗口内的当前选区交给所接纳的 Room 草稿。 */
  quote?(text: string): boolean;
  request(path: string, method?: "GET" | "POST", options?: ObserverRequestOptions): Promise<unknown>;
  upload(path: string, file: File, options?: ObserverUploadOptions): Promise<unknown>;
  readonly connection: ObserverConnection;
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
