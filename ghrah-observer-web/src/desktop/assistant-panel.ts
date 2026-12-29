import { computed, defineComponent, h, nextTick, onUnmounted, reactive, ref, shallowRef, watch, type PropType } from "vue";
import type { DesktopAuthController } from "../desktop-auth.ts";
import { useComposerMenu, useDictation } from "./assistant-tools.ts";
import { icon } from "./art.ts";
import { ActivityDots, ArtifactPreviewCard, NativeHumanInputCard, ToolCallsStrip, TurnAttachmentBadges, type LoadedTurnAttachment } from "./assistant-cards.ts";
import { MarkdownContent } from "./assistant-markdown.ts";
import {
  createSubjectAssistantClient,
  type SubjectAgentAbility,
  type SubjectAgentUsage,
  type SubjectApprovalAnswer,
  type SubjectAskAnswer,
  type SubjectAttachment,
  type SubjectCompactionStatus,
  type SubjectDiscovery,
  type SubjectHostFolderBrowse,
  type SubjectHostLocations,
  type SubjectRoomBinding,
  type SubjectTurn,
  type SubjectTurnStep,
  type SubjectWorkspaceConfig,
  type SubjectWorkspaceMount,
} from "./assistant-subject.ts";
import {
  buildMessageBlocks,
  computeContextPressure,
  EXTRA_ERROR_LABELS,
  extractBindingEndpoint,
  extractMentionTrigger,
  extractReasoningStages,
  formatTokenCount,
  humanizeCompactionState,
  matchesEndpointBinding,
  matchSlashCommands,
  mergeInheritedBranchTurns,
  parseSlashCommand,
  resolveTurnForkNodeId,
  summarizeConversationTitle,
  validateAttachmentFile,
} from "./assistant-session.ts";
import {
  buildActiveLocationRoots,
  defaultMountName,
  extractWrittenArtifactsFromSteps,
  filterMentionCandidates,
  formatBytes,
  HOST_LOCATION_NAME,
  IGNORED_MENTION_DIRS,
  isSameDirectory,
  mergeWorkspaceAbilities,
  resolveWorkspaceRelativePath,
  selectSafeHostPaths,
  summarizeBoundWorkspaceTools,
  toolDisplayName,
  type MentionCandidate,
  type VerifiedArtifact,
} from "./assistant-workspace.ts";
import type { DesktopTakeover } from "./takeover.ts";
import {
  buildDesktopContextPreamble, humanizeStep, parseTakeoverPlan, splitMessageContext, splitStreamingPreview,
  type MentionedFileContext, type TakeoverPlan, type WorkspacePromptContext,
} from "./takeover-protocol.ts";

const approvalOptions = [
  { id: "approve", title: "请求批准", detail: "每次操作桌面前，先向你展示计划并请求批准" },
  { id: "auto", title: "帮我批准", detail: "自动执行低风险操作，遇到覆盖、删除等风险时询问" },
  { id: "full", title: "完全访问权限", detail: "自动执行九夏已接入的桌面操作，包括覆盖和删除" },
] as const;
type Mode = typeof approvalOptions[number]["id"];

const ACTIVE = new Set(["pending", "processing", "pausing", "resume_queued"]);
const labels = {
  pending: "待确认", running: "执行中", executed: "已执行", partial: "部分完成",
  failed: "执行失败", rejected: "已拒绝", undone: "已撤销",
};
const modelErrors: Readonly<Record<string, string>> = {
  STALE_DELIVERY: "本轮状态已变化，请重新点击停止。",
  MODEL_UNAVAILABLE: "未能取得模型回复。请重试，或检查当前会话使用的模型。",
  MODEL_TIMEOUT: "等待模型回复超时，请稍后重试。",
  MODEL_RATE_LIMITED: "模型请求过于频繁，请稍后重试。",
  MODEL_ACCESS_DENIED: "模型服务拒绝了请求，请检查访问凭据和模型权限。",
  MODEL_CONFIGURATION_REQUIRED: "请先在 Subject 中配置可用模型。",
  MODEL_REQUEST_FAILED: "模型服务返回了错误，请检查模型名称和服务地址。",
  MODEL_INPUT_TOO_LARGE: "消息过长，请缩短提问或选区。",
};

function errorLabel(code: string) {
  if (Object.hasOwn(modelErrors, code)) return modelErrors[code]!;
  if (Object.hasOwn(EXTRA_ERROR_LABELS, code)) return EXTRA_ERROR_LABELS[code]!;
  return code.startsWith("MODEL_") ? "模型未能完成这次请求，请检查连接后重试。" : code;
}

interface DraftAttachment {
  readonly key: string;
  readonly filename: string;
  readonly size: number;
  readonly mime: string;
  previewUrl?: string;
  file?: File;
  transfer?: AbortController;
  attachment?: SubjectAttachment;
  progress: number;
  status: "uploading" | "ready" | "failed";
  error: string;
}

interface SessionSummary {
  title: string;
  turnCount: number;
  loaded: boolean;
}

interface MentionedWorkspaceFile {
  readonly key: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly relativePath: string;
  readonly fullPath: string;
  readonly size: number | null;
  excerpt?: string;
  truncated?: boolean;
  loading?: boolean;
}

interface QueuedMessage {
  readonly id: string;
  readonly text: string;
  readonly attachments: readonly SubjectAttachment[];
  readonly mentions: readonly MentionedWorkspaceFile[];
}

interface SendOptions {
  readonly interrupt?: boolean;
  readonly overrideText?: string;
  readonly overrideAttachments?: readonly SubjectAttachment[];
  readonly overrideMentions?: readonly MentionedWorkspaceFile[];
  readonly restoreToQueueOnError?: boolean;
}

function displayAction(text: string) {
  return text.replace(/对话 Room|\bRoom\b/g, "对话")
    .replace("side-by-side", "左右分屏").replace("focus-split", "主次分屏")
    .replace("按 grid 排布", "按网格排布").replace("按 cascade 排布", "层叠排布");
}

function isSupplementDelivery(turn: SubjectTurn): boolean {
  if (turn.position !== null && turn.position > 0) return true;
  return turn.purpose === "supplement"
    && !turn.reply
    && !turn.human_input
    && turn.tool_calls.length === 0
    && turn.state !== "paused";
}

function transcriptSignature(items: readonly SubjectTurn[]): string {
  return items.map((t) => [
    t.delivery_id,
    t.turn_id,
    t.state,
    t.purpose,
    t.position ?? "",
    t.tool_calls.map((c) => `${c.call_id}:${c.state}`).join(","),
    t.human_input?.request_id ?? "",
    t.reply?.message_id ?? "",
    t.preview ? `${t.preview.seq}:${t.preview.text.length}:${t.preview.reasoning.length}:${t.preview.tool_names.join(",")}` : "",
    t.error ?? "",
  ].join(":")).join("|");
}

function tool(name: Parameters<typeof icon>[0], title: string, onClick: () => void, pressed?: boolean) {
  return h("button", { type: "button", class: "jx-icon", title, "aria-label": title, "aria-pressed": pressed, onClick }, icon(name));
}

export const DesktopAssistant = defineComponent({
  props: {
    open: { type: Boolean, required: true },
    takeover: { type: Object as PropType<DesktopTakeover>, required: true },
    auth: Object as PropType<DesktopAuthController>,
    onClose: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    const desk = props.takeover;
    const lifetime = new AbortController();
    const client = createSubjectAssistantClient(props.auth, lifetime.signal);
    const input = ref<HTMLTextAreaElement>();
    const feed = ref<HTMLElement>();
    const expanded = ref(false);
    const { menu, popup, show, dismiss } = useComposerMenu();
    const modelButton = ref<HTMLElement>();
    const locationButton = ref<HTMLElement>();
    const projectButton = ref<HTMLElement>();
    const fileInput = ref<HTMLInputElement>();
    const stopping = ref(false);
    const turnActionBusy = ref(false);
    const creatingSession = ref(false);
    const draftNewSession = ref(false);
    const archivingRoomId = ref("");
    const historyOpen = ref(typeof window === "undefined" ? true : window.innerWidth >= 960);
    const recentCreatedIds = ref<string[]>([]);
    const dragging = ref(false);
    const slashIndex = ref(0);
    const slashDismissed = ref(false);
    const draftCaret = ref(0);
    const mentionIndex = ref(0);
    const mentionDismissed = ref(false);
    const mentionLoading = ref(false);
    const mentionFiles = shallowRef<MentionCandidate[]>([]);
    let mentionCacheKey = "";
    const mentionedFiles = shallowRef<MentionedWorkspaceFile[]>([]);
    function showModels() {
      if (modelButton.value) void show("model", modelButton.value);
    }
    const draft = ref("");
    const notice = ref("");
    const error = ref("");
    const mode = ref<Mode>("approve");
    const sending = ref(false);
    const info = shallowRef<SubjectDiscovery>({ bindings: [], endpoints: [] });
    const userScope = props.auth?.user.value?.user_id ?? "local";
    const modelKey = "jiuxia.model." + userScope;
    const roomKey = "jiuxia.room." + userScope;
    const locationKey = "jiuxia.location." + userScope;
    const shellKey = "jiuxia.shell." + userScope;
    const model = ref(localStorage.getItem(modelKey) ?? "");
    const selectedRoomId = ref(localStorage.getItem(roomKey) ?? "");
    const selectedLocationId = ref(localStorage.getItem(locationKey) ?? "computer");
    const shellEnabled = ref(localStorage.getItem(shellKey) === "1");
    const current = shallowRef<SubjectRoomBinding>();
    const turns = shallowRef<readonly SubjectTurn[]>([]);
    const humanInputEnabled = ref(true);
    const attachmentsEnabled = ref(true);
    const roomReadOnly = ref(false);
    const hostLocations = shallowRef<SubjectHostLocations>({ defaultPath: "", candidates: [], protectedRoots: [] });
    const workspaces = shallowRef<SubjectWorkspaceMount[]>([]);
    const workspaceRevision = ref(0);
    const workspaceConfig = shallowRef<SubjectWorkspaceConfig | null>(null);
    const agentAbilities = shallowRef<SubjectAgentAbility[]>([]);
    const workspaceBusy = ref(false);
    const workspaceError = ref("");
    const locationSearch = ref("");
    const projectModalOpen = ref(false);
    const projectDialogRef = ref<HTMLDialogElement>();
    const projectNameInputRef = ref<HTMLInputElement>();
    const projectNameDraft = ref("");
    const projectAutoName = ref("");
    const projectSelectedPath = ref("");
    const projectSelectedName = ref("");
    const pickingFolder = ref(false);
    const folderBrowserOpen = ref(false);
    const folderBrowserLoading = ref(false);
    const folderBrowser = shallowRef<SubjectHostFolderBrowse | null>(null);
    const compactionStatus = shallowRef<SubjectCompactionStatus | null>(null);
    const compactionLoading = ref(false);
    const compactionBusy = ref(false);
    const compactionError = ref("");
    let compactionTimer: number | undefined;
    const draftAttachments = shallowRef<DraftAttachment[]>([]);
    const attachmentError = ref("");
    const loadedAttachments = reactive(new Map<string, LoadedTurnAttachment>());
    const sessionSummaries = reactive(new Map<string, SessionSummary>());
    const historyObjectUrls = new Set<string>();
    const turnArtifacts = reactive(new Map<string, VerifiedArtifact[]>());
    const turnSteps = reactive(new Map<string, { loading: boolean; items: SubjectTurnStep[]; settled: boolean }>());
    const turnReasoningCache = reactive(new Map<string, string>());
    const expandedPlans = reactive(new Set<string>());
    const queuedMessages = ref<QueuedMessage[]>([]);
    const queueOpen = ref(true);
    let drainPausedByStop = false;
    const activeBranchId = ref("");
    const rawBranchTurns = shallowRef<readonly SubjectTurn[]>([]);
    const inheritedTurns = computed(() => mergeInheritedBranchTurns(rawBranchTurns.value, turns.value));
    const forkingTurnId = ref("");
    const copiedTurnId = ref("");
    let copyTurnTimer: number | undefined;
    const usageSummary = shallowRef<SubjectAgentUsage | null>(null);
    const usageLoading = ref(false);
    const dismissedPressureKey = ref("");
    const pinnedToBottom = ref(true);
    const showScrollBottom = ref(false);
    const syncedCompactionTurns = new Set<string>();
    const pendingWriteHints = new Map<string, { filePath: string; bytes: number }>();
    const desktop = computed(() => desk.inspectDesktop());
    const taskTurns = computed(() => turns.value.filter((t) => !isSupplementDelivery(t)));
    const last = computed(() => turns.value.at(-1));
    const lastTask = computed(() => taskTurns.value.at(-1));
    const runningTurn = computed(() =>
      taskTurns.value.find((t) => t.state === "processing" || t.state === "pausing" || t.state === "resume_queued")
      ?? taskTurns.value.find((t) => ACTIVE.has(t.state))
      ?? null,
    );
    const waiting = computed(() => turns.value.some((t) => ACTIVE.has(t.state)));
    const pendingInput = computed(() =>
      [...taskTurns.value].reverse().find((t) =>
        t.state === "paused" && t.error === "WAITING_HUMAN_INPUT" && t.human_input,
      ) ?? null,
    );
    const pausedTurn = computed(() =>
      [...taskTurns.value].reverse().find((t) =>
        t.state === "paused" && t.error !== "WAITING_HUMAN_INPUT",
      ) ?? null,
    );
    const busy = computed(() => sending.value || stopping.value || turnActionBusy.value || Boolean(forkingTurnId.value) || waiting.value || desk.isRunning.value);
    const contextPressure = computed(() => computeContextPressure(compactionStatus.value));
    const contextPressureKey = computed(() =>
      `${current.value?.roomId ?? ""}:${compactionStatus.value?.headNodeId ?? ""}:${contextPressure.value.level}`,
    );
    const compactingNow = computed(() =>
      compactionBusy.value
      || compactionStatus.value?.request?.state === "queued"
      || compactionStatus.value?.request?.state === "running"
      || compactionStatus.value?.automatic?.state === "running",
    );
    const showContextAlert = computed(() =>
      expanded.value
      && !draftNewSession.value
      && !compactingNow.value
      && contextPressure.value.level !== "normal"
      && dismissedPressureKey.value !== contextPressureKey.value,
    );
    const composerLocked = computed(() => sending.value || stopping.value || voice.listening.value);
    const uploadingAttachments = computed(() => draftAttachments.value.some((item) => item.status === "uploading"));
    const failedAttachments = computed(() => draftAttachments.value.some((item) => item.status === "failed"));
    const readyAttachments = computed(() => draftAttachments.value.flatMap((item) => item.attachment ? [item.attachment] : []));
    const availableSessions = computed(() => {
      const base = info.value.bindings;
      const cur = current.value;
      if (cur && !base.some((b) => b.roomId === cur.roomId)) {
        return [cur, ...base];
      }
      return base;
    });
    const slashMatches = computed(() => slashDismissed.value ? [] : matchSlashCommands(draft.value));
    const mentionTrigger = computed(() =>
      mentionDismissed.value || slashMatches.value.length > 0
        ? null
        : extractMentionTrigger(draft.value, draftCaret.value),
    );
    const mentionCandidates = computed(() =>
      mentionTrigger.value ? filterMentionCandidates(mentionFiles.value, mentionTrigger.value.query, 8) : [],
    );
    const currentTitle = computed(() => {
      if (draftNewSession.value) return "新对话";
      if (!current.value) return "九夏";
      const summary = sessionSummaries.get(current.value.roomId);
      return summarizeConversationTitle(summary?.title, current.value, info.value.endpoints);
    });
    const toolSummary = computed(() => summarizeBoundWorkspaceTools(agentAbilities.value));
    const hostMount = computed(() =>
      workspaces.value.find((m) => m.name === HOST_LOCATION_NAME)
      ?? (hostLocations.value.defaultPath
        ? workspaces.value.find((m) => isSameDirectory(m.path, hostLocations.value.defaultPath))
        : undefined),
    );
    const projectMounts = computed(() =>
      workspaces.value.filter((m) => m.workspace_id !== hostMount.value?.workspace_id),
    );
    const activeProjectMount = computed(() => {
      if (selectedLocationId.value === "computer") return null;
      return projectMounts.value.find((m) => m.workspace_id === selectedLocationId.value) ?? null;
    });
    const activeMount = computed(() => activeProjectMount.value ?? hostMount.value ?? null);
    const workspaceReady = computed(() =>
      (workspaceConfig.value?.read_roots.length ?? 0) > 0 || (workspaceConfig.value?.write_roots.length ?? 0) > 0,
    );
    const requests = new Map<string, { validate?: ReturnType<DesktopTakeover["captureTargets"]>; mode: Mode | "chat"; canReplace: boolean }>();
    const activeRequest = ref("");
    const activeTurnId = ref("");
    const handledTakeoverTurns = new Set<string>();
    let retry: { key: string; payload: string; requestId: string } | undefined;
    let rounds = 0;
    let previousFocus: HTMLElement | null = null;
    let disposed = false;
    let loading: Promise<void> | undefined;
    let timer: number | undefined;
    let stopRoomStream: (() => void) | undefined;
    let streamRoomKey = "";
    let streamHealthy = false;
    let revision = 0;
    let stopped = false;

    function closeRoomStream() {
      stopRoomStream?.();
      stopRoomStream = undefined;
      streamRoomKey = "";
      streamHealthy = false;
    }

    function ensureRoomStream(binding: SubjectRoomBinding | undefined) {
      if (!props.open || !binding || draftNewSession.value || disposed) {
        closeRoomStream();
        return;
      }
      if (streamRoomKey === binding.key && stopRoomStream) return;
      closeRoomStream();
      streamRoomKey = binding.key;
      streamHealthy = true;
      stopRoomStream = client.subscribeRoomTranscript({
        projectId: binding.projectId,
        roomId: binding.roomId,
        onSnapshot: (snapshot) => {
          if (disposed || current.value?.key !== binding.key) return;
          streamHealthy = true;
          applyTranscriptSnapshot(binding, snapshot);
          if (!waiting.value) maybeDrainQueue();
        },
        onDisconnect: () => {
          if (streamRoomKey === binding.key) {
            stopRoomStream = undefined;
            streamRoomKey = "";
            streamHealthy = false;
            if (!disposed && props.open && waiting.value) {
              window.clearTimeout(timer);
              timer = window.setTimeout(() => void transcript(), 650);
            }
          }
        },
      });
    }

    function focus() {
      void nextTick(() => input.value?.focus({ preventScroll: true }));
    }
    function updateFeedScrollState() {
      const el = feed.value;
      if (!el) {
        pinnedToBottom.value = true;
        showScrollBottom.value = false;
        return;
      }
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      const atBottom = gap <= 48;
      pinnedToBottom.value = atBottom;
      showScrollBottom.value = !atBottom && el.scrollHeight > el.clientHeight + 96;
    }
    function scroll(force = false) {
      if (!force && !pinnedToBottom.value) return;
      void nextTick(() => {
        if (!feed.value) return;
        feed.value.scrollTop = feed.value.scrollHeight;
        pinnedToBottom.value = true;
        showScrollBottom.value = false;
      });
    }
    function fail(err: unknown) {
      error.value = err instanceof Error ? errorLabel(err.message) : "连接中断，请稍后重试。";
    }
    function workspacePromptContext(mentions: readonly MentionedWorkspaceFile[] = mentionedFiles.value): WorkspacePromptContext | null {
      const cfg = workspaceConfig.value;
      const hasRoots = Boolean(cfg && (cfg.read_roots.length || cfg.write_roots.length));
      if (!hasRoots && !mentions.length) return null;
      const mentioned: MentionedFileContext[] | undefined = mentions.length
        ? mentions.map((item) => ({
          path: item.fullPath,
          relativePath: item.relativePath,
          ...(item.excerpt ? { excerpt: item.excerpt, truncated: item.truncated } : {}),
        }))
        : undefined;
      return {
        cwd: cfg?.current ?? cfg?.next_start ?? cfg?.read_roots[0] ?? null,
        readRoots: cfg?.read_roots ?? [],
        writeRoots: cfg?.write_roots ?? [],
        tools: toolSummary.value.boundTools,
        ...(mentioned ? { mentionedFiles: mentioned } : {}),
      };
    }
    async function loadWorkspaceState(binding: SubjectRoomBinding) {
      try {
        const [wsList, cfg, abilities, host] = await Promise.all([
          client.listWorkspaces(binding.projectId),
          client.getAgentWorkspace(binding.projectId, binding.agentId),
          client.listAgentAbilities(binding.projectId, binding.agentId),
          hostLocations.value.candidates.length
            ? Promise.resolve(hostLocations.value)
            : client.discoverHostLocations(),
        ]);
        if (disposed || current.value?.key !== binding.key) return;
        workspaces.value = wsList.items;
        workspaceRevision.value = wsList.revision;
        workspaceConfig.value = cfg;
        agentAbilities.value = abilities;
        hostLocations.value = host;
        if (selectedLocationId.value !== "computer"
          && !wsList.items.some((w) => w.workspace_id === selectedLocationId.value && w.available)) {
          selectedLocationId.value = "computer";
          localStorage.setItem(locationKey, "computer");
        }
      } catch {
        // 工作区信息读取失败时不阻塞普通对话。
      }
    }
    async function ensureBoundWorkspaceTools(binding: SubjectRoomBinding, enableWrite: boolean) {
      const currentAbilities = await client.listAgentAbilities(binding.projectId, binding.agentId);
      const merged = mergeWorkspaceAbilities(currentAbilities, enableWrite, shellEnabled.value);
      if (merged.changed) {
        await client.updateAgentAbilities(binding.projectId, binding.agentId, merged.members);
        agentAbilities.value = merged.members;
      } else {
        agentAbilities.value = currentAbilities;
      }
    }
    async function toggleShellAbility() {
      const next = !shellEnabled.value;
      shellEnabled.value = next;
      localStorage.setItem(shellKey, next ? "1" : "0");
      if (!current.value || workspaceBusy.value) return;
      workspaceBusy.value = true;
      try {
        await ensureBoundWorkspaceTools(current.value, true);
      } catch (err) {
        shellEnabled.value = !next;
        localStorage.setItem(shellKey, !next ? "1" : "0");
        fail(err);
      } finally {
        workspaceBusy.value = false;
      }
    }
    async function loadTurnSteps(turn: SubjectTurn) {
      const binding = current.value;
      if (!binding || !turn.turn_id || disposed) return;
      const existing = turnSteps.get(turn.turn_id);
      const isActive = ACTIVE.has(turn.state);
      if (existing?.loading || (existing?.settled && !isActive)) return;
      turnSteps.set(turn.turn_id, {
        loading: true,
        items: existing?.items ?? [],
        settled: false,
      });
      try {
        const items = await client.readTurnSteps({
          projectId: binding.projectId,
          agentId: binding.agentId,
          branchId: turn.branch_id,
          turnId: turn.turn_id,
          roomId: binding.roomId,
        });
        if (disposed || current.value?.key !== binding.key) return;
        turnSteps.set(turn.turn_id, { loading: false, items, settled: !ACTIVE.has(turn.state) });
      } catch {
        if (disposed || current.value?.key !== binding.key) return;
        turnSteps.set(turn.turn_id, { loading: false, items: existing?.items ?? [], settled: false });
      }
    }
    function invalidateMentionIndex() {
      mentionCacheKey = "";
      mentionFiles.value = [];
    }
    async function ensureMentionIndex() {
      if (mentionLoading.value || disposed) return;
      let binding = current.value;
      if (!binding && info.value.endpoints.length > 0 && !busy.value) {
        try { binding = await ensureSessionBinding(); } catch { return; }
      }
      if (!binding || disposed) return;
      let mount = activeMount.value;
      if (!mount && selectedLocationId.value === "computer" && !workspaceBusy.value) {
        await ensureHostComputerReady(binding, true);
        if (disposed) return;
        mount = activeMount.value;
      }
      if (!mount) return;
      const cacheKey = `${binding.projectId}:${mount.workspace_id}:${workspaceRevision.value}`;
      if (mentionCacheKey === cacheKey && mentionFiles.value.length > 0) return;
      mentionLoading.value = true;
      try {
        const found: MentionCandidate[] = [];
        const queue: Array<{ path: string; depth: number }> = [{ path: ".", depth: 0 }];
        let requestsLeft = 24;
        while (queue.length > 0 && found.length < 240 && requestsLeft > 0) {
          const next = queue.shift()!;
          requestsLeft -= 1;
          const page = await client.browseWorkspace({
            projectId: binding.projectId,
            workspaceId: mount.workspace_id,
            path: next.path,
            offset: 0,
          });
          if (disposed || current.value?.key !== binding.key) return;
          for (const entry of page.entries) {
            if (entry.name.startsWith(".") && entry.kind === "directory") continue;
            if (IGNORED_MENTION_DIRS.has(entry.name)) continue;
            const rel = entry.path.replace(/^\.\/+/, "");
            if (entry.kind === "directory") {
              if (next.depth < 2) queue.push({ path: rel, depth: next.depth + 1 });
            } else {
              found.push({ path: rel, name: entry.name, size: entry.size });
              if (found.length >= 240) break;
            }
          }
        }
        mentionFiles.value = found;
        mentionCacheKey = cacheKey;
      } catch {
        // 浏览目录失败时保持输入框可用。
      } finally {
        mentionLoading.value = false;
      }
    }
    function removeMentionedFile(key: string) {
      mentionedFiles.value = mentionedFiles.value.filter((item) => item.key !== key);
      focus();
    }
    function pickMentionCandidate(candidate: MentionCandidate) {
      const trigger = mentionTrigger.value;
      const mount = activeMount.value;
      const binding = current.value;
      if (!trigger || !mount || !binding) return;
      const before = draft.value.slice(0, trigger.start);
      const after = draft.value.slice(trigger.end);
      const joined = before && after && !/\s$/.test(before) && !/^\s/.test(after)
        ? `${before} ${after}`
        : `${before}${after}`;
      draft.value = joined;
      draftCaret.value = before.length;
      mentionDismissed.value = false;
      mentionIndex.value = 0;

      const root = mount.path.replace(/\/+$/, "");
      const fullPath = `${root}/${candidate.path}`;
      if (!mentionedFiles.value.some((item) => item.fullPath === fullPath)) {
        const item = reactive<MentionedWorkspaceFile>({
          key: crypto.randomUUID(),
          workspaceId: mount.workspace_id,
          workspaceName: mount.name,
          relativePath: candidate.path,
          fullPath,
          size: candidate.size,
          loading: true,
        });
        mentionedFiles.value = [...mentionedFiles.value.slice(-4), item];
        if (candidate.size === null || candidate.size <= 32768) {
          void client.readWorkspaceTextFile({
            projectId: binding.projectId,
            workspaceId: mount.workspace_id,
            path: candidate.path,
          }).then((preview) => {
            if (disposed) return;
            if (preview.kind === "text" && preview.content) {
              item.excerpt = preview.content.slice(0, 600);
              item.truncated = preview.truncated || preview.content.length > 600;
            }
          }).catch(() => {}).finally(() => {
            item.loading = false;
          });
        } else {
          item.loading = false;
        }
      }
      void nextTick(() => {
        const el = input.value;
        if (el) {
          el.focus({ preventScroll: true });
          const pos = Math.min(before.length, el.value.length);
          el.setSelectionRange(pos, pos);
          draftCaret.value = pos;
        }
      });
    }
    async function ensureSessionBinding(): Promise<SubjectRoomBinding> {
      if (current.value) return current.value;
      const endpoint = model.value || info.value.endpoints[0];
      if (!endpoint) {
        showModels();
        throw new Error("还没有可用模型。请在 Subject 的模型设置中连接模型，再刷新。");
      }
      const prepare = async () => {
        if (disposed) throw new Error("会话已结束");
        const data = await client.discover();
        const found = data.bindings.find(b => matchesEndpointBinding(b, endpoint));
        if (found) return { binding: found, data };
        const created = await client.ensureUnifiedSession(endpoint);
        const fresh = await client.discover().catch(() => ({
          ...data,
          bindings: [created, ...data.bindings.filter((b) => b.roomId !== created.roomId)],
        }));
        const matched = fresh.bindings.find((b) => b.roomId === created.roomId) ?? created;
        const bindings = fresh.bindings.some((b) => b.roomId === matched.roomId)
          ? fresh.bindings
          : [matched, ...fresh.bindings];
        return { binding: matched, data: { ...fresh, bindings } };
      };
      const { binding, data } = navigator.locks ? await navigator.locks.request(modelKey, prepare) : await prepare();
      if (!disposed) {
        info.value = data;
        current.value = binding;
        selectedRoomId.value = binding.roomId;
        localStorage.setItem(roomKey, binding.roomId);
        recentCreatedIds.value = [binding.roomId, ...recentCreatedIds.value.filter((id) => id !== binding.roomId)];
      }
      return binding;
    }
    function clearDraftAttachments() {
      for (const item of draftAttachments.value) {
        item.transfer?.abort();
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      draftAttachments.value = [];
      attachmentError.value = "";
    }
    function restoreReadyAttachments(list: readonly SubjectAttachment[]) {
      if (!list.length) return;
      const existingIds = new Set(draftAttachments.value.map((item) => item.attachment?.attachment_id).filter(Boolean));
      const added = list
        .filter((att) => !existingIds.has(att.attachment_id))
        .map((att) => reactive<DraftAttachment>({
          key: crypto.randomUUID(),
          filename: att.filename,
          size: att.size,
          mime: att.mime,
          attachment: att,
          progress: 1,
          status: "ready",
          error: "",
        }));
      if (added.length) draftAttachments.value = [...draftAttachments.value, ...added];
    }
    function clearQueuedMessages() {
      queuedMessages.value = [];
      queueOpen.value = true;
      drainPausedByStop = false;
    }
    function enqueueDraft() {
      const text = draft.value.trim();
      const attached = readyAttachments.value;
      const mentions = mentionedFiles.value;
      if ((!text && !attached.length && !mentions.length) || composerLocked.value || disposed) return;
      if (uploadingAttachments.value || failedAttachments.value) {
        attachmentError.value = uploadingAttachments.value ? "请等待附件上传完成。" : "请先重试或移除失败的附件。";
        return;
      }
      queuedMessages.value = [
        ...queuedMessages.value,
        { id: crypto.randomUUID(), text, attachments: [...attached], mentions: [...mentions] },
      ];
      queueOpen.value = true;
      draft.value = "";
      draftCaret.value = 0;
      if (attached.length) clearDraftAttachments();
      if (mentions.length) mentionedFiles.value = [];
      attachmentError.value = "";
      error.value = "";
      notice.value = "";
      dismiss();
      focus();
    }
    function removeQueuedMessage(id: string) {
      queuedMessages.value = queuedMessages.value.filter((item) => item.id !== id);
      if (queuedMessages.value.length === 0) drainPausedByStop = false;
      focus();
    }
    function editQueuedMessage(id: string) {
      const item = queuedMessages.value.find((entry) => entry.id === id);
      if (!item) return;
      queuedMessages.value = queuedMessages.value.filter((entry) => entry.id !== id);
      if (queuedMessages.value.length === 0) drainPausedByStop = false;
      if (item.text) {
        draft.value = draft.value.trim() ? `${item.text}\n${draft.value}` : item.text;
        draftCaret.value = draft.value.length;
      }
      restoreReadyAttachments(item.attachments);
      if (item.mentions.length) {
        const existing = new Set(mentionedFiles.value.map((m) => m.fullPath));
        const restored = item.mentions.filter((m) => !existing.has(m.fullPath));
        if (restored.length) mentionedFiles.value = [...mentionedFiles.value, ...restored].slice(-5);
      }
      focus();
    }
    function sendQueuedMessageNow(id: string) {
      if (sending.value || stopping.value || disposed) return;
      const item = queuedMessages.value.find((entry) => entry.id === id);
      if (!item) return;
      queuedMessages.value = queuedMessages.value.filter((entry) => entry.id !== id);
      void send(undefined, {
        interrupt: waiting.value || desk.isRunning.value,
        overrideText: item.text,
        overrideAttachments: item.attachments,
        overrideMentions: item.mentions,
        restoreToQueueOnError: true,
      });
    }
    function maybeDrainQueue() {
      if (
        disposed
        || drainPausedByStop
        || sending.value
        || stopping.value
        || turnActionBusy.value
        || waiting.value
        || desk.isRunning.value
        || pendingInput.value
        || pausedTurn.value
        || queuedMessages.value.length === 0
      ) return;
      const [head, ...rest] = queuedMessages.value;
      if (!head) return;
      queuedMessages.value = rest;
      expanded.value = true;
      void send(undefined, {
        overrideText: head.text,
        overrideAttachments: head.attachments,
        overrideMentions: head.mentions,
        restoreToQueueOnError: true,
      });
    }
    function removeDraftAttachment(key: string) {
      const next: DraftAttachment[] = [];
      for (const item of draftAttachments.value) {
        if (item.key === key) {
          item.transfer?.abort();
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        } else {
          next.push(item);
        }
      }
      draftAttachments.value = next;
      if (!next.length) attachmentError.value = "";
    }
    async function uploadAttachmentItem(binding: SubjectRoomBinding, item: DraftAttachment) {
      if (!item.file || item.transfer) return;
      const controller = new AbortController();
      item.transfer = controller;
      item.status = "uploading";
      item.progress = 0;
      item.error = "";
      try {
        const uploaded = await client.uploadRoomAttachment({
          projectId: binding.projectId,
          roomId: binding.roomId,
          file: item.file,
          uploadSignal: controller.signal,
          onProgress: (ratio) => { item.progress = ratio; },
        });
        if (controller.signal.aborted || disposed) return;
        item.attachment = uploaded;
        item.file = undefined;
        item.progress = 1;
        item.status = "ready";
      } catch (err) {
        if (controller.signal.aborted || disposed) return;
        item.status = "failed";
        const code = err instanceof Error && "code" in err ? String(err.code) : "";
        item.error = code === "ROOM_READ_ONLY" || code === "PROJECT_ARCHIVED"
          ? "当前对话为只读状态，无法上传附件。" : "上传失败，可重试。";
      } finally {
        item.transfer = undefined;
      }
    }
    async function addAttachmentFiles(files: readonly File[]) {
      if (!files.length || disposed) return;
      attachmentError.value = "";
      try {
        const binding = draftNewSession.value ? await materializeDraftSession() : await ensureSessionBinding();
        if (disposed) return;
        const errors: string[] = [];
        const added: DraftAttachment[] = [];
        let count = draftAttachments.value.length;
        for (const file of files) {
          const invalid = validateAttachmentFile(file, count);
          if (invalid) {
            errors.push(invalid);
            if (count >= 7) break;
            continue;
          }
          const previewUrl = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
          const item = reactive<DraftAttachment>({
            key: crypto.randomUUID(),
            filename: file.name || "未命名附件",
            size: file.size,
            mime: file.type || "application/octet-stream",
            previewUrl,
            file,
            progress: 0,
            status: "uploading",
            error: "",
          });
          added.push(item);
          count += 1;
        }
        if (added.length) {
          draftAttachments.value = [...draftAttachments.value, ...added];
          for (const item of added) void uploadAttachmentItem(binding, item);
        }
        if (errors.length) attachmentError.value = errors.join(" ");
      } catch (err) {
        attachmentError.value = err instanceof Error ? err.message : "准备对话失败，暂时无法上传附件。";
      }
    }
    function loadHistoryAttachment(attachmentId: string) {
      const binding = current.value;
      if (!binding || loadedAttachments.has(attachmentId)) return;
      loadedAttachments.set(attachmentId, { status: "loading", filename: "加载中…", mime: "", size: 0 });
      void (async () => {
        try {
          const { meta, blob } = await client.readRoomAttachmentBlob({
            projectId: binding.projectId,
            roomId: binding.roomId,
            attachmentId,
          });
          if (disposed || current.value?.key !== binding.key) return;
          let imageUrl: string | undefined;
          if (meta.mime.startsWith("image/")) {
            imageUrl = URL.createObjectURL(blob);
            historyObjectUrls.add(imageUrl);
          }
          loadedAttachments.set(attachmentId, {
            status: "ready",
            filename: meta.filename,
            mime: meta.mime,
            size: meta.size,
            imageUrl,
          });
        } catch {
          if (disposed) return;
          loadedAttachments.set(attachmentId, { status: "error", filename: "附件读取失败", mime: "", size: 0 });
        }
      })();
    }
    function clearHistoryAttachments() {
      for (const url of historyObjectUrls) URL.revokeObjectURL(url);
      historyObjectUrls.clear();
      loadedAttachments.clear();
    }
    function updateSummaryFromTurns(roomId: string, list: readonly SubjectTurn[], fallbackInherited = 0) {
      let firstUserText = "";
      for (const item of list) {
        const split = splitMessageContext(item.text);
        if (!split.observation && split.userText.trim()) {
          firstUserText = split.userText.trim();
          break;
        }
      }
      const taskCount = list.filter((item) => !isSupplementDelivery(item)).length;
      const totalTurns = (taskCount || list.length) + fallbackInherited;
      sessionSummaries.set(roomId, {
        title: firstUserText,
        turnCount: totalTurns,
        loaded: true,
      });
    }
    async function loadSessionSummaries(bindings: readonly SubjectRoomBinding[]) {
      const pending = bindings.filter((b) => !sessionSummaries.get(b.roomId)?.loaded);
      if (!pending.length || disposed) return;
      await Promise.all(pending.map(async (binding) => {
        try {
          const snap = await client.readRoomTranscript(binding.projectId, binding.roomId);
          if (disposed) return;
          if (snap.turns.length === 0 && binding.roomName.includes(" · 分叉 · ")) {
            const branch = await client.readRoomBranch(binding).catch(() => null);
            const branchTurns = branch && !branch.is_main
              ? await client.readBranchTranscript(binding, branch.branch_id, 2).catch(() => [])
              : [];
            if (disposed) return;
            const inheritedCount = mergeInheritedBranchTurns(branchTurns, snap.turns).length;
            updateSummaryFromTurns(binding.roomId, snap.turns, inheritedCount);
          } else {
            updateSummaryFromTurns(binding.roomId, snap.turns);
          }
        } catch {
          if (disposed) return;
          if (!sessionSummaries.has(binding.roomId)) {
            sessionSummaries.set(binding.roomId, { title: "", turnCount: 0, loaded: true });
          }
        }
      }));
    }
    async function loadInheritedHistory(binding: SubjectRoomBinding, branchHint?: string) {
      try {
        const branch = branchHint
          ? { branch_id: branchHint, is_main: false }
          : await client.readRoomBranch(binding);
        if (disposed || current.value?.key !== binding.key) return;
        activeBranchId.value = branch?.branch_id ?? "";
        if (!branch || branch.is_main) {
          rawBranchTurns.value = [];
          return;
        }
        const branchTurns = await client.readBranchTranscript(binding, branch.branch_id);
        if (disposed || current.value?.key !== binding.key) return;
        rawBranchTurns.value = branchTurns;
        const inheritedCount = mergeInheritedBranchTurns(branchTurns, turns.value).length;
        if (inheritedCount > 0 && turns.value.length === 0) {
          updateSummaryFromTurns(binding.roomId, turns.value, inheritedCount);
        }
      } catch {
        if (!disposed && current.value?.key === binding.key) {
          rawBranchTurns.value = [];
        }
      }
    }
    async function loadAgentUsage(binding: SubjectRoomBinding) {
      if (usageLoading.value || disposed) return;
      usageLoading.value = true;
      try {
        const result = await client.readAgentUsage(binding, "7d");
        if (disposed || current.value?.key !== binding.key) return;
        usageSummary.value = result;
      } catch {
        if (!disposed && current.value?.key === binding.key) usageSummary.value = null;
      } finally {
        usageLoading.value = false;
      }
    }
    async function loadCompactionStatus(binding: SubjectRoomBinding, notifyOnDone = false) {
      if (compactionLoading.value || disposed) return;
      compactionLoading.value = true;
      compactionError.value = "";
      window.clearTimeout(compactionTimer);
      try {
        const status = await client.getCompactionStatus(binding, activeBranchId.value || last.value?.branch_id || undefined);
        if (disposed || current.value?.key !== binding.key) return;
        compactionStatus.value = status;
        if (status?.branchId && !activeBranchId.value) activeBranchId.value = status.branchId;
        if (status?.request?.state === "queued" || status?.request?.state === "running"
          || status?.automatic?.state === "running") {
          compactionTimer = window.setTimeout(() => void loadCompactionStatus(binding, notifyOnDone), 750);
        } else if (notifyOnDone && status?.request) {
          const msg = humanizeCompactionState(status);
          if (msg) notice.value = msg;
        }
      } catch {
        if (!disposed) compactionError.value = "暂时无法读取上下文占用状态。";
      } finally {
        compactionLoading.value = false;
      }
    }
    async function triggerCompaction() {
      const binding = current.value;
      if (draftNewSession.value || !binding || (turns.value.length === 0 && inheritedTurns.value.length === 0)) {
        notice.value = "当前对话还没有可压缩的历史。";
        return;
      }
      if (compactionBusy.value || busy.value) return;
      compactionBusy.value = true;
      compactionError.value = "";
      try {
        const latest = await client.getCompactionStatus(binding, activeBranchId.value || last.value?.branch_id || undefined);
        if (!latest || !latest.headNodeId) {
          throw new Error("当前对话尚未生成可压缩的分支记录。");
        }
        const receipt = await client.compactBranch(binding, latest.branchId, latest.headNodeId);
        if (disposed || current.value?.key !== binding.key) return;
        compactionStatus.value = { ...latest, request: receipt };
        notice.value = humanizeCompactionState(compactionStatus.value) || "已提交上下文压缩请求";
        if (receipt?.state === "queued" || receipt?.state === "running") {
          compactionTimer = window.setTimeout(() => void loadCompactionStatus(binding, true), 750);
        }
      } catch (err) {
        const msg = err instanceof Error ? errorLabel(err.message) : "压缩请求失败，请重试。";
        compactionError.value = msg;
        notice.value = msg;
      } finally {
        compactionBusy.value = false;
      }
    }
    async function selectConversation(binding: SubjectRoomBinding, branchHint?: string) {
      dismiss();
      if (typeof window !== "undefined" && window.innerWidth <= 780) historyOpen.value = false;
      const wasDraft = draftNewSession.value;
      draftNewSession.value = false;
      if (!wasDraft && current.value?.key === binding.key) { focus(); return; }
      clearDraftAttachments();
      clearHistoryAttachments();
      clearQueuedMessages();
      mentionedFiles.value = [];
      turnArtifacts.clear();
      turnSteps.clear();
      handledTakeoverTurns.clear();
      syncedCompactionTurns.clear();
      activeBranchId.value = branchHint ?? "";
      rawBranchTurns.value = [];
      compactionStatus.value = null;
      compactionError.value = "";
      usageSummary.value = null;
      dismissedPressureKey.value = "";
      pinnedToBottom.value = true;
      showScrollBottom.value = false;
      window.clearTimeout(compactionTimer);
      selectedRoomId.value = binding.roomId;
      localStorage.setItem(roomKey, binding.roomId);
      current.value = binding;
      turns.value = [];
      activeRequest.value = "";
      activeTurnId.value = "";
      expanded.value = true;
      await Promise.all([
        transcript(),
        loadInheritedHistory(binding, branchHint),
        loadWorkspaceState(binding),
        loadCompactionStatus(binding),
      ]);
      ensureRoomStream(binding);
      scroll(true);
      focus();
    }
    async function forkFromTurn(turn: SubjectTurn) {
      const binding = current.value;
      if (!binding || !turn.turn_id || turn.state !== "completed" || busy.value) return;
      forkingTurnId.value = turn.turn_id;
      error.value = "";
      notice.value = "";
      try {
        const sourceBranchId = activeBranchId.value
          || (await client.readRoomBranch(binding))?.branch_id
          || turn.branch_id;
        if (!sourceBranchId) throw new Error("无法确定当前对话分支，请刷新后重试。");
        const cached = turnSteps.get(turn.turn_id);
        const steps = cached?.settled && cached.items.length
          ? cached.items
          : await client.readTurnSteps({
            projectId: binding.projectId,
            agentId: binding.agentId,
            branchId: sourceBranchId,
            turnId: turn.turn_id,
          });
        if (disposed || current.value?.key !== binding.key) return;
        const nodeId = resolveTurnForkNodeId(steps);
        if (!nodeId) throw new Error("该轮次暂无可分叉节点。");
        const split = splitMessageContext(turn.text);
        const label = split.userText || currentTitle.value;
        const endpointHint = model.value || extractBindingEndpoint(binding, info.value.endpoints);
        const forked = await client.forkConversation({
          binding,
          sourceBranchId,
          nodeId,
          label,
          endpointHint,
        });
        if (disposed) return;
        const data = await client.discover();
        if (disposed) return;
        info.value = data;
        const target = data.bindings.find((b) => b.roomId === forked.binding.roomId) ?? forked.binding;
        recentCreatedIds.value = [target.roomId, ...recentCreatedIds.value.filter((id) => id !== target.roomId)];
        forkingTurnId.value = "";
        await selectConversation(target, forked.branchId);
        notice.value = "已从该轮次分叉出独立对话";
      } catch (err) {
        fail(err);
      } finally {
        forkingTurnId.value = "";
      }
    }
    async function materializeDraftSession(firstMessageHint?: string): Promise<SubjectRoomBinding> {
      const base = await ensureSessionBinding();
      if (base.phase !== "ready") {
        const phase = await client.startAgent(base.projectId, base.agentId);
        current.value = { ...base, phase };
      }
      const activeBase = current.value ?? base;
      const endpointHint = model.value || extractBindingEndpoint(activeBase, info.value.endpoints);
      const cleanLabel = firstMessageHint?.replace(/\s+/g, " ").trim().slice(0, 24) || undefined;
      const reusableEmpty = info.value.bindings.find((item) => {
        if (item.projectId !== activeBase.projectId || item.agentId !== activeBase.agentId) return false;
        const summary = sessionSummaries.get(item.roomId);
        return summary?.loaded === true && summary.turnCount === 0;
      });
      let target: SubjectRoomBinding;
      if (reusableEmpty) {
        target = reusableEmpty;
        if (cleanLabel && /^桌面会话 · \d{2}:\d{2}(:\d{2})?( · .+)?$/.test(reusableEmpty.roomName)) {
          const nextName = endpointHint ? `桌面会话 · ${cleanLabel} · ${endpointHint}` : `桌面会话 · ${cleanLabel}`;
          await client.renameRoom(reusableEmpty.projectId, reusableEmpty.roomId, nextName).catch(() => {});
        }
      } else {
        target = await client.createConversation(activeBase, cleanLabel, endpointHint);
      }
      sessionSummaries.set(target.roomId, { title: cleanLabel ?? "", turnCount: 0, loaded: true });
      const data = await client.discover();
      if (!disposed) info.value = data;
      const matched = data.bindings.find((b) => b.roomId === target.roomId) ?? target;
      draftNewSession.value = false;
      current.value = matched;
      selectedRoomId.value = matched.roomId;
      localStorage.setItem(roomKey, matched.roomId);
      recentCreatedIds.value = [matched.roomId, ...recentCreatedIds.value.filter((id) => id !== matched.roomId)];
      turns.value = [];
      activeRequest.value = "";
      activeTurnId.value = "";
      compactionStatus.value = null;
      compactionError.value = "";
      return matched;
    }
    async function startNewConversation() {
      if (creatingSession.value || busy.value) return;
      dismiss();
      if (draftNewSession.value || (current.value && turns.value.length === 0 && inheritedTurns.value.length === 0)) {
        expanded.value = true;
        focus();
        return;
      }
      clearDraftAttachments();
      clearHistoryAttachments();
      clearQueuedMessages();
      mentionedFiles.value = [];
      turnArtifacts.clear();
      turnSteps.clear();
      handledTakeoverTurns.clear();
      syncedCompactionTurns.clear();
      activeBranchId.value = "";
      rawBranchTurns.value = [];
      compactionStatus.value = null;
      compactionError.value = "";
      usageSummary.value = null;
      dismissedPressureKey.value = "";
      pinnedToBottom.value = true;
      showScrollBottom.value = false;
      window.clearTimeout(compactionTimer);
      closeRoomStream();
      draftNewSession.value = true;
      turns.value = [];
      activeRequest.value = "";
      activeTurnId.value = "";
      notice.value = "";
      error.value = "";
      expanded.value = true;
      focus();
    }
    async function archiveConversation(binding: SubjectRoomBinding) {
      if (archivingRoomId.value || busy.value || availableSessions.value.length <= 1) return;
      archivingRoomId.value = binding.roomId;
      error.value = "";
      try {
        const wasCurrent = current.value?.roomId === binding.roomId;
        await client.archiveRoom(binding.projectId, binding.roomId);
        if (disposed) return;
        sessionSummaries.delete(binding.roomId);
        const data = await client.discover();
        if (disposed) return;
        info.value = data;
        if (wasCurrent) {
          const fallback = data.bindings[0];
          if (fallback) await selectConversation(fallback);
          else { current.value = undefined; turns.value = []; }
        }
        notice.value = "已移出对话历史";
      } catch (err) {
        fail(err);
      } finally {
        archivingRoomId.value = "";
      }
    }
    async function runSlashCommand(id: "compact" | "new") {
      draft.value = "";
      slashDismissed.value = false;
      slashIndex.value = 0;
      if (id === "compact") {
        await triggerCompaction();
        focus();
      } else {
        await startNewConversation();
      }
    }
    async function runTurnControl(turn: SubjectTurn, action: "pause" | "pause-hard" | "resume" | "abort") {
      const binding = current.value;
      if (!binding || turnActionBusy.value) return;
      turnActionBusy.value = true;
      error.value = "";
      if (action === "resume") {
        activeTurnId.value = turn.turn_id;
        if (turn.requestId) {
          activeRequest.value = turn.requestId;
          if (!requests.has(turn.requestId)) {
            requests.set(turn.requestId, { validate: desk.captureTargets(), mode: mode.value, canReplace: false });
          }
        }
      }
      const invoke = (target: SubjectTurn) =>
        action === "pause" ? client.pauseTurn(binding, target, "soft")
          : action === "pause-hard" ? client.pauseTurn(binding, target, "hard")
            : action === "resume" ? client.resumeTurn(binding, target)
              : client.abortTurn(binding, target);
      try {
        try {
          await invoke(turn);
        } catch (err) {
          const code = err instanceof Error && "code" in err ? String(err.code) : "";
          if (code !== "STALE_DELIVERY" && !(err instanceof Error && err.message === "STALE_DELIVERY")) throw err;
          await transcript();
          const latest = turns.value.find((t) => t.turn_id === turn.turn_id);
          if (disposed || current.value !== binding || !latest || latest.delivery_id !== turn.delivery_id) return;
          if (latest.instance_id === turn.instance_id && latest.generation === turn.generation) throw err;
          await invoke(latest);
        }
        notice.value = action === "pause" ? "已请求暂停，当前步骤结束后生效"
          : action === "pause-hard" ? "已请求立即暂停当前轮次"
            : action === "resume" ? "已继续执行当前轮次" : "已中止本轮执行";
      } catch (err) {
        fail(err);
      } finally {
        await transcript();
        turnActionBusy.value = false;
      }
    }
    async function verifyTurnArtifacts(binding: SubjectRoomBinding, turn: SubjectTurn, force = false) {
      if (!force && turnArtifacts.has(turn.turn_id)) return;
      const hasCompletedWrite = turn.tool_calls.some((tc) =>
        (tc.name === "write_file" || tc.name === "edit_file") && tc.state === "completed",
      );
      if (!hasCompletedWrite) return;
      try {
        if (!workspaces.value.length) {
          const wsList = await client.listWorkspaces(binding.projectId);
          if (disposed || current.value?.key !== binding.key) return;
          workspaces.value = wsList.items;
          workspaceRevision.value = wsList.revision;
        }
        const steps = await client.readTurnSteps({
          projectId: binding.projectId,
          agentId: binding.agentId,
          branchId: turn.branch_id,
          turnId: turn.turn_id,
          roomId: binding.roomId,
        });
        if (disposed || current.value?.key !== binding.key) return;
        turnSteps.set(turn.turn_id, { loading: false, items: steps, settled: !ACTIVE.has(turn.state) });
        let refs = extractWrittenArtifactsFromSteps(steps, workspaces.value);
        if (!refs.length) {
          const hint = pendingWriteHints.get(turn.turn_id);
          if (hint) {
            const resolved = resolveWorkspaceRelativePath(hint.filePath, workspaces.value);
            refs = [{
              filePath: hint.filePath,
              fileName: hint.filePath.split("/").at(-1) || hint.filePath,
              bytesWritten: hint.bytes,
              workspace: resolved?.workspace ?? null,
              relativePath: resolved?.relativePath ?? null,
            }];
          }
        }
        if (!refs.length) return;
        const initial: VerifiedArtifact[] = refs.map((item) => ({
          ...item,
          status: "loading",
          preview: null,
          error: null,
        }));
        turnArtifacts.set(turn.turn_id, initial);

        const verified = await Promise.all(refs.map(async (item): Promise<VerifiedArtifact> => {
          if (!item.workspace || !item.relativePath) {
            return { ...item, status: "error", preview: null, error: "文件路径未匹配到已挂载工作区，无法回读预览。" };
          }
          try {
            const preview = await client.readWorkspaceTextFile({
              projectId: binding.projectId,
              workspaceId: item.workspace.workspace_id,
              path: item.relativePath,
            });
            const sizeMismatch = item.bytesWritten !== null && preview.size !== item.bytesWritten;
            return {
              ...item,
              status: sizeMismatch ? "changed" : "verified",
              preview,
              error: null,
            };
          } catch (err) {
            return {
              ...item,
              status: "error",
              preview: null,
              error: err instanceof Error ? err.message : "无法回读该文件。",
            };
          }
        }));
        if (disposed || current.value?.key !== binding.key) return;
        turnArtifacts.set(turn.turn_id, verified);
      } catch {
        // 回读失败时保留页面可用，用户可手动刷新。
      }
    }
    async function activateMount(binding: SubjectRoomBinding, mount: SubjectWorkspaceMount) {
      const freshCfg = await client.getAgentWorkspace(binding.projectId, binding.agentId);
      const { readRoots, writeRoots, needsRestart } = buildActiveLocationRoots(freshCfg, mount.path);
      const nextOverride = mount.is_default ? null : { workspace_id: mount.workspace_id, subpath: "." };
      const alreadySame = freshCfg.read_roots.length === 1
        && freshCfg.write_roots.length === 1
        && isSameDirectory(freshCfg.read_roots[0]!, mount.path)
        && isSameDirectory(freshCfg.write_roots[0]!, mount.path)
        && (freshCfg.override?.workspace_id ?? null) === (nextOverride?.workspace_id ?? null);
      if (!alreadySame) {
        const updated = await client.configureAgentWorkspace({
          projectId: binding.projectId,
          agentId: binding.agentId,
          expectedRevision: freshCfg.revision,
          override: nextOverride,
          readRoots,
          writeRoots,
        });
        workspaceConfig.value = updated;
        if (needsRestart) {
          const phase = await client.restartAgent(binding.projectId, binding.agentId);
          current.value = { ...binding, phase };
        }
      }
      await ensureBoundWorkspaceTools(current.value ?? binding, true);
      await loadWorkspaceState(current.value ?? binding);
    }
    async function attachOrFindMount(
      binding: SubjectRoomBinding,
      rawPath: string,
      preferredName?: string,
    ): Promise<SubjectWorkspaceMount> {
      let wsList = await client.listWorkspaces(binding.projectId);
      const existing = wsList.items.find((item) => isSameDirectory(item.path, rawPath));
      if (existing) return existing;
      const name = preferredName?.trim() || defaultMountName(rawPath);
      try {
        return await client.attachWorkspace({
          projectId: binding.projectId,
          expectedRevision: wsList.revision,
          name,
          path: rawPath,
        });
      } catch (err) {
        const code = err instanceof Error && "code" in err ? String(err.code) : "";
        if (code !== "CONFLICT") throw err;
        wsList = await client.listWorkspaces(binding.projectId);
        const found = wsList.items.find((item) => isSameDirectory(item.path, rawPath));
        if (found) return found;
        throw err;
      }
    }
    async function ensureHostComputerReady(binding: SubjectRoomBinding, silent = false): Promise<boolean> {
      try {
        const host = hostLocations.value.candidates.length
          ? hostLocations.value
          : await client.discoverHostLocations();
        if (disposed) return false;
        hostLocations.value = host;
        const safePaths = selectSafeHostPaths(host.candidates, host.protectedRoots);
        const wsList = await client.listWorkspaces(binding.projectId);
        let mount = wsList.items.find((m) => m.name === HOST_LOCATION_NAME && m.available)
          ?? safePaths.map((p) => wsList.items.find((m) => m.available && isSameDirectory(m.path, p))).find(Boolean);
        if (!mount) {
          for (const candidatePath of safePaths) {
            try {
              mount = await attachOrFindMount(binding, candidatePath, HOST_LOCATION_NAME);
              break;
            } catch {
              continue;
            }
          }
        }
        if (!mount) return false;
        await activateMount(binding, mount);
        return true;
      } catch (err) {
        if (!silent) workspaceError.value = err instanceof Error ? err.message : "未能连接此计算机工作位置。";
        return false;
      }
    }
    async function selectComputerLocation() {
      dismiss();
      selectedLocationId.value = "computer";
      localStorage.setItem(locationKey, "computer");
      invalidateMentionIndex();
      mentionedFiles.value = [];
      workspaceError.value = "";
      if (!current.value || workspaceBusy.value) { focus(); return; }
      workspaceBusy.value = true;
      try {
        await ensureHostComputerReady(current.value);
        notice.value = "当前工作位置：此计算机";
      } finally {
        workspaceBusy.value = false;
        focus();
      }
    }
    async function selectProjectMount(mount: SubjectWorkspaceMount) {
      dismiss();
      if (!current.value || workspaceBusy.value) return;
      workspaceBusy.value = true;
      workspaceError.value = "";
      try {
        selectedLocationId.value = mount.workspace_id;
        localStorage.setItem(locationKey, mount.workspace_id);
        invalidateMentionIndex();
        mentionedFiles.value = [];
        await activateMount(current.value, mount);
        notice.value = `当前项目：${mount.name}`;
      } catch (err) {
        workspaceError.value = err instanceof Error ? err.message : "切换项目目录失败。";
        fail(err);
      } finally {
        workspaceBusy.value = false;
        focus();
      }
    }
    function applyPickedFolder(path: string, name?: string) {
      const resolvedName = (name?.trim() || defaultMountName(path)).trim();
      projectSelectedPath.value = path;
      projectSelectedName.value = resolvedName;
      if (!projectNameDraft.value.trim() || projectNameDraft.value.trim() === projectAutoName.value) {
        projectNameDraft.value = resolvedName;
        projectAutoName.value = resolvedName;
      }
      folderBrowserOpen.value = false;
      workspaceError.value = "";
    }
    function openProjectModal() {
      dismiss();
      projectNameDraft.value = "";
      projectAutoName.value = "";
      projectSelectedPath.value = "";
      projectSelectedName.value = "";
      folderBrowserOpen.value = false;
      folderBrowser.value = null;
      workspaceError.value = "";
      projectModalOpen.value = true;
      void nextTick(() => {
        const dlg = projectDialogRef.value;
        if (dlg && !dlg.open) dlg.showModal();
        projectNameInputRef.value?.focus({ preventScroll: true });
      });
    }
    function closeProjectModal(restoreFocus = true) {
      const dlg = projectDialogRef.value;
      if (dlg?.open) dlg.close();
      projectModalOpen.value = false;
      folderBrowserOpen.value = false;
      workspaceError.value = "";
      if (restoreFocus) focus();
    }
    async function loadFolderBrowser(path?: string) {
      if (folderBrowserLoading.value || disposed) return;
      folderBrowserLoading.value = true;
      workspaceError.value = "";
      try {
        const result = await client.browseHostFolders(path);
        if (disposed || !projectModalOpen.value) return;
        folderBrowser.value = result;
        folderBrowserOpen.value = true;
      } catch (err) {
        workspaceError.value = err instanceof Error ? err.message : "暂时无法浏览本机文件夹。";
      } finally {
        folderBrowserLoading.value = false;
      }
    }
    async function triggerNativeFolderPick() {
      if (pickingFolder.value || workspaceBusy.value || disposed) return;
      pickingFolder.value = true;
      workspaceError.value = "";
      try {
        const res = await client.pickHostFolder(
          projectSelectedPath.value || hostLocations.value.defaultPath || undefined,
        );
        if (disposed || !projectModalOpen.value) return;
        if (res.supported && !res.cancelled && res.path) {
          applyPickedFolder(res.path, res.name);
        } else if (!res.supported) {
          await loadFolderBrowser(projectSelectedPath.value || undefined);
        } else if (res.error) {
          workspaceError.value = res.error;
        }
      } finally {
        pickingFolder.value = false;
      }
    }
    async function pickProjectDirectory(rawPathInput: string, customName?: string) {
      const rawPath = rawPathInput.trim();
      if (!rawPath || workspaceBusy.value) return;
      workspaceBusy.value = true;
      workspaceError.value = "";
      try {
        const binding = await ensureSessionBinding();
        if (binding.phase !== "ready") {
          const phase = await client.startAgent(binding.projectId, binding.agentId);
          current.value = { ...binding, phase };
        }
        const mount = await attachOrFindMount(current.value ?? binding, rawPath, customName);
        selectedLocationId.value = mount.workspace_id;
        localStorage.setItem(locationKey, mount.workspace_id);
        invalidateMentionIndex();
        mentionedFiles.value = [];
        await activateMount(current.value ?? binding, mount);
        closeProjectModal(false);
        dismiss();
        notice.value = `当前项目：${mount.name}`;
        focus();
      } catch (err) {
        workspaceError.value = err instanceof Error ? err.message : "无法添加该文件夹，请重试。";
      } finally {
        workspaceBusy.value = false;
      }
    }
    async function submitProjectModal() {
      const rawPath = projectSelectedPath.value.trim();
      if (!rawPath || workspaceBusy.value) return;
      const preferredName = projectNameDraft.value.trim() || projectSelectedName.value || defaultMountName(rawPath);
      await pickProjectDirectory(rawPath, preferredName);
    }
    async function respondToHumanInput(
      turn: SubjectTurn,
      answers: readonly SubjectAskAnswer[] | SubjectApprovalAnswer | null,
    ) {
      const binding = current.value;
      const req = turn.human_input;
      if (!binding || !req) return;
      activeTurnId.value = turn.turn_id;
      if (turn.requestId) {
        activeRequest.value = turn.requestId;
        if (!requests.has(turn.requestId)) {
          requests.set(turn.requestId, { validate: desk.captureTargets(), mode: mode.value, canReplace: false });
        }
      }
      await client.respondHumanInput({
        projectId: binding.projectId,
        roomId: binding.roomId,
        agentId: turn.agent_id,
        requestId: req.request_id,
        kind: req.kind ?? "ask",
        answers,
      });
      notice.value = req.kind === "workspace_write"
        ? (answers && !Array.isArray(answers) && "approve" in answers && answers.approve ? "已批准写入，正在执行…" : "已拒绝写入")
        : req.kind === "workspace_shell"
          ? (answers && !Array.isArray(answers) && "approve" in answers && answers.approve ? "已批准执行命令…" : "已拒绝执行")
          : "已提交答复，继续执行…";
      await transcript();
    }
    async function openArtifactInEditor(content: string, fileName: string) {
      try {
        const ok = await desk.openEditorWithText(content, fileName);
        notice.value = ok ? `已在文本编辑器中打开 ${fileName}` : "未能打开文本编辑器，请稍后重试。";
      } catch (err) {
        fail(err);
      }
    }
    function refresh() {
      if (loading) return loading;
      loading = (async () => {
        const [data, host] = await Promise.all([
          client.discover(),
          hostLocations.value.candidates.length
            ? Promise.resolve(hostLocations.value)
            : client.discoverHostLocations(),
          desk.loadAudit(),
        ]);
        if (disposed) return;
        info.value = data;
        hostLocations.value = host;
        if (!data.endpoints.includes(model.value)) model.value = "";
        const pool = model.value
          ? data.bindings.filter(b => matchesEndpointBinding(b, model.value))
          : data.bindings;
        const nextBinding = (selectedRoomId.value ? data.bindings.find(b => b.roomId === selectedRoomId.value) : undefined)
          ?? pool[0]
          ?? data.bindings[0];
        if (nextBinding?.key !== current.value?.key) {
          workspaces.value = [];
          workspaceConfig.value = null;
          agentAbilities.value = [];
          compactionStatus.value = null;
          clearDraftAttachments();
          clearHistoryAttachments();
          clearQueuedMessages();
          invalidateMentionIndex();
          mentionedFiles.value = [];
          turnArtifacts.clear();
          turnSteps.clear();
          handledTakeoverTurns.clear();
          syncedCompactionTurns.clear();
          activeBranchId.value = "";
          rawBranchTurns.value = [];
          usageSummary.value = null;
          dismissedPressureKey.value = "";
          pinnedToBottom.value = true;
          showScrollBottom.value = false;
        }
        current.value = nextBinding;
        draftNewSession.value = false;
        if (nextBinding) {
          selectedRoomId.value = nextBinding.roomId;
          localStorage.setItem(roomKey, nextBinding.roomId);
        }
        turns.value = [];
        if (current.value) {
          await Promise.all([
            transcript(),
            loadInheritedHistory(current.value),
            loadWorkspaceState(current.value),
            loadCompactionStatus(current.value),
          ]);
          ensureRoomStream(current.value);
        }
        void loadSessionSummaries(data.bindings);
      })().finally(() => { loading = undefined; });
      return loading;
    }
    function applyTranscriptSnapshot(
      binding: SubjectRoomBinding,
      snapshot: Awaited<ReturnType<typeof client.readRoomTranscript>>,
    ) {
      humanInputEnabled.value = snapshot.humanInputEnabled;
      attachmentsEnabled.value = snapshot.attachmentsEnabled;
      roomReadOnly.value = snapshot.readOnly;
      const list = snapshot.turns;
      const prevSig = transcriptSignature(turns.value);
      const nextSig = transcriptSignature(list);
      const changed = prevSig !== nextSig;
      turns.value = list;
      for (const item of list) {
        if (item.turn_id && item.preview?.reasoning) {
          turnReasoningCache.set(item.turn_id, item.preview.reasoning);
          if (turnReasoningCache.size > 40) {
            const oldest = turnReasoningCache.keys().next().value;
            if (oldest !== undefined) turnReasoningCache.delete(oldest);
          }
        }
      }
      updateSummaryFromTurns(binding.roomId, list, inheritedTurns.value.length);
      for (const item of list) {
        if (isSupplementDelivery(item)) continue;
        if (item.human_input?.kind === "workspace_write") {
          pendingWriteHints.set(item.turn_id, {
            filePath: item.human_input.file_path,
            bytes: item.human_input.bytes,
          });
        }
        if (item.state === "completed" && item.tool_calls.some((tc) =>
          (tc.name === "write_file" || tc.name === "edit_file") && tc.state === "completed",
        )) {
          void verifyTurnArtifacts(binding, item);
        }
      }
      if (changed) { notice.value = ""; scroll(); }
      const settledLatest = [...list].reverse().find((item) =>
        !isSupplementDelivery(item) && item.state === "completed" && Boolean(item.turn_id),
      );
      if (settledLatest && !syncedCompactionTurns.has(settledLatest.turn_id)) {
        syncedCompactionTurns.add(settledLatest.turn_id);
        void loadCompactionStatus(binding);
      }
      const waitingHitl = [...list].reverse().find((item) =>
        !isSupplementDelivery(item) && item.state === "paused" && item.error === "WAITING_HUMAN_INPUT" && item.human_input,
      );
      if (waitingHitl) {
        dismiss();
        expanded.value = true;
        void nextTick(() => scroll());
        return;
      }
      const latestCompleted = [...list].reverse().find((item) =>
        !isSupplementDelivery(item) && item.state === "completed" && Boolean(item.reply),
      );
      if (!latestCompleted?.reply || handledTakeoverTurns.has(latestCompleted.turn_id)) return;
      handledTakeoverTurns.add(latestCompleted.turn_id);
      const request = requests.get(latestCompleted.requestId);
      const { plan, prose } = parseTakeoverPlan(latestCompleted.reply.text, latestCompleted.turn_id);
      if (!request || request.mode === "chat") return;
      if (plan || latestCompleted.tool_calls.length > 0 || prose.length > 450) {
        dismiss();
        expanded.value = true;
        void nextTick(() => feed.value?.lastElementChild?.scrollIntoView({ block: "start" }));
      }
      if (!plan || stopped || mode.value === "approve" || request.mode !== mode.value) return;
      const state = desk.ensurePlanState(plan, latestCompleted.turn_id);
      if (state.status !== "pending") return;
      // 未声明的操作不能靠模型生成的名称获得自动批准。
      if (state.steps.some(step => {
        const spec = desktop.value.capabilities[step.target]?.find(a => a.name === step.action);
        if (!spec) return true;
        return mode.value === "auto" && (spec.risk === "destructive" ||
          ["write_document", "replace_selection", "transfer_text", "close_window"].includes(step.action));
      })) return;
      void execute(plan, latestCompleted);
    }
    async function transcript() {
      const binding = current.value;
      if (!binding || disposed) return;
      const seq = ++revision;
      window.clearTimeout(timer);
      try {
        const snapshot = await client.readRoomTranscript(binding.projectId, binding.roomId);
        if (disposed || current.value !== binding || seq !== revision) return;
        applyTranscriptSnapshot(binding, snapshot);
      } catch (err) {
        fail(err);
      } finally {
        if (!disposed && seq === revision) {
          if (waiting.value && !streamHealthy) timer = window.setTimeout(() => void transcript(), 650);
          else if (!waiting.value) maybeDrainQueue();
        }
      }
    }

    watch(() => props.open, open => {
      dismiss();
      if (!open) {
        closeRoomStream();
        closeProjectModal(false);
        voice.cancel();
        if (!busy.value) { expanded.value = false; draftNewSession.value = false; activeRequest.value = ""; activeTurnId.value = ""; }
        previousFocus?.focus({ preventScroll: true });
        return;
      }
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!desk.contextChips.value.length && desktop.value.frontWindow?.appId === "editor") {
        const selection = desk.editorSelection();
        if (typeof selection === "string" && selection.trim()) {
          desk.addContextChip({ sourceApp: "editor", sourceTitle: "文本编辑器", label: "选区", text: selection });
        }
      }
      if (!busy.value) { notice.value = ""; void refresh().catch(fail); }
      focus();
      scroll();
    });
    watch(desk.contextChips, chips => {
      if (chips.length) { dismiss(); focus(); }
    });
    watch(draft, value => {
      slashDismissed.value = false;
      slashIndex.value = 0;
      mentionDismissed.value = false;
      mentionIndex.value = 0;
      if (value.startsWith("/") && current.value && !compactionStatus.value) {
        void loadCompactionStatus(current.value);
      }
    });
    watch(mentionTrigger, (trigger) => {
      mentionIndex.value = 0;
      if (trigger) void ensureMentionIndex();
    });
    onUnmounted(() => {
      disposed = true;
      closeRoomStream();
      lifetime.abort();
      desk.stopTakeover();
      window.clearTimeout(timer);
      window.clearTimeout(compactionTimer);
      window.clearTimeout(copyTurnTimer);
      clearDraftAttachments();
      clearHistoryAttachments();
    });

    async function abortCurrentTurnQuietly(): Promise<void> {
      if (desk.isRunning.value) desk.stopTakeover();
      const binding = current.value;
      const turn = runningTurn.value;
      if (!binding || !turn) return;
      let target = turn;
      if (!target.turn_id) {
        for (let attempt = 0; attempt < 15 && !target.turn_id; attempt += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 80));
          await transcript();
          const latest = turns.value.find((item) => item.delivery_id === turn.delivery_id);
          if (disposed || current.value !== binding || !latest || !ACTIVE.has(latest.state)) return;
          target = latest;
        }
      }
      if (!target.turn_id) return;
      try {
        await client.abortTurn(binding, target);
      } catch (err) {
        const code = err instanceof Error && "code" in err ? String(err.code) : "";
        await transcript();
        const latest = turns.value.find((item) => item.delivery_id === target.delivery_id);
        if (disposed || current.value !== binding || !latest || !ACTIVE.has(latest.state)) return;
        if (
          (code === "STALE_DELIVERY" || (err instanceof Error && err.message === "STALE_DELIVERY"))
          && latest.turn_id
          && (latest.turn_id !== target.turn_id || latest.instance_id !== target.instance_id || latest.generation !== target.generation)
        ) {
          await client.abortTurn(binding, latest).catch(() => {});
        }
      }
      for (let attempt = 0; attempt < 25; attempt += 1) {
        await transcript();
        const latest = turns.value.find((item) => item.delivery_id === target.delivery_id);
        if (disposed || current.value !== binding || !latest || !ACTIVE.has(latest.state)) return;
        await new Promise((resolve) => window.setTimeout(resolve, 80));
      }
    }

    async function send(followup?: string, options?: SendOptions) {
      const fromOverride = options?.overrideText !== undefined
        || options?.overrideAttachments !== undefined
        || options?.overrideMentions !== undefined;
      const rawText = (followup ?? options?.overrideText ?? draft.value).trim();
      const attached = followup
        ? []
        : options?.overrideAttachments !== undefined
          ? options.overrideAttachments
          : readyAttachments.value;
      const activeMentions = followup
        ? []
        : options?.overrideMentions !== undefined
          ? options.overrideMentions
          : mentionedFiles.value;
      const text = rawText || (activeMentions.length > 0
        ? `请查看引用的文件：${activeMentions.map((m) => m.relativePath).join("、")}`
        : "");
      if ((!text && !attached.length) || sending.value || stopping.value || disposed) return;
      if (!followup && !fromOverride && !attached.length && !activeMentions.length) {
        const slash = parseSlashCommand(text);
        if (slash) {
          if (waiting.value) {
            notice.value = "当前轮次执行中，请待完成或停止后再使用快捷命令。";
            return;
          }
          await runSlashCommand(slash.id);
          return;
        }
      }
      if (!followup && !fromOverride && (uploadingAttachments.value || failedAttachments.value)) {
        attachmentError.value = uploadingAttachments.value ? "请等待附件上传完成。" : "请先重试或移除失败的附件。";
        return;
      }
      const shouldInterrupt = Boolean(options?.interrupt && (waiting.value || desk.isRunning.value));
      sending.value = true;
      error.value = notice.value = attachmentError.value = "";
      if (!followup) {
        drainPausedByStop = false;
        rounds = 0;
      }
      const prevDraft = !followup && !fromOverride ? draft.value : "";
      const prevMentions = !followup && !fromOverride ? [...activeMentions] : [];
      if (!followup && !fromOverride && shouldInterrupt) {
        draft.value = "";
        draftCaret.value = 0;
        if (attached.length) clearDraftAttachments();
        if (activeMentions.length) mentionedFiles.value = [];
        dismiss();
      }
      const requestId = crypto.randomUUID();
      try {
        await loading;
        if (disposed) return;
        if (shouldInterrupt) {
          stopped = true;
          await abortCurrentTurnQuietly();
          if (disposed) return;
        }
        stopped = false;
        const binding = draftNewSession.value
          ? await materializeDraftSession(text)
          : await ensureSessionBinding();
        if (disposed) return;
        if (binding.phase !== "ready") {
          const phase = await client.startAgent(binding.projectId, binding.agentId);
          current.value = { ...binding, phase };
        }
        const needToolsSync = !toolSummary.value.readBound
          || !toolSummary.value.writeBound
          || !toolSummary.value.editBound
          || (shellEnabled.value !== toolSummary.value.shellBound);
        if (selectedLocationId.value === "computer" && (!workspaceReady.value || needToolsSync)) {
          await ensureHostComputerReady(current.value ?? binding, true);
        } else if (workspaceReady.value && needToolsSync) {
          await ensureBoundWorkspaceTools(current.value ?? binding, true);
        }
        if (disposed || stopped) return;
        const chips = followup || fromOverride ? [] : desk.contextChips.value;
        const budget = 3810 - new TextEncoder().encode(JSON.stringify(text)).length;
        const context = (text || chips.length > 0 || activeMentions.length > 0)
          ? buildDesktopContextPreamble(desk.inspectDesktop(), chips, budget, workspacePromptContext(activeMentions))
          : "";
        const payload = context ? (text ? text + "\n\n" + context : context) : text;
        if (payload && new TextEncoder().encode(JSON.stringify(payload)).length > 3850) {
          throw new Error("这段内容太长，请缩短指令或分段发送。");
        }
        const blocks = attached.length ? buildMessageBlocks(payload, attached) : undefined;
        const canReplace = !attached.length && !activeMentions.length && chips.length === 1
          && chips[0]?.sourceApp === "editor" && chips[0].text === desk.editorSelection();
        const target = { validate: desk.captureTargets(), mode: mode.value, canReplace };
        const activeBinding = current.value ?? binding;
        const retryKey = blocks ? JSON.stringify(blocks) : payload;
        const same = retry?.key === activeBinding.key && retry.payload === retryKey ? retry : undefined;
        const id = same?.requestId ?? requestId;
        activeRequest.value = id;
        if (!same) requests.set(id, target);
        if (requests.size > 40) requests.delete(requests.keys().next().value!);
        retry = { key: activeBinding.key, payload: retryKey, requestId: id };
        await client.sendMessage({
          projectId: activeBinding.projectId, roomId: activeBinding.roomId, agentId: activeBinding.agentId,
          ...(blocks ? { blocks } : { text: payload }),
          clientRequestId: id,
          purpose: "task",
        });
        retry = undefined;
        if (!followup) {
          const prevTurnsCount = turns.value.length;
          const prevSummary = sessionSummaries.get(activeBinding.roomId);
          sessionSummaries.set(activeBinding.roomId, {
            title: prevSummary?.title || text,
            turnCount: Math.max(1, prevSummary?.turnCount ?? 0),
            loaded: true,
          });
          if (!info.value.bindings.some((b) => b.roomId === activeBinding.roomId)) {
            info.value = { ...info.value, bindings: [activeBinding, ...info.value.bindings] };
          }
          if (!fromOverride && !shouldInterrupt) {
            if (draft.value.trim() === rawText) { draft.value = ""; draftCaret.value = 0; }
            if (attached.length) clearDraftAttachments();
            if (activeMentions.length) mentionedFiles.value = [];
            dismiss();
          }
          chips.forEach(chip => desk.removeContextChip(chip.id));
          if (prevTurnsCount === 0 && text && /^桌面会话 · \d{2}:\d{2}(:\d{2})?( · .+)?$/.test(activeBinding.roomName)) {
            const ep = extractBindingEndpoint(activeBinding, info.value.endpoints);
            const cleanTitle = text.replace(/\s+/g, " ").trim().slice(0, 24);
            const nextRoomName = ep ? `桌面会话 · ${cleanTitle} · ${ep}` : `桌面会话 · ${cleanTitle}`;
            void client.renameRoom(activeBinding.projectId, activeBinding.roomId, nextRoomName)
              .then(() => client.discover())
              .then((fresh) => {
                if (disposed) return;
                info.value = fresh;
                const updated = fresh.bindings.find((b) => b.roomId === activeBinding.roomId);
                if (updated && current.value?.roomId === activeBinding.roomId) current.value = updated;
              })
              .catch(() => {});
          }
        }
        await transcript();
        ensureRoomStream(activeBinding);
        scroll(true);
      } catch (err) {
        if (options?.restoreToQueueOnError && (rawText || attached.length || activeMentions.length)) {
          queuedMessages.value = [
            { id: crypto.randomUUID(), text: rawText, attachments: [...attached], mentions: [...activeMentions] },
            ...queuedMessages.value,
          ];
          drainPausedByStop = true;
        } else if (!followup && !fromOverride && shouldInterrupt) {
          if (!draft.value && prevDraft) draft.value = prevDraft;
          restoreReadyAttachments(attached);
          if (prevMentions.length && !mentionedFiles.value.length) mentionedFiles.value = prevMentions;
        }
        if (err instanceof TypeError && retry) error.value = "暂未收到发送回执，重新发送同一条消息可安全重试。";
        else fail(err);
      } finally {
        sending.value = false;
        if (!followup && props.open && !menu.value) focus();
      }
    }

    async function execute(plan: TakeoverPlan, turn: SubjectTurn, index?: number) {
      if (desk.isRunning.value || disposed) return;
      stopped = false;
      void nextTick(() => feed.value?.querySelector(".is-running")?.closest(".jx-plan")?.scrollIntoView({ block: "start" }));
      const result = await desk.runPlan(plan, turn.turn_id, index, requests.get(turn.requestId)?.validate);
      if (stopped || disposed || index !== undefined || !plan.continueAfter || result.status !== "executed") {
        if (!stopped && !disposed) maybeDrainQueue();
        return;
      }
      if (++rounds > 4) { notice.value = "已完成四轮操作，请确认结果后再继续。"; return; }
      const lines = result.steps.map(s => s.target + "." + s.action + " " + s.summary
        + (s.data ? " " + JSON.stringify(s.data).slice(0, 500) : ""));
      await send("[桌面执行回执] " + lines.join("\n") + "\n请基于结果继续或总结。");
    }
    async function stop() {
      stopped = true;
      drainPausedByStop = true;
      if (desk.isRunning.value) { desk.stopTakeover(); return; }
      const turn = runningTurn.value;
      if (!current.value || !turn || stopping.value) return;
      stopping.value = true;
      try {
        const binding = current.value;
        let target = turn;
        if (!target.turn_id) {
          for (let attempt = 0; attempt < 10 && !target.turn_id; attempt += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 100));
            await transcript();
            const latest = turns.value.find((item) => item.delivery_id === turn.delivery_id);
            if (disposed || current.value !== binding || !latest || !ACTIVE.has(latest.state)) return;
            target = latest;
          }
        }
        if (!target.turn_id) return;
        try {
          await client.abortTurn(binding, target);
        } catch (err) {
          const code = err instanceof Error && "code" in err ? String(err.code) : "";
          if (code !== "STALE_DELIVERY" && !(err instanceof Error && err.message === "STALE_DELIVERY")) throw err;
          // 用户可能在排队转为执行的瞬间按下停止。只对同一条投递的新代次重试。
          await transcript();
          const latest = turns.value.find((item) => item.delivery_id === target.delivery_id);
          if (disposed || current.value !== binding || !latest || !ACTIVE.has(latest.state) || !latest.turn_id) return;
          if (latest.turn_id === target.turn_id && latest.instance_id === target.instance_id
            && latest.generation === target.generation) throw err;
          await client.abortTurn(binding, latest);
        }
      } catch (err) {
        fail(err);
      } finally {
        await transcript();
        stopping.value = false;
      }
    }

    function planView(plan: TakeoverPlan, turn: SubjectTurn) {
      const state = desk.ensurePlanState(plan, turn.turn_id);
      const running = desk.runningPlanId.value === plan.id;
      const partialUndo = state.steps.some(s => s.status === "done" && !s.canUndo && s.risk !== "read");
      const status = state.status === "undone" && partialUndo ? "已撤销（部分保留）" : labels[state.status];
      const pending = state.steps.some(s => s.status === "pending" || s.status === "failed");
      const needsOriginalContext = plan.steps.some((step) =>
        step.action === "replace_selection"
        || step.action === "transfer_text"
        || (
          step.target === "desktop"
          && !step.args.app
          && !step.args.window_id
          && ["focus_window", "maximize_window", "minimize_window", "close_window", "new_tab"].includes(step.action)
        ),
      );
      const contextExpired = needsOriginalContext && !requests.has(turn.requestId);
      const canRun = pending && ["pending", "partial", "failed"].includes(state.status) && !contextExpired;
      const settled = ["executed", "rejected", "undone"].includes(state.status);
      const canUndo = !running && desk.canUndo(plan.id);
      const isExpanded = !settled || expandedPlans.has(plan.id);
      const action = (title: string, click: () => void, primary = false) =>
        h("button", { type: "button", class: primary ? "jx-primary" : "", disabled: busy.value, onClick: click }, title);

      function togglePlan() {
        if (expandedPlans.has(plan.id)) expandedPlans.delete(plan.id);
        else expandedPlans.add(plan.id);
      }

      if (state.status === "executed" && !canUndo) return null;

      if (settled || running) {
        const planGlyph = running
          ? h(ActivityDots)
          : h("span", {
            class: ["jx-step-status-ico", state.status === "executed" ? "is-done" : "is-muted"],
            "aria-hidden": "true",
          }, [icon(state.status === "undone" ? "undo" : state.status === "rejected" ? "close" : "check")]);
        return h("section", {
          class: ["jx-plan", "is-compact", running && "is-running"],
          "aria-label": "桌面接管操作计划",
        }, [
          h("div", { class: "jx-plan-bar" }, [
            h("button", {
              type: "button",
              class: "jx-plan-toggle",
              "aria-expanded": isExpanded && settled,
              onClick: settled ? togglePlan : undefined,
            }, [
              planGlyph,
              h("span", { class: "jx-plan-title", title: plan.summary }, plan.summary),
              h("small", { class: "jx-plan-status" }, status),
              settled && h("span", { class: "jx-steps-caret" }, [icon(isExpanded ? "chevronDown" : "chevronRight")]),
            ]),
            canUndo && h("button", {
              type: "button",
              class: "jx-plan-undo",
              disabled: busy.value,
              onClick: () => void desk.undoPlan(plan.id),
            }, partialUndo ? "仅撤销可恢复的操作" : "撤销本批操作"),
          ]),
          settled && isExpanded && h("ol", { class: "jx-plan-list" }, state.steps.map((step) => {
            const { appLabel, actionLabel } = humanizeStep(step, desktop.value.capabilities);
            return h("li", { class: "is-" + step.status }, [
              h("span", { class: "jx-step-dot", "aria-hidden": "true" }),
              h("div", [
                h("span", { class: "jx-plan-step-name" }, appLabel + " · " + displayAction(actionLabel)),
                step.summary && h("small", displayAction(step.summary)),
              ]),
            ]);
          })),
        ]);
      }

      return h("section", {
        class: ["jx-plan", "is-action", state.status === "failed" && "is-failed"],
        "aria-label": "桌面接管操作计划",
      }, [
        h("div", { class: "jx-plan-head" }, [
          h("strong", plan.summary),
          h("small", status),
        ]),
        h("ol", { class: "jx-plan-list" }, state.steps.map((step, i) => {
          const { appLabel, actionLabel } = humanizeStep(step, desktop.value.capabilities);
          const args = plan.steps[i]?.args ?? {};
          const detail = Object.values(args).map(v => typeof v === "object" ? JSON.stringify(v) : String(v)).join(" · ");
          const preview = typeof args.text === "string" || step.risk === "destructive";
          return h("li", { class: "is-" + step.status }, [
            h("span", { class: "jx-step-dot", "aria-hidden": "true" }),
            h("div", [
              h("span", { class: "jx-plan-step-name" }, appLabel + " · " + displayAction(actionLabel)),
              (step.summary || step.reason) && h("small", displayAction(step.summary || step.reason)),
              detail && preview && h("details", { open: canRun },
                [h("summary", "查看内容"), h("p", detail)]),
              step.risk === "destructive" && h("b", "敏感操作，请确认影响范围"),
            ]),
            canRun && state.steps.length > 1 && step.status === "pending" &&
              action("单步执行", () => void execute(plan, turn, step.index)),
          ]);
        })),
        pending && contextExpired && h("small", "原窗口或选区上下文已失效，请重新发送任务。"),
        (canRun || state.status === "pending" || canUndo) && h("footer", [
          canRun && action(state.status === "pending" ? "批准并执行" : "继续执行", () => void execute(plan, turn), true),
          state.status === "pending" && action("拒绝", () => void desk.rejectPlan(plan, turn.turn_id)),
          canUndo && action(partialUndo ? "仅撤销可恢复的操作" : "撤销本批操作", () => void desk.undoPlan(plan.id)),
        ]),
      ]);
    }

    function turnView(turn: SubjectTurn, inherited = false) {
      const split = splitMessageContext(turn.text);
      const hasAttachmentBlocks = turn.blocks.some((b) => b.type !== "text");
      const supplement = isSupplementDelivery(turn);

      if (supplement) {
        return h("article", { key: turn.delivery_id || turn.turn_id, class: "jx-turn-supplement" }, [
          !split.observation && (split.userText || hasAttachmentBlocks) && h("div", { class: "jx-query" }, [
            split.userText && h("p", split.userText),
            hasAttachmentBlocks && h(TurnAttachmentBadges, {
              blocks: turn.blocks,
              loaded: loadedAttachments,
              onLoad: loadHistoryAttachment,
            }),
          ]),
          turn.error && h("p", { role: "alert" }, errorLabel(turn.error)),
        ]);
      }

      const isQueuedBehind = turn.state === "pending"
        && Boolean(runningTurn.value && runningTurn.value.delivery_id !== turn.delivery_id);
      if (isQueuedBehind) {
        return h("article", { key: turn.delivery_id || turn.turn_id, class: "jx-turn-queued" }, [
          !split.observation && (split.userText || hasAttachmentBlocks) && h("div", { class: "jx-query" }, [
            split.userText && h("p", split.userText),
            hasAttachmentBlocks && h(TurnAttachmentBadges, {
              blocks: turn.blocks,
              loaded: loadedAttachments,
              onLoad: loadHistoryAttachment,
            }),
          ]),
        ]);
      }

      const parsed = parseTakeoverPlan(turn.reply?.text ?? "", turn.turn_id);
      const request = requests.get(turn.requestId);
      const chatOnly = request?.mode === "chat";
      const replacement: TakeoverPlan = {
        id: turn.turn_id + ":selection", summary: "替换原选区", continueAfter: false,
        steps: [{ action: "replace_selection", target: "editor", args: { text: parsed.prose }, reason: "使用这条回复替换选区" }],
      };
      const applied = desk.planStates.get(replacement.id);
      const waitingInput = turn.state === "paused" && turn.error === "WAITING_HUMAN_INPUT" && turn.human_input;
      const manuallyPaused = turn.state === "paused" && !waitingInput;
      const isActive = ACTIVE.has(turn.state);
      const livePreview = isActive && turn.preview ? turn.preview : null;
      const streamParts = livePreview ? splitStreamingPreview(livePreview.text) : null;
      const reasoningSource = livePreview?.reasoning
        || (turn.state === "completed" ? turnReasoningCache.get(turn.turn_id) ?? "" : "");
      const reasoningStages = reasoningSource ? extractReasoningStages(reasoningSource) : [];
      const isLiveReasoning = Boolean(livePreview?.reasoning);
      const latestStageTitle = reasoningStages.at(-1)?.title ?? "";
      const hasLiveOutput = Boolean(streamParts?.prose || livePreview?.reasoning);
      const liveToolLabels = livePreview?.tool_names.length
        ? livePreview.tool_names.map(toolDisplayName)
        : [];
      const planningLabel = streamParts?.planningActions
        ? (streamParts.actionSummary
          ? `正在准备：${streamParts.actionSummary}${streamParts.actionBytes >= 256 ? `（${formatBytes(streamParts.actionBytes)}）` : ""}`
          : `正在规划桌面操作${streamParts.actionBytes >= 256 ? `（${formatBytes(streamParts.actionBytes)}）` : "…"}`)
        : "";
      const artifacts = turnArtifacts.get(turn.turn_id) ?? [];
      const canFork = expanded.value && turn.state === "completed" && Boolean(turn.turn_id) && !draftNewSession.value;
      const isForkingThis = forkingTurnId.value === turn.turn_id;
      const isCopiedThis = copiedTurnId.value === turn.turn_id;
      const showCopy = Boolean(parsed.prose);
      const showReplace = !inherited && !parsed.plan && Boolean(parsed.prose) && Boolean(request?.canReplace) && !applied;
      return h("article", {
        key: `${inherited ? "inh:" : ""}${turn.delivery_id || turn.turn_id}`,
        class: inherited ? "jx-turn-inherited" : undefined,
      }, [
        expanded.value && !split.observation && (split.userText || hasAttachmentBlocks) && h("div", { class: "jx-query" }, [
          split.userText && h("p", split.userText),
          hasAttachmentBlocks && h(TurnAttachmentBadges, {
            blocks: turn.blocks,
            loaded: loadedAttachments,
            onLoad: loadHistoryAttachment,
          }),
        ]),
        manuallyPaused && h("section", { class: "jx-paused", role: "region", "aria-label": "已暂停的轮次" }, [
          h("div", [h("strong", "本轮已暂停"), h("small", "可以继续执行，或中止后重新发送任务。")]),
          h("footer", [
            h("button", {
              type: "button", class: "jx-primary", disabled: turnActionBusy.value,
              onClick: () => void runTurnControl(turn, "resume"),
            }, [icon("play"), "继续执行"]),
            h("button", {
              type: "button", disabled: turnActionBusy.value,
              onClick: () => void runTurnControl(turn, "abort"),
            }, "中止轮次"),
          ]),
        ]),
        turn.tool_calls.length > 0 && h(ToolCallsStrip, {
          calls: turn.tool_calls,
          active: isActive,
          waitingInput: Boolean(waitingInput),
          steps: turnSteps.get(turn.turn_id)?.items,
          stepsLoading: Boolean(turnSteps.get(turn.turn_id)?.loading),
          onLoadSteps: () => void loadTurnSteps(turn),
        }),
        waitingInput && waitingInput.kind !== "ask" && h(NativeHumanInputCard, {
          request: waitingInput,
          canRespond: humanInputEnabled.value && !roomReadOnly.value,
          onRespond: (answers) => respondToHumanInput(turn, answers),
        }),
        reasoningStages.length > 0 && h("details", {
          class: ["jx-thinking", !isLiveReasoning && "is-settled"],
          open: isLiveReasoning && !streamParts?.prose,
        }, [
          h("summary", [
            icon("spark"),
            h("span", { class: "jx-think-head-label" }, isLiveReasoning && !streamParts?.prose
              ? (latestStageTitle ? `正在思考 · ${latestStageTitle}` : "正在思考…")
              : (reasoningStages.length > 1 ? `思考过程 · ${reasoningStages.length} 步` : "思考过程")),
            isLiveReasoning && !streamParts?.prose && reasoningStages.length > 1 && h("small", { class: "jx-think-count" }, `${reasoningStages.length} 步`),
            h("span", { class: "jx-steps-caret" }, [icon("chevronRight")]),
          ]),
          h("ol", { class: "jx-think-stages" }, reasoningStages.map((stage, stageIdx) => {
            const isCurrentStage = isLiveReasoning && !streamParts?.prose && stageIdx === reasoningStages.length - 1;
            return h("li", { key: stageIdx, class: isCurrentStage ? "is-current" : undefined }, [
              h("span", { class: "jx-think-dot", "aria-hidden": "true" }),
              h("div", { class: "jx-think-stage-body" }, [
                h("strong", stage.title),
                stage.detail && h("p", stage.detail),
              ]),
            ]);
          })),
        ]),
        streamParts?.prose && !parsed.prose && h(MarkdownContent, { text: streamParts.prose, streaming: true }),
        isActive && (turn.tool_calls.length === 0
          ? (!hasLiveOutput || streamParts?.planningActions || liveToolLabels.length > 0)
          : (streamParts?.planningActions || liveToolLabels.length > 0)) && h("div", { class: "jx-turn-status" }, [
          h(ActivityDots),
          h("span", { role: "status" }, turn.state === "pausing" ? "正在暂停当前轮次…"
            : turn.state === "resume_queued" ? "正在恢复执行…"
              : planningLabel ? planningLabel
                : liveToolLabels.length > 0 ? `正在调用 ${liveToolLabels.join("、")}…`
                  : "九夏正在思考…"),
        ]),
        turn.error === "TURN_ABORTED" ? h("small", "已停止生成")
          : turn.error && !waitingInput && !manuallyPaused && h("div", [
            h("p", { role: "alert" }, errorLabel(turn.error)),
            !split.observation && split.userText && h("button", {
              class: "jx-copy", disabled: composerLocked.value || Boolean(draft.value),
              onClick: () => {
                draft.value = split.userText;
                if (split.quoteCount) notice.value = "已恢复问题，请重新确认要引用的选区。";
                focus();
              },
            }, "放回输入框"),
            turn.error.startsWith("MODEL_") && h("button", {
              class: "jx-copy", onClick: () => { showModels(); },
            }, "查看模型设置"),
          ]),
        parsed.prose && h(MarkdownContent, { text: parsed.prose }),
        parsed.parseError && h("p", { role: "alert" }, parsed.parseError),
        ...artifacts.map((artifact) => h(ArtifactPreviewCard, {
          key: `${turn.turn_id}:${artifact.filePath}`,
          artifact,
          defaultOpen: false,
          onReverify: () => { if (current.value) void verifyTurnArtifacts(current.value, turn, true); },
          onOpenInEditor: (content, fileName) => void openArtifactInEditor(content, fileName),
          onCopy: async (content) => {
            try { await navigator.clipboard.writeText(content); notice.value = "已复制文件内容"; }
            catch { error.value = "复制失败，请手动选择文本。"; }
          },
        })),
        parsed.plan && !chatOnly && planView(parsed.plan, turn),
        parsed.plan && chatOnly && h("small", "当前仅对话，未执行桌面操作。"),
        applied && planView(replacement, turn),
        (showCopy || showReplace || canFork) && h("div", { class: "jx-msg-actions" }, [
          showCopy && h("button", {
            type: "button",
            class: ["jx-msg-icon-btn", isCopiedThis && "is-active"],
            "aria-label": isCopiedThis ? "已复制" : "复制",
            "data-tip": isCopiedThis ? "已复制" : "复制回复",
            onClick: async () => {
              try {
                await navigator.clipboard.writeText(parsed.prose);
                copiedTurnId.value = turn.turn_id;
                window.clearTimeout(copyTurnTimer);
                copyTurnTimer = window.setTimeout(() => {
                  if (copiedTurnId.value === turn.turn_id) copiedTurnId.value = "";
                }, 1600);
              } catch {
                error.value = "复制失败，请手动选择文本。";
              }
            },
          }, [icon(isCopiedThis ? "check" : "copy")]),
          canFork && h("button", {
            type: "button",
            class: ["jx-msg-icon-btn", "jx-fork-btn", isForkingThis && "is-busy"],
            disabled: busy.value,
            "aria-label": "从此轮分叉",
            "data-tip": isForkingThis ? "正在分叉…" : "从此轮分叉",
            onClick: () => void forkFromTurn(turn),
          }, [icon("fork")]),
          showReplace && h("button", {
            type: "button",
            class: "jx-copy",
            disabled: busy.value,
            onClick: () => void execute(replacement, turn),
          }, "用回复替换选区"),
        ]),
      ]);
    }

    const voice = useDictation(draft, error, focus);
    const display = shallowRef<Awaited<ReturnType<typeof client.modelDisplay>>>();
    watch(current, async (binding, _, cleanup) => {
      display.value = undefined;
      if (!binding) return;
      let stale = false;
      cleanup(() => { stale = true; });
      // 展示信息加载失败时仍可通过端点名进行对话。
      const detail = await client.modelDisplay(binding).catch(() => undefined);
      if (!stale) display.value = detail;
    });
    const endpoint = computed(() => display.value?.endpoint || model.value ||
      info.value.endpoints.find(ep => current.value?.roomName.endsWith(" · " + ep.slice(0, 80))) ||
      (current.value ? "自动选择" : info.value.endpoints[0] || "选择模型"));
    const locked = computed(() => busy.value || voice.listening.value);
    const permission = computed(() => mode.value === "full" ? "完全访问" : mode.value === "auto" ? "帮我批准" : "请求批准");

    function toggleView() {
      dismiss();
      expanded.value = !expanded.value;
      if (expanded.value && historyOpen.value) void loadSessionSummaries(info.value.bindings);
      focus();
      scroll(true);
    }
    function trigger(id: NonNullable<typeof menu.value>, label: string, disabled = false) {
      return {
        type: "button", "aria-label": label, "aria-expanded": menu.value === id, "aria-haspopup": "dialog",
        disabled, onClick: (event: MouseEvent) => {
          if (id === "location") locationSearch.value = "";
          if (id === "project") workspaceError.value = "";
          if (id === "model" && current.value && !draftNewSession.value) {
            void loadAgentUsage(current.value);
            void loadCompactionStatus(current.value);
          }
          void show(id, event.currentTarget as HTMLElement);
        },
      };
    }
    function chooseModel(value: string) {
      dismiss();
      if (value !== model.value) {
        model.value = value;
        localStorage.setItem(modelKey, value);
        selectedRoomId.value = "";
        localStorage.removeItem(roomKey);
        activeRequest.value = "";
        activeTurnId.value = "";
        void refresh().catch(fail);
      }
      focus();
    }
    function options() {
      const id = menu.value;
      if (!id) return null;
      const titles = {
        approval: "操作审批", model: "选择模型", voice: "语音输入",
        location: "工作位置", project: "选择项目",
      };
      const locNeedle = locationSearch.value.trim().toLowerCase();
      const showComputerItem = !locNeedle || HOST_LOCATION_NAME.includes(locNeedle)
        || (hostLocations.value.defaultPath.toLowerCase().includes(locNeedle));
      const filteredProjects = projectMounts.value.filter((m) =>
        !locNeedle || m.name.toLowerCase().includes(locNeedle) || m.path.toLowerCase().includes(locNeedle),
      );
      const button = (glyph: Parameters<typeof icon>[0], label: string, click: () => void, disabled = false) =>
        h("button", { type: "button", disabled, onClick: click, class: "jx-item" }, [icon(glyph), label]);
      return h("div", { ref: popup, popover: "manual", class: ["jx-popup", "jx-popup-" + id],
        role: "dialog", tabindex: -1, "aria-label": titles[id] }, [
        id === "approval" && h("fieldset", { class: "jx-approval", disabled: locked.value, "aria-label": "桌面操作审批" }, [
          h("details", [
            h("summary", [h("span", "应如何批准九夏操作？"), h("span", "了解更多")]),
            h("small", "仅适用于九夏桌面已接入的功能。刷新后恢复「请求批准」。"),
          ]),
          ...approvalOptions.map(option => h("label", { key: option.id, class: "jx-" + option.id }, [
            h("input", { type: "radio", name: "jx-approval", value: option.id,
              checked: mode.value === option.id, "aria-label": option.title,
              onClick: () => { mode.value = option.id; dismiss(); focus(); },
              onKeydown: (e: KeyboardEvent) => {
                const radio = e.currentTarget as HTMLInputElement;
                if (e.key === "Enter") { e.preventDefault(); radio.click(); return; }
                if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
                e.preventDefault();
                const radios = Array.from(popup.value!.querySelectorAll<HTMLInputElement>("input"));
                const step = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1;
                radios[(radios.indexOf(radio) + step + radios.length) % radios.length]?.focus();
              } }),
            h("span", [h("strong", option.title), h("small", option.detail)]),
            mode.value === option.id && icon("check"),
          ])),
          h("hr"),
          h("button", {
            type: "button",
            role: "switch",
            class: "jx-item jx-shell-switch",
            "aria-checked": shellEnabled.value,
            "aria-label": "允许执行终端命令",
            disabled: locked.value || workspaceBusy.value,
            onClick: () => void toggleShellAbility(),
          }, [
            h("span", [
              h("strong", "允许执行终端命令"),
              h("small", "每次执行前均需审批（需 Linux 沙箱环境）"),
            ]),
            h("i", { "aria-hidden": "true" }),
          ]),
        ]),
        id === "model" && [
          h("small", "对话模型"),
          h("div", { role: "group", "aria-label": "对话模型" }, ["", ...info.value.endpoints].map(ep =>
            h("button", { type: "button", class: "jx-item", disabled: locked.value, key: ep,
              "aria-pressed": model.value === ep, onClick: () => chooseModel(ep) },
            [h("span", ep || "自动选择"), model.value === ep && icon("check")]))),
          h("hr"),
          button("refresh", "刷新连接", () => {
            error.value = ""; void refresh().catch(fail); dismiss(); focus();
          }, locked.value),
          button("sliders", "在 Subject 中管理模型", async () => {
            dismiss();
            try { await desk.openSubject(); props.onClose(); } catch (err) { fail(err); }
          }),
          !draftNewSession.value && current.value && (() => {
            const p = contextPressure.value;
            const u = usageSummary.value;
            const canCompactNow = !busy.value && !compactingNow.value && (turns.value.length > 0 || inheritedTurns.value.length > 0);
            const ctxText = p.percent !== null && p.usedTokens !== null && p.limitTokens !== null
              ? `${formatTokenCount(p.usedTokens)} / ${formatTokenCount(p.limitTokens)} (${Math.round(p.percent)}%)`
              : compactionStatus.value?.summary
                ? `已压缩至第 ${compactionStatus.value.summary.throughSequence} 条`
                : "暂无估算";
            const usageText = u && u.calls > 0
              ? (u.inputTokens !== null && u.outputTokens !== null
                ? `${u.calls} 次 · 入 ${formatTokenCount(u.inputTokens)} / 出 ${formatTokenCount(u.outputTokens)}`
                : `${u.calls} 次调用`)
              : usageLoading.value ? "读取中…" : "暂无记录";
            return [
              h("hr"),
              h("div", { class: "jx-popup-metrics", role: "region", "aria-label": "上下文与用量" }, [
                h("div", { class: "jx-metric-row" }, [
                  h("span", "上下文"),
                  h("span", { class: "jx-metric-val" }, [
                    ctxText,
                    canCompactNow && h("button", {
                      type: "button",
                      class: "jx-metric-act",
                      onClick: () => {
                        dismiss();
                        void triggerCompaction();
                      },
                    }, "压缩"),
                  ]),
                ]),
                h("div", { class: "jx-metric-row" }, [
                  h("span", "近 7 天"),
                  h("span", { class: "jx-metric-val" }, usageText),
                ]),
              ]),
            ];
          })(),
        ],
        id === "location" && [
          h("label", { class: "jx-loc-search" }, [
            icon("search"),
            h("input", {
              type: "text",
              "aria-label": "搜索工作位置",
              placeholder: "工作位置",
              value: locationSearch.value,
              onInput: (e: Event) => { locationSearch.value = (e.target as HTMLInputElement).value; },
            }),
          ]),
          h("div", { class: "jx-loc-menu", role: "group", "aria-label": "可选工作位置" }, [
            showComputerItem && h("button", {
              type: "button",
              class: "jx-item",
              disabled: workspaceBusy.value,
              "aria-pressed": selectedLocationId.value === "computer",
              onClick: () => void selectComputerLocation(),
            }, [
              icon("laptop"),
              h("span", [HOST_LOCATION_NAME, hostMount.value && h("small", hostMount.value.path)]),
              selectedLocationId.value === "computer" && icon("check"),
            ]),
            ...filteredProjects.map((mount) => h("button", {
              key: mount.workspace_id,
              type: "button",
              class: "jx-item",
              disabled: workspaceBusy.value || !mount.available,
              "aria-pressed": selectedLocationId.value === mount.workspace_id,
              onClick: () => void selectProjectMount(mount),
            }, [
              icon("folder"),
              h("span", [mount.name, h("small", mount.path)]),
              selectedLocationId.value === mount.workspace_id && icon("check"),
            ])),
            !showComputerItem && filteredProjects.length === 0 && h("small", "没有匹配的工作位置"),
          ]),
          h("hr"),
          button("folderPlus", "创建项目…", () => openProjectModal(), workspaceBusy.value),
        ],
        id === "project" && [
          h("div", { class: "jx-loc-menu", role: "group", "aria-label": "已有项目" },
            projectMounts.value.map((mount) => h("button", {
              key: mount.workspace_id,
              type: "button",
              class: "jx-item",
              disabled: workspaceBusy.value || !mount.available,
              "aria-pressed": selectedLocationId.value === mount.workspace_id,
              onClick: () => void selectProjectMount(mount),
            }, [
              icon("folder"),
              h("span", [mount.name, h("small", mount.path)]),
              selectedLocationId.value === mount.workspace_id && icon("check"),
            ]))),
          h("hr"),
          button("folderPlus", "创建项目", () => openProjectModal(), workspaceBusy.value),
        ],
        id === "voice" && [
          h("strong", "语音输入"),
          h("small", voice.supported
            ? "浏览器可能将音频发送给语音识别服务。识别结果只会填入草稿。"
            : "此浏览器不支持网页听写。请在输入框中使用系统听写。"),
          voice.supported && button("mic", "开始听写", () => { dismiss(); voice.start(); }),
        ],
      ]);
    }

    function projectModal() {
      if (!projectModalOpen.value) return null;
      const browsed = folderBrowser.value;
      const shortcutDirs = hostLocations.value.candidates.filter((c) =>
        c.label !== HOST_LOCATION_NAME
        && !hostLocations.value.protectedRoots.some((root) => isSameDirectory(c.path, root)),
      );
      return h("dialog", {
        ref: projectDialogRef,
        class: "jx-project-modal",
        "aria-label": "创建项目",
        onCancel: (e: Event) => {
          e.preventDefault();
          closeProjectModal();
        },
        onClick: (e: MouseEvent) => {
          if (e.target === e.currentTarget) closeProjectModal();
        },
      }, [
        h("form", {
          class: "jx-pm-card",
          onSubmit: (e: Event) => {
            e.preventDefault();
            void submitProjectModal();
          },
        }, [
          h("header", { class: "jx-pm-head" }, [
            h("h2", "创建项目"),
            h("button", {
              type: "button",
              class: "jx-icon",
              "aria-label": "关闭",
              onClick: () => closeProjectModal(),
            }, icon("close")),
          ]),
          h("div", { class: "jx-pm-name-field" }, [
            h("span", { class: "jx-pm-name-icon", "aria-hidden": "true" }, icon("folder")),
            h("input", {
              ref: projectNameInputRef,
              type: "text",
              "aria-label": "项目名称",
              placeholder: "项目名称",
              value: projectNameDraft.value,
              disabled: workspaceBusy.value,
              autocomplete: "off",
              onInput: (e: Event) => {
                projectNameDraft.value = (e.target as HTMLInputElement).value;
                workspaceError.value = "";
              },
            }),
          ]),
          h("div", { class: "jx-pm-section" }, [
            h("span", { class: "jx-pm-label" }, "源文件夹"),
            h("div", { class: "jx-pm-source" }, [
              folderBrowserOpen.value && browsed
                ? h("div", { class: "jx-pm-browser", role: "region", "aria-label": "本机文件夹浏览器" }, [
                  shortcutDirs.length > 0 && h("div", { class: "jx-pm-shortcuts" }, [
                    ...shortcutDirs.map((dir) => h("button", {
                      key: dir.path,
                      type: "button",
                      class: ["jx-pm-chip", isSameDirectory(browsed.path, dir.path) && "is-current"],
                      disabled: folderBrowserLoading.value,
                      onClick: () => void loadFolderBrowser(dir.path),
                    }, dir.label)),
                    browsed.home && h("button", {
                      type: "button",
                      class: ["jx-pm-chip", isSameDirectory(browsed.path, browsed.home) && "is-current"],
                      disabled: folderBrowserLoading.value,
                      onClick: () => void loadFolderBrowser(browsed.home),
                    }, "主目录"),
                  ]),
                  h("div", { class: "jx-pm-pathbar" }, [
                    h("button", {
                      type: "button",
                      class: "jx-pm-up",
                      "aria-label": "返回上级目录",
                      disabled: folderBrowserLoading.value || !browsed.parent,
                      onClick: () => { if (browsed.parent) void loadFolderBrowser(browsed.parent); },
                    }, [icon("folderUp"), "上级"]),
                    h("code", { title: browsed.path }, browsed.path),
                  ]),
                  browsed.entries.length === 0
                    ? h("small", { class: "jx-pm-empty-dir" }, "当前目录下没有子文件夹")
                    : h("ul", { class: "jx-pm-dir-list" }, browsed.entries.map((entry) => h("li", { key: entry.path }, [
                      h("button", {
                        type: "button",
                        class: "jx-pm-dir-open",
                        disabled: folderBrowserLoading.value,
                        onClick: () => void loadFolderBrowser(entry.path),
                      }, [icon("folder"), h("span", entry.name)]),
                      h("button", {
                        type: "button",
                        class: "jx-pm-dir-pick",
                        disabled: folderBrowserLoading.value,
                        "aria-label": `选择文件夹 ${entry.name}`,
                        onClick: () => applyPickedFolder(entry.path, entry.name),
                      }, "选择"),
                    ]))),
                  h("div", { class: "jx-pm-browser-foot" }, [
                    h("button", {
                      type: "button",
                      class: "jx-pm-ghost",
                      onClick: () => { folderBrowserOpen.value = false; },
                    }, "返回"),
                    h("button", {
                      type: "button",
                      class: "jx-pm-use-cur",
                      disabled: folderBrowserLoading.value,
                      onClick: () => applyPickedFolder(browsed.path, browsed.name),
                    }, `使用「${browsed.name || browsed.path}」`),
                  ]),
                ])
                : projectSelectedPath.value
                  ? h("div", { class: "jx-pm-picked" }, [
                    icon("folder"),
                    h("div", { class: "jx-pm-picked-meta" }, [
                      h("strong", projectSelectedName.value),
                      h("code", { title: projectSelectedPath.value }, projectSelectedPath.value),
                    ]),
                    h("div", { class: "jx-pm-picked-actions" }, [
                      h("button", {
                        type: "button",
                        class: "jx-pm-chip",
                        disabled: pickingFolder.value || workspaceBusy.value,
                        onClick: () => void triggerNativeFolderPick(),
                      }, "更换"),
                      h("button", {
                        type: "button",
                        class: "jx-pm-chip",
                        disabled: folderBrowserLoading.value || workspaceBusy.value,
                        onClick: () => void loadFolderBrowser(projectSelectedPath.value),
                      }, "浏览"),
                      h("button", {
                        type: "button",
                        class: "jx-icon jx-pm-clear",
                        "aria-label": "移除已选文件夹",
                        disabled: workspaceBusy.value,
                        onClick: () => {
                          projectSelectedPath.value = "";
                          projectSelectedName.value = "";
                        },
                      }, icon("close")),
                    ]),
                  ])
                  : h("div", { class: "jx-pm-empty" }, [
                    h("p", { class: "jx-pm-empty-text" }, ["在", h("strong", "此电脑"), "上添加文件夹"]),
                    h("button", {
                      type: "button",
                      class: "jx-pm-add-btn",
                      disabled: pickingFolder.value || workspaceBusy.value,
                      onClick: () => void triggerNativeFolderPick(),
                    }, [icon("folderPlus"), pickingFolder.value ? "正在打开访达…" : "添加"]),
                    h("button", {
                      type: "button",
                      class: "jx-pm-browse-link",
                      disabled: folderBrowserLoading.value || workspaceBusy.value,
                      onClick: () => void loadFolderBrowser(hostLocations.value.defaultPath || undefined),
                    }, folderBrowserLoading.value ? "正在加载目录…" : "在窗口内浏览文件夹"),
                  ]),
            ]),
          ]),
          workspaceError.value && h("p", { role: "alert", class: "jx-ws-err" }, workspaceError.value),
          h("footer", { class: "jx-pm-footer" }, [
            h("button", {
              type: "button",
              class: "jx-pm-cancel",
              disabled: workspaceBusy.value,
              onClick: () => closeProjectModal(),
            }, "取消"),
            h("button", {
              type: "submit",
              class: "jx-primary jx-pm-submit",
              disabled: workspaceBusy.value || !projectSelectedPath.value,
            }, workspaceBusy.value ? "正在创建…" : "创建项目"),
          ]),
        ]),
      ]);
    }

    function historySidebar() {
      const list = availableSessions.value;
      const populated: SubjectRoomBinding[] = [];
      let singleEmpty: SubjectRoomBinding | null = null;
      for (const item of list) {
        const summary = sessionSummaries.get(item.roomId);
        if (!summary?.loaded || summary.turnCount > 0 || item.roomName.includes(" · 分叉 · ")) {
          populated.push(item);
        } else if (!singleEmpty) {
          singleEmpty = item;
        }
      }
      const recentRank = new Map(recentCreatedIds.value.map((id, idx) => [id, idx]));
      const visibleItems: SubjectRoomBinding[] = [...populated];
      if (!draftNewSession.value && singleEmpty && (current.value?.roomId === singleEmpty.roomId || populated.length === 0)) {
        visibleItems.push(singleEmpty);
      }
      visibleItems.sort((a, b) => {
        const ra = recentRank.has(a.roomId) ? recentRank.get(a.roomId)! : Number.MAX_SAFE_INTEGER;
        const rb = recentRank.has(b.roomId) ? recentRank.get(b.roomId)! : Number.MAX_SAFE_INTEGER;
        if (ra !== rb) return ra - rb;
        const pa = a.projectName === "桌面助手" ? 0 : 1;
        const pb = b.projectName === "桌面助手" ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return a.roomId.localeCompare(b.roomId);
      });
      const renderRow = (item: SubjectRoomBinding) => {
        const summary = sessionSummaries.get(item.roomId);
        const title = summarizeConversationTitle(summary?.title, item, info.value.endpoints);
        const ep = extractBindingEndpoint(item, info.value.endpoints);
        const isForked = item.roomName.includes(" · 分叉 · ");
        const metaParts = [
          isForked ? "分叉" : "",
          summary?.loaded ? (summary.turnCount > 0 ? `${summary.turnCount} 轮` : "新对话") : "",
          ep,
        ].filter(Boolean);
        const isActive = !draftNewSession.value && current.value?.roomId === item.roomId;
        const canArchive = list.length > 1 && !busy.value && archivingRoomId.value !== item.roomId;
        return h("div", { key: item.roomId, class: ["jx-hist-row", isActive && "is-active"] }, [
          h("button", {
            type: "button",
            class: "jx-hist-btn",
            "aria-pressed": isActive,
            title: title + (metaParts.length ? ` · ${metaParts.join(" · ")}` : ""),
            onClick: () => void selectConversation(item),
          }, [
            h("strong", title),
            metaParts.length > 0 && h("small", metaParts.join(" · ")),
          ]),
          canArchive && h("button", {
            type: "button",
            class: "jx-icon jx-hist-del",
            "aria-label": `移除对话 ${title}`,
            title: "移出历史",
            onClick: (e: MouseEvent) => {
              e.stopPropagation();
              void archiveConversation(item);
            },
          }, icon("trash")),
        ]);
      };
      return h("nav", { class: "jx-history", "aria-label": "历史对话" }, [
        h("div", { class: "jx-hist-head" }, [
          h("button", {
            type: "button",
            class: "jx-hist-new",
            disabled: locked.value || creatingSession.value,
            "aria-label": "新建对话",
            onClick: () => void startNewConversation(),
          }, [icon("chatNew"), "新对话"]),
        ]),
        h("div", { class: "jx-hist-list" }, [
          draftNewSession.value && h("div", { key: "__draft_new__", class: "jx-hist-row is-active" }, [
            h("button", {
              type: "button",
              class: "jx-hist-btn",
              "aria-pressed": true,
              onClick: () => focus(),
            }, [
              h("strong", "新对话"),
              h("small", "未发送消息"),
            ]),
          ]),
          visibleItems.length === 0 && !draftNewSession.value
            ? h("small", { class: "jx-hist-empty" }, "还没有历史对话")
            : visibleItems.map(renderRow),
        ]),
      ]);
    }

    function queueTray() {
      const items = queuedMessages.value;
      if (!items.length) return null;
      const pausedAuto = drainPausedByStop && !waiting.value && !desk.isRunning.value;
      return h("section", { class: "jx-queue-tray", role: "region", "aria-label": "待发送消息" }, [
        h("button", {
          type: "button",
          class: "jx-queue-head",
          "aria-expanded": queueOpen.value,
          onClick: () => { queueOpen.value = !queueOpen.value; },
        }, [
          h("span", { class: "jx-queue-head-main" }, [
            h("strong", "待发送消息"),
            h("span", { class: "jx-queue-count" }, String(items.length)),
            h("span", { class: "jx-queue-hint" }, pausedAuto ? "已暂停自动发送" : "当前回复完成后自动发送"),
          ]),
          h("span", { class: "jx-queue-caret" }, [icon(queueOpen.value ? "chevronDown" : "chevronRight")]),
        ]),
        queueOpen.value && h("ul", { class: "jx-queue-list" }, items.map((item) => h("li", {
          key: item.id,
          class: "jx-queue-item",
        }, [
          h("div", { class: "jx-queue-body" }, [
            item.text && h("span", { class: "jx-queue-text" }, item.text),
            (item.attachments.length > 0 || item.mentions.length > 0) && h("span", { class: "jx-queue-att" },
              [
                ...item.mentions.map((m) => `@${m.relativePath}`),
                ...item.attachments.map((att) => att.filename),
              ].join(" · ")),
          ]),
          h("div", { class: "jx-queue-actions" }, [
            h("button", {
              type: "button",
              class: "jx-queue-act",
              "aria-label": "立即发送",
              title: "立即发送",
              disabled: sending.value || stopping.value,
              onClick: () => sendQueuedMessageNow(item.id),
            }, icon("arrowRight")),
            h("button", {
              type: "button",
              class: "jx-queue-act",
              "aria-label": "编辑待发消息",
              title: "编辑",
              onClick: () => editQueuedMessage(item.id),
            }, icon("pencil")),
            h("button", {
              type: "button",
              class: "jx-queue-act",
              "aria-label": "删除待发消息",
              title: "删除",
              onClick: () => removeQueuedMessage(item.id),
            }, icon("trash")),
          ]),
        ]))),
      ]);
    }

    function composer() {
      const recording = voice.listening.value;
      const running = desk.isRunning.value;
      const generating = Boolean(runningTurn.value);
      const canStop = running || generating;
      const title = running ? "停止接管" : generating ? "停止生成" : sending.value ? "正在发送" : "发送指令";
      const canSendPayload = Boolean(draft.value.trim() || readyAttachments.value.length > 0 || mentionedFiles.value.length > 0)
        && !uploadingAttachments.value && !failedAttachments.value;
      const canInterruptSend = canStop && canSendPayload && !composerLocked.value;
      const onComputer = selectedLocationId.value === "computer" || !activeProjectMount.value;
      const locLabel = onComputer ? HOST_LOCATION_NAME : activeProjectMount.value!.name;
      const compacting = compactingNow.value;
      return h("div", { class: "jx-composer-wrap" }, [
        h("div", { class: "jx-loc-shelf", role: "region", "aria-label": "当前工作位置" }, [
          h("button", {
            ...trigger("location", "工作位置", locked.value || workspaceBusy.value),
            ref: locationButton,
            class: ["jx-loc-pill", "is-active"],
            title: activeMount.value ? `${locLabel} · ${activeMount.value.path}` : locLabel,
          }, [icon(onComputer ? "laptop" : "folder"), h("span", locLabel)]),
          h("button", {
            type: "button",
            ref: projectButton,
            class: "jx-loc-pill",
            "aria-label": "选择项目",
            "aria-expanded": projectMounts.value.length > 0 ? menu.value === "project" : projectModalOpen.value,
            "aria-haspopup": "dialog",
            disabled: locked.value || workspaceBusy.value,
            title: "选择或创建本地项目",
            onClick: (event: MouseEvent) => {
              if (projectMounts.value.length > 0) {
                workspaceError.value = "";
                void show("project", event.currentTarget as HTMLElement);
              } else {
                openProjectModal();
              }
            },
          }, [icon("folder"), h("span", "选择项目")]),
        ]),
        h("form", {
          onSubmit: (e: Event) => {
            e.preventDefault();
            if (!composerLocked.value && canSendPayload) {
              void send(undefined, canStop ? { interrupt: true } : undefined);
            }
          },
        }, [
          h("input", {
            ref: fileInput,
            type: "file",
            multiple: true,
            class: "jx-file-input",
            "aria-label": "选择附件文件",
            tabindex: -1,
            onChange: (e: Event) => {
              const inputEl = e.target as HTMLInputElement;
              const list = inputEl.files ? Array.from(inputEl.files) : [];
              inputEl.value = "";
              if (list.length) void addAttachmentFiles(list);
            },
          }),
          draftAttachments.value.length > 0 && h("div", {
            class: "jx-attachments", role: "region", "aria-label": "待发送的附件",
          }, draftAttachments.value.map((item) => h("div", {
            key: item.key,
            class: ["jx-att-chip", item.status === "failed" && "is-failed"],
          }, [
            item.previewUrl ? h("img", { class: "jx-att-thumb", src: item.previewUrl, alt: item.filename }) : icon("file"),
            h("div", { class: "jx-att-meta" }, [
              h("span", item.filename),
              h("small", item.status === "uploading" ? `上传中 ${Math.round(item.progress * 100)}%`
                : item.status === "failed" ? (item.error || "上传失败")
                  : formatBytes(item.size)),
            ]),
            item.status === "failed" && item.file && current.value && h("button", {
              type: "button", class: "jx-att-retry",
              onClick: () => { if (current.value) void uploadAttachmentItem(current.value, item); },
            }, "重试上传"),
            h("button", {
              type: "button", class: "jx-att-remove", "aria-label": `移除附件 ${item.filename}`,
              onClick: () => removeDraftAttachment(item.key),
            }, icon("close")),
          ]))),
          attachmentError.value && h("p", { role: "alert", class: "jx-att-err" }, attachmentError.value),
          desk.contextChips.value.length > 0 &&
            h("div", { class: "jx-chips", role: "region", "aria-label": "待发送的跨窗引用上下文" },
              desk.contextChips.value.map(chip => h("button", { type: "button", key: chip.id, title: chip.text,
                "aria-label": "移除引用 " + chip.label, onClick: () => desk.removeContextChip(chip.id) },
              [h("span", chip.label + " · " + chip.text), icon("close")]))),
          mentionedFiles.value.length > 0 &&
            h("div", { class: "jx-mentions", role: "region", "aria-label": "已引用的工作区文件" },
              mentionedFiles.value.map((item) => h("button", {
                type: "button",
                key: item.key,
                class: "jx-mention-chip",
                title: item.fullPath,
                "aria-label": `移除引用文件 ${item.relativePath}`,
                onClick: () => removeMentionedFile(item.key),
              }, [icon("file"), h("span", item.relativePath), icon("close")]))),
          mentionTrigger.value !== null && h("div", {
            class: "jx-slash-menu jx-mention-menu", role: "listbox", "aria-label": "引用工作区文件",
          }, mentionCandidates.value.length > 0
            ? mentionCandidates.value.map((cand, idx) => h("button", {
              key: cand.path,
              type: "button",
              role: "option",
              class: ["jx-slash-item", idx === mentionIndex.value && "is-selected"],
              "aria-selected": idx === mentionIndex.value,
              onMousedown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => pickMentionCandidate(cand),
            }, [
              icon("file"),
              h("span", { title: cand.path }, cand.path),
              cand.size !== null && h("small", formatBytes(cand.size)),
            ]))
            : [h("small", { class: "jx-mention-empty" },
              mentionLoading.value ? "正在读取工作区文件…"
                : !activeMount.value ? "请先选择工作位置或项目"
                  : "没有匹配的工作区文件")]),
          slashMatches.value.length > 0 && h("div", {
            class: "jx-slash-menu", role: "listbox", "aria-label": "快捷命令",
          }, slashMatches.value.map((cmd, idx) => h("button", {
            key: cmd.id,
            type: "button",
            role: "option",
            class: ["jx-slash-item", idx === slashIndex.value && "is-selected"],
            "aria-selected": idx === slashIndex.value,
            disabled: locked.value || (cmd.id === "compact" && (compacting || (turns.value.length === 0 && inheritedTurns.value.length === 0))),
            onMousedown: (e: MouseEvent) => e.preventDefault(),
            onClick: () => void runSlashCommand(cmd.id),
          }, [
            h("code", cmd.command),
            h("span", cmd.title),
          ]))),
          h("div", { class: "jx-input" }, [
            h("textarea", {
              ref: input, rows: 1, "aria-label": "向九夏提问",
              placeholder: recording ? "正在听写…"
                : expanded.value ? "继续提问…" : "想让九夏帮你做什么？",
              value: draft.value,
              onInput: (e: Event) => {
                const el = e.target as HTMLTextAreaElement;
                draft.value = el.value;
                draftCaret.value = el.selectionStart ?? el.value.length;
                notice.value = "";
              },
              onClick: (e: MouseEvent) => {
                const el = e.target as HTMLTextAreaElement;
                draftCaret.value = el.selectionStart ?? el.value.length;
              },
              onKeyup: (e: KeyboardEvent) => {
                const el = e.target as HTMLTextAreaElement;
                draftCaret.value = el.selectionStart ?? el.value.length;
              },
              onPaste: (e: ClipboardEvent) => {
                const files = e.clipboardData?.files ? Array.from(e.clipboardData.files) : [];
                if (files.length && attachmentsEnabled.value && !roomReadOnly.value) {
                  e.preventDefault();
                  void addAttachmentFiles(files);
                }
              },
              onKeydown: (e: KeyboardEvent) => {
                if (e.isComposing || e.keyCode === 229) return;
                if (mentionTrigger.value !== null) {
                  const cands = mentionCandidates.value;
                  if (e.key === "ArrowDown" && cands.length > 0) {
                    e.preventDefault();
                    mentionIndex.value = (mentionIndex.value + 1) % cands.length;
                    return;
                  }
                  if (e.key === "ArrowUp" && cands.length > 0) {
                    e.preventDefault();
                    mentionIndex.value = (mentionIndex.value - 1 + cands.length) % cands.length;
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    mentionDismissed.value = true;
                    return;
                  }
                  if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && cands.length > 0) {
                    const picked = cands[mentionIndex.value] ?? cands[0];
                    if (picked) {
                      e.preventDefault();
                      pickMentionCandidate(picked);
                      return;
                    }
                  }
                }
                const matches = slashMatches.value;
                if (matches.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    slashIndex.value = (slashIndex.value + 1) % matches.length;
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    slashIndex.value = (slashIndex.value - 1 + matches.length) % matches.length;
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    slashDismissed.value = true;
                    return;
                  }
                  if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                    const picked = matches[slashIndex.value] ?? matches[0];
                    if (picked && !locked.value) {
                      e.preventDefault();
                      void runSlashCommand(picked.id);
                      return;
                    }
                  }
                }
                if (e.key === "Enter") {
                  if (canStop) {
                    if (e.altKey || e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    if (e.shiftKey) {
                      enqueueDraft();
                    } else if (!composerLocked.value && canSendPayload) {
                      void send(undefined, { interrupt: true });
                    }
                    return;
                  }
                  if (!e.shiftKey) {
                    e.preventDefault();
                    if (!composerLocked.value && canSendPayload) void send(undefined);
                  }
                }
              },
            }),
            !expanded.value && h("div", { class: "jx-window-tools" }, tools()),
          ]),
          h("footer", [
            h("div", { class: "jx-actions" }, [
              h("button", {
                type: "button",
                class: "jx-icon jx-plus",
                "aria-label": "添加文件或图片",
                title: "添加文件或图片",
                disabled: composerLocked.value || !attachmentsEnabled.value || roomReadOnly.value,
                onClick: () => {
                  dismiss();
                  fileInput.value?.click();
                },
              }, icon("plus")),
              h("button", { ...trigger("approval", "操作审批", locked.value),
                class: ["jx-permission", mode.value === "full" && "is-full"],
                title: "操作审批 · " + permission.value },
                permission.value),
            ]),
            h("div", { class: "jx-actions jx-right" }, [
              h("button", { ...trigger("model", "对话模型", locked.value), class: "jx-model", ref: modelButton,
                title: "对话模型 · " + endpoint.value }, [
                h("span", display.value?.model || endpoint.value),
                display.value?.effort && h("span", { class: "jx-effort" }, display.value.effort),
              ]),
              recording ? tool("mic", "结束听写", voice.finish, true) :
                h("button", { ...trigger("voice", "语音输入", composerLocked.value), title: "语音输入", class: "jx-icon" }, icon("mic")),
              canInterruptSend && h("button", {
                type: "button",
                class: "jx-send",
                "aria-label": "打断并发送",
                title: "打断并发送",
                onClick: () => void send(undefined, { interrupt: true }),
              }, icon("send")),
              h("button", { class: ["jx-send", canStop && "is-stop"], key: title, type: canStop ? "button" : "submit",
                "aria-label": title, title,
                disabled: canStop ? (stopping.value || (!running && !runningTurn.value?.turn_id)) : composerLocked.value || !canSendPayload,
                onClick: canStop ? stop : undefined }, canStop ? h("i") : icon("send")),
            ]),
          ]),
        ]),
      ]);
    }
    function tools() {
      return [
        tool(expanded.value ? "collapse" : "expand", expanded.value ? "收起侧栏" : "展开对话记录", toggleView),
        tool("close", "关闭九夏", props.onClose),
      ];
    }
    return () => {
      if (!props.open) return null;
      const activeRun = runningTurn.value;
      const latestTask = lastTask.value;
      const activeIdx = activeRun ? turns.value.findIndex((item) => item.delivery_id === activeRun.delivery_id) : -1;
      const visible = expanded.value ? turns.value
        : pendingInput.value ? [pendingInput.value]
          : pausedTurn.value ? [pausedTurn.value]
            : activeIdx >= 0 ? turns.value.slice(activeIdx)
              : latestTask && (
                (activeRequest.value && latestTask.requestId === activeRequest.value)
                || (activeTurnId.value && latestTask.turn_id === activeTurnId.value)
                || requests.has(latestTask.requestId)
              ) ? [latestTask] : [];
      const inheritedVisible = expanded.value && !draftNewSession.value ? inheritedTurns.value : [];
      const hasAnyFeedTurns = inheritedVisible.length > 0 || visible.length > 0;
      const pendingAskTurn = !draftNewSession.value
        && pendingInput.value?.human_input?.kind === "ask"
        ? pendingInput.value
        : null;
      const mainNodes = [
        expanded.value && h("header", [
          h("div", { class: "jx-head-left" }, [
            tool("panel", historyOpen.value ? "收起历史栏" : "展开历史栏", () => {
              historyOpen.value = !historyOpen.value;
              if (historyOpen.value) void loadSessionSummaries(info.value.bindings);
            }, historyOpen.value),
            h("strong", { class: "jx-head-title", title: currentTitle.value }, [
              icon("spark"),
              h("span", currentTitle.value),
            ]),
          ]),
          h("div", [
            !historyOpen.value && tool("chatNew", "新建对话", () => { void startNewConversation(); }),
            ...tools(),
          ]),
        ]),
        (expanded.value || hasAnyFeedTurns) &&
          h("div", { class: "jx-feed-wrap" }, [
            h("div", {
              class: "jx-feed",
              role: "log",
              ref: feed,
              onScroll: updateFeedScrollState,
            }, hasAnyFeedTurns
              ? [
                ...inheritedVisible.map((item) => turnView(item, true)),
                inheritedVisible.length > 0 && h("div", {
                  class: "jx-fork-divider",
                  role: "separator",
                  "aria-label": "分叉起点",
                }, [h("span", "已从此轮分叉 · 后续对话在独立分支进行")]),
                ...visible.map((item) => turnView(item, false)),
              ]
              : h("small", "还没有对话。试试说「打开文本编辑器」。")),
            expanded.value && showScrollBottom.value && h("button", {
              type: "button",
              class: "jx-scroll-bottom",
              "aria-label": "回到底部",
              onClick: () => scroll(true),
            }, [icon("arrowDown"), h("span", "回到底部")]),
          ]),
        error.value && h("p", { role: "alert" }, error.value),
        (sending.value || notice.value) && h("small", { role: "status" }, sending.value ? "正在发送…" : notice.value),
        showContextAlert.value && h("div", {
          class: ["jx-ctx-alert", contextPressure.value.level === "critical" && "is-critical"],
          role: "status",
          "aria-label": "上下文占用提醒",
        }, [
          h("span", contextPressure.value.message),
          h("div", { class: "jx-ctx-alert-actions" }, [
            h("button", {
              type: "button",
              class: "jx-ctx-compact",
              disabled: busy.value || compactingNow.value,
              onClick: () => void triggerCompaction(),
            }, "压缩上下文"),
            h("button", {
              type: "button",
              class: "jx-icon jx-ctx-dismiss",
              "aria-label": "忽略上下文提醒",
              onClick: () => { dismissedPressureKey.value = contextPressureKey.value; },
            }, icon("close")),
          ]),
        ]),
        queueTray(),
        pendingAskTurn && pendingAskTurn.human_input && h("div", { class: "jx-ask-dock" }, [
          h(NativeHumanInputCard, {
            request: pendingAskTurn.human_input,
            canRespond: humanInputEnabled.value && !roomReadOnly.value,
            onRespond: (answers) => respondToHumanInput(pendingAskTurn, answers),
          }),
        ]),
        composer(),
      ];
      return h("aside", {
        class: [
          "obs-assistant",
          expanded.value && "is-expanded",
          expanded.value && historyOpen.value && "has-history",
          dragging.value && "is-dragover",
        ],
        "aria-label": "九夏助手",
        onDragover: (e: DragEvent) => {
          if (e.dataTransfer?.types.includes("Files")) {
            e.preventDefault();
            dragging.value = true;
          }
        },
        onDragleave: (e: DragEvent) => {
          if (e.currentTarget === e.target) dragging.value = false;
        },
        onDrop: (e: DragEvent) => {
          dragging.value = false;
          const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
          if (files.length) {
            e.preventDefault();
            if (attachmentsEnabled.value && !roomReadOnly.value) void addAttachmentFiles(files);
          }
        },
        onKeydown: (e: KeyboardEvent) => {
          if (e.key !== "Escape" || e.isComposing) return;
          e.stopPropagation();
          if (projectModalOpen.value) {
            e.preventDefault();
            closeProjectModal();
          } else if (menu.value) {
            dismiss(true);
          } else if (voice.listening.value) {
            voice.cancel();
          } else {
            props.onClose();
          }
        },
      }, [
        ...(expanded.value
          ? [
            historyOpen.value && historySidebar(),
            h("div", { class: "jx-main" }, mainNodes),
          ]
          : mainNodes),
        options(),
        projectModal(),
      ]);
    };
  },
});
