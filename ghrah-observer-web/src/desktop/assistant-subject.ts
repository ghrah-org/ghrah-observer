import type { DesktopAuthController } from "../desktop-auth.ts";
import { buildDesktopTakeoverSystemPrompt } from "./takeover-protocol.ts";

export interface SubjectRoomBinding {
  readonly key: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly roomId: string;
  readonly roomName: string;
  readonly roomRevision?: number;
  readonly agentId: string;
  readonly agentName: string;
  readonly phase: string;
}

export interface SubjectTurnToolCall {
  readonly call_id: string;
  readonly name: string;
  readonly state: string;
  readonly error?: string | null;
}

export interface SubjectAskOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

export type SubjectAskQuestion = {
  readonly id: string;
  readonly prompt: string;
  readonly kind: "text";
} | {
  readonly id: string;
  readonly prompt: string;
  readonly kind: "choice";
  readonly options: readonly SubjectAskOption[];
  readonly multiple?: boolean;
  readonly allow_other?: boolean;
};

export interface SubjectAskInput {
  readonly request_id: string;
  readonly expires_at: number;
  readonly kind?: "ask";
  readonly questions: readonly SubjectAskQuestion[];
}

export interface SubjectWorkspaceWriteInput {
  readonly request_id: string;
  readonly expires_at: number;
  readonly kind: "workspace_write";
  readonly file_path: string;
  readonly bytes: number;
  readonly overwrite: boolean;
  readonly preview: string;
  readonly truncated: boolean;
}

export interface SubjectWorkspaceShellInput {
  readonly request_id: string;
  readonly expires_at: number;
  readonly kind: "workspace_shell";
  readonly command: string;
  readonly cwd: string;
  readonly read_roots: readonly string[];
  readonly write_roots: readonly string[];
  readonly timeout_ms: number;
}

export type SubjectHumanInput =
  | SubjectAskInput
  | SubjectWorkspaceWriteInput
  | SubjectWorkspaceShellInput;

export type SubjectApprovalAnswer = { readonly approve: boolean };
export type SubjectAskAnswer =
  | { readonly id: string; readonly text: string }
  | { readonly id: string; readonly selected: string[]; readonly other?: string };

export interface SubjectAttachment {
  readonly attachment_id: string;
  readonly filename: string;
  readonly mime: string;
  readonly size: number;
}

export type SubjectRoomBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image" | "file"; readonly attachment_id: string };

export interface SubjectAttachmentPart extends SubjectAttachment {
  readonly data: string;
  readonly offset: number;
  readonly next_offset: number | null;
}

export interface SubjectBranchInfo {
  readonly branch_id: string;
  readonly name: string;
  readonly head_node_id: string;
  readonly archived: boolean;
  readonly is_main: boolean;
}

export interface SubjectCompactionRequest {
  readonly state: "queued" | "running" | "done" | "failed";
  readonly outcome?: "compacted" | "unchanged" | null;
  readonly error?: string | null;
}

export interface SubjectCompactionStatus {
  readonly branchId: string;
  readonly headNodeId: string;
  readonly modelEndpoint: string | null;
  readonly request: SubjectCompactionRequest | null;
  readonly summary: {
    readonly nodeId: string;
    readonly throughSequence: string;
    readonly modelEndpoint: string | null;
  } | null;
  readonly budget: {
    readonly inputTokens: number | null;
    readonly windowTokens: number | null;
    readonly reservedOutputTokens: number;
    readonly threshold: number | null;
    readonly observedAt: string | null;
  } | null;
  readonly automatic: {
    readonly state: string;
    readonly reason: string | null;
  } | null;
}

export interface SubjectAgentUsage {
  readonly window: string;
  readonly calls: number;
  readonly measuredCalls: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
}

export interface SubjectTurnPreview {
  readonly seq: number;
  readonly text: string;
  readonly reasoning: string;
  readonly tool_names: readonly string[];
}

export interface SubjectTurn {
  readonly turn_id: string;
  readonly requestId: string;
  readonly branch_id: string;
  readonly delivery_id: string;
  readonly instance_id: string | null;
  readonly generation: number;
  readonly purpose: "task" | "supplement" | "targeted";
  readonly target_turn_id: string | null;
  readonly iteration: number | null;
  readonly position: number | null;
  readonly sequence: string;
  readonly message_id: string;
  readonly agent_id: string;
  readonly agent_name: string;
  readonly state: string;
  readonly pause_mode: "soft" | "hard" | null;
  readonly text: string;
  readonly blocks: readonly SubjectRoomBlock[];
  readonly error: string | null;
  readonly submitted_at: string | null;
  readonly finished_at: string | null;
  readonly reply: { readonly message_id: string; readonly text: string } | null;
  readonly tool_calls: readonly SubjectTurnToolCall[];
  readonly human_input: SubjectHumanInput | null;
  readonly preview: SubjectTurnPreview | null;
}

export interface SubjectRoomTranscript {
  readonly turns: readonly SubjectTurn[];
  readonly humanInputEnabled: boolean;
  readonly attachmentsEnabled: boolean;
  readonly readOnly: boolean;
}

export interface SubjectHostCandidate {
  readonly label: string;
  readonly path: string;
}

export interface SubjectHostLocations {
  readonly defaultPath: string;
  readonly candidates: readonly SubjectHostCandidate[];
  readonly protectedRoots: readonly string[];
}

export interface SubjectHostFolderPick {
  readonly supported: boolean;
  readonly cancelled: boolean;
  readonly path?: string;
  readonly name?: string;
  readonly error?: string;
}

export interface SubjectHostFolderEntry {
  readonly name: string;
  readonly path: string;
}

export interface SubjectHostFolderBrowse {
  readonly path: string;
  readonly name: string;
  readonly parent: string | null;
  readonly home: string;
  readonly entries: readonly SubjectHostFolderEntry[];
  readonly truncated: boolean;
}

export interface SubjectWorkspaceMount {
  readonly workspace_id: string;
  readonly name: string;
  readonly path: string;
  readonly is_default: boolean;
  readonly available: boolean;
}

export interface SubjectWorkspaceLocation {
  readonly workspace_id: string;
  readonly subpath: string;
}

export interface SubjectWorkspaceConfig {
  readonly revision: number;
  readonly current: string | null;
  readonly next_start: string | null;
  readonly problem: { readonly code?: string; readonly message: string } | null;
  readonly override: SubjectWorkspaceLocation | null;
  readonly read_roots: readonly string[];
  readonly write_roots: readonly string[];
}

export interface SubjectAbilityRef {
  readonly package: string;
  readonly version: string;
  readonly member: string;
}

export interface SubjectAgentAbility {
  readonly ref: SubjectAbilityRef;
  readonly visible: boolean;
  readonly bind: boolean;
}

export interface SubjectTurnStep {
  readonly node_id: string;
  readonly kind: string;
  readonly tool_name: string | null;
  readonly error_code: string | null;
  readonly recorded_at: string;
  readonly output: string | null;
}

export interface SubjectWorkspaceBrowseEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly size: number | null;
}

export interface SubjectWorkspaceBrowse {
  readonly workspace_id: string;
  readonly workspace_name: string;
  readonly path: string;
  readonly parent: string | null;
  readonly entries: readonly SubjectWorkspaceBrowseEntry[];
  readonly total: number;
  readonly offset: number;
  readonly next_offset: number | null;
}

export interface SubjectFilePreview {
  readonly workspace_id: string;
  readonly path: string;
  readonly name: string;
  readonly kind: "text" | "image" | "binary" | "too_large";
  readonly mime: string;
  readonly size: number;
  readonly offset: number;
  readonly next_offset: number | null;
  readonly truncated: boolean;
  readonly max_bytes?: number;
  readonly content?: string;
  readonly data?: string;
}

export interface SubjectApiError extends Error {
  readonly code: string;
  readonly status: number;
}

export interface SubjectDiscovery {
  readonly bindings: readonly SubjectRoomBinding[];
  readonly endpoints: readonly string[];
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 校验并解析 Subject transcript 返回的人类输入/审批载荷。 */
export function parseHumanInput(value: unknown): SubjectHumanInput | null {
  if (!isObj(value) || typeof value.request_id !== "string" || typeof value.expires_at !== "number"
    || !Number.isSafeInteger(value.expires_at)) return null;
  if (value.kind === "workspace_write") {
    if (typeof value.file_path !== "string" || typeof value.bytes !== "number"
      || !Number.isSafeInteger(value.bytes) || value.bytes < 0 || typeof value.overwrite !== "boolean"
      || typeof value.preview !== "string" || typeof value.truncated !== "boolean") return null;
    return {
      request_id: value.request_id,
      expires_at: value.expires_at,
      kind: "workspace_write",
      file_path: value.file_path,
      bytes: value.bytes,
      overwrite: value.overwrite,
      preview: value.preview,
      truncated: value.truncated,
    };
  }
  if (value.kind === "workspace_shell") {
    if (typeof value.command !== "string" || typeof value.cwd !== "string"
      || !Array.isArray(value.read_roots) || !value.read_roots.every(r => typeof r === "string")
      || !Array.isArray(value.write_roots) || !value.write_roots.every(r => typeof r === "string")
      || typeof value.timeout_ms !== "number" || !Number.isSafeInteger(value.timeout_ms)
      || value.timeout_ms <= 0) return null;
    return {
      request_id: value.request_id,
      expires_at: value.expires_at,
      kind: "workspace_shell",
      command: value.command,
      cwd: value.cwd,
      read_roots: value.read_roots,
      write_roots: value.write_roots,
      timeout_ms: value.timeout_ms,
    };
  }
  if ((value.kind === undefined || value.kind === "ask") && Array.isArray(value.questions) && value.questions.length > 0) {
    const questions: SubjectAskQuestion[] = [];
    for (const q of value.questions) {
      if (!isObj(q) || typeof q.id !== "string" || typeof q.prompt !== "string") return null;
      if (q.kind === "text") {
        questions.push({ id: q.id, prompt: q.prompt, kind: "text" });
        continue;
      }
      if (q.kind === "choice" && Array.isArray(q.options)) {
        const options: SubjectAskOption[] = [];
        for (const opt of q.options) {
          if (!isObj(opt) || typeof opt.value !== "string" || typeof opt.label !== "string") return null;
          options.push({
            value: opt.value,
            label: opt.label,
            ...(typeof opt.description === "string" ? { description: opt.description } : {}),
          });
        }
        questions.push({
          id: q.id,
          prompt: q.prompt,
          kind: "choice",
          options,
          ...(typeof q.multiple === "boolean" ? { multiple: q.multiple } : {}),
          ...(typeof q.allow_other === "boolean" ? { allow_other: q.allow_other } : {}),
        });
        continue;
      }
      return null;
    }
    return {
      request_id: value.request_id,
      expires_at: value.expires_at,
      kind: "ask",
      questions,
    };
  }
  return null;
}

function parseRoomBlocks(value: unknown): SubjectRoomBlock[] {
  if (!Array.isArray(value)) return [];
  const out: SubjectRoomBlock[] = [];
  for (const item of value) {
    if (!isObj(item)) continue;
    if (item.type === "text" && typeof item.text === "string") {
      out.push({ type: "text", text: item.text });
    } else if ((item.type === "image" || item.type === "file") && typeof item.attachment_id === "string") {
      out.push({ type: item.type, attachment_id: item.attachment_id });
    }
  }
  return out;
}

function parseCompactionRequest(value: unknown): SubjectCompactionRequest | null {
  if (!isObj(value)) return null;
  const state = value.state;
  if (state !== "queued" && state !== "running" && state !== "done" && state !== "failed") return null;
  const outcome = value.outcome === "compacted" || value.outcome === "unchanged" ? value.outcome : null;
  return {
    state,
    outcome,
    error: typeof value.error === "string" ? value.error : null,
  };
}

function parseTurnPreview(value: unknown): SubjectTurnPreview | null {
  if (!isObj(value) || typeof value.seq !== "number" || typeof value.text !== "string") return null;
  const reasoning = typeof value.reasoning === "string" ? value.reasoning : "";
  const tool_names = Array.isArray(value.tool_names)
    ? value.tool_names.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  if (!value.text && !reasoning && tool_names.length === 0) return null;
  return { seq: value.seq, text: value.text, reasoning, tool_names };
}

function parseSubjectTurn(row: Record<string, unknown>): SubjectTurn {
  return {
    turn_id: typeof row.turn_id === "string" ? row.turn_id : "",
    requestId: String(row.client_request_id ?? ""),
    branch_id: String(row.branch_id ?? ""),
    delivery_id: String(row.delivery_id ?? ""),
    instance_id: typeof row.instance_id === "string" ? row.instance_id : null,
    generation: Number(row.generation),
    purpose: row.purpose === "supplement" || row.purpose === "targeted" ? row.purpose : "task",
    target_turn_id: typeof row.target_turn_id === "string" ? row.target_turn_id : null,
    iteration: typeof row.iteration === "number" ? row.iteration : null,
    position: typeof row.position === "number" ? row.position : null,
    sequence: String(row.sequence ?? "0"),
    message_id: String(row.message_id ?? ""),
    agent_id: String(row.agent_id ?? ""),
    agent_name: String(row.agent_name ?? "九夏助手"),
    state: String(row.state ?? "completed"),
    pause_mode: row.pause_mode === "soft" || row.pause_mode === "hard" ? row.pause_mode : null,
    text: String(row.text ?? ""),
    blocks: parseRoomBlocks(row.blocks),
    error: typeof row.error === "string" ? row.error : null,
    submitted_at: typeof row.submitted_at === "string" ? row.submitted_at : null,
    finished_at: typeof row.finished_at === "string" ? row.finished_at : null,
    reply: isObj(row.reply) && typeof row.reply.text === "string"
      ? { message_id: String(row.reply.message_id ?? ""), text: row.reply.text }
      : null,
    tool_calls: Array.isArray(row.tool_calls)
      ? row.tool_calls.filter(isObj).map((tc) => ({
        call_id: String(tc.call_id ?? ""),
        name: String(tc.name ?? ""),
        state: String(tc.state ?? ""),
        error: typeof tc.error === "string" ? tc.error : null,
      }))
      : [],
    human_input: parseHumanInput(row.human_input),
    preview: parseTurnPreview(row.preview),
  };
}

function parseRoomTranscriptPayload(data: unknown): SubjectRoomTranscript {
  const obj = isObj(data) ? data : {};
  const turns = Array.isArray(obj.turns)
    ? obj.turns.filter(isObj).map(parseSubjectTurn)
    : [];
  return {
    turns,
    humanInputEnabled: obj.human_input_enabled === true,
    attachmentsEnabled: obj.attachments_enabled === true,
    readOnly: obj.read_only === true,
  };
}

/** 面向桌面单一零配置助手的 Subject 后台接入客户端。 */
export function createSubjectAssistantClient(auth?: DesktopAuthController, signal?: AbortSignal) {
  async function post<T = Record<string, unknown>>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await fetch(path, {
      method: "POST",
      signal,
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const code = isObj(data) && typeof data.error === "string" ? data.error : "";
      const message = isObj(data) && typeof data.message === "string" ? data.message : code || `HTTP ${res.status}`;
      if (res.status === 401 && code === "UNAUTHENTICATED") auth?.onUnauthorized();
      if (res.status === 423 && code === "SESSION_LOCKED") auth?.onLocked();
      throw Object.assign(new Error(message), { code, status: res.status }) as SubjectApiError;
    }
    return data as T;
  }

  async function listEndpoints(): Promise<string[]> {
    try {
      const data = await post<{ items?: unknown[] }>("/api/subject/agent-templates/endpoints", { cursor: null });
      if (!Array.isArray(data.items)) return [];
      return data.items
        .map((item) => (typeof item === "string" ? item : isObj(item) && typeof item.name === "string" ? item.name : ""))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  async function rows(action: string, params: Record<string, unknown>) {
    const items: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: unknown[]; next_cursor?: string } = await post("/api/subject/project/" + action, { ...params, cursor });
      items.push(...page.items.filter(isObj));
      cursor = page.next_cursor ?? null;
    } while (cursor);
    return items;
  }

  async function discover(): Promise<SubjectDiscovery> {
    const [all, endpoints] = await Promise.all([rows("project-list", { include_archived: false }), listEndpoints()]);
    const projects = all
      .filter(row => row.member_role !== "member")
      .map((row) => ({
        project_id: String(row.project_id ?? ""),
        name: String(row.name ?? ""),
        archived: row.archived === true,
      }))
      .filter((p) => Boolean(p.project_id) && !p.archived && ["桌面助手", "快捷对话"].includes(p.name));

    const bindings: SubjectRoomBinding[] = [];
    await Promise.all(projects.map(async (proj) => {
      const params = { project_id: proj.project_id, include_archived: false };
      const [agents, rooms] = await Promise.all([
        rows("project-agent-list", { ...params, include_runtime: true }),
        rows("room-list", { ...params, include_member_summary: true }),
      ]);
      const agentMap = new Map<string, { id: string; name: string; phase: string }>();
      for (const row of agents) {
        if (!isObj(row) || row.archived === true) continue;
        const id = String(row.agent_id ?? "");
        if (!id) continue;
        const phase = String(row.phase ?? (isObj(row.runtime) ? row.runtime.phase ?? "stopped" : "stopped"));
        agentMap.set(id, { id, name: String(row.name ?? "九夏助手"), phase });
      }
      const quick = proj.name === "快捷对话";
      const candidates = rooms.filter(r => !r.archived && typeof r.room_id === "string" &&
        (quick ? String(r.name).startsWith("日常对话 · ") : /^(桌面会话|桌面接管会话)( · .+)?$/.test(String(r.name))));
      await Promise.all(candidates.map(async rm => {
        const roomId = String(rm.room_id);
        const roomName = String(rm.name);
        const members = (await rows("room-member-list", { project_id: proj.project_id, room_id: roomId }))
          .filter(m => !m.archived);
        if (members.length !== 1) return;
        const agent = agentMap.get(String(members[0]?.agent_id));
        if (!agent || !(quick ? agent.name === "九夏助手" : /^(九夏助手 · .+|桌面接管助手)$/.test(agent.name))) return;
        bindings.push({
          key: `${proj.project_id}:${roomId}:${agent.id}`,
          projectId: proj.project_id,
          projectName: proj.name,
          roomId,
          roomName,
          roomRevision: Number(rm.revision ?? 0),
          agentId: agent.id,
          agentName: agent.name,
          phase: agent.phase,
        });
      }));
    }));

    bindings.sort((a, b) => {
      const score = (item: SubjectRoomBinding) =>
        (item.phase === "ready" ? 8 : 0)
        + (item.projectName === "桌面助手" ? 4 : 0)
        + (item.agentName.includes("九夏") ? 2 : 0);
      return score(b) - score(a) || a.key.localeCompare(b.key);
    });
    return { bindings, endpoints };
  }

  async function startAgent(projectId: string, agentId: string): Promise<string> {
    const res = await post<{ phase?: string }>("/api/subject/project/project-agent-start", {
      project_id: projectId, agent_id: agentId,
    });
    if (res.phase !== "ready") throw new Error("九夏还未就绪，请稍后重试。");
    return res.phase;
  }

  async function stopAgent(projectId: string, agentId: string): Promise<void> {
    await post("/api/subject/project/project-agent-stop", { project_id: projectId, agent_id: agentId });
  }

  async function restartAgent(projectId: string, agentId: string): Promise<string> {
    await stopAgent(projectId, agentId);
    return startAgent(projectId, agentId);
  }
  // 为每个账号记录初始化请求号，断网重试时使用服务端的幂等回执。
  function requestKey(scope: string) {
    const key = "jiuxia.desktop." + JSON.stringify([auth?.user.value?.user_id, scope]);
    const saved = localStorage.getItem(key);
    if (saved) return saved;
    const value = crypto.randomUUID().replaceAll("-", "");
    localStorage.setItem(key, value);
    return value;
  }

  async function ensureUnifiedSession(endpoint: string): Promise<SubjectRoomBinding> {
    const projectKey = requestKey("workspace");
    const { project_id: projectId, name: projectName } = await post<{ project_id: string; name: string }>(
      "/api/subject/project/project-create", {
        request_id: "desk_project_" + projectKey, name: "桌面助手", description: "桌面常驻九夏助手工作空间",
      });
    const suffix = requestKey(projectId + "." + endpoint);
    const targetName = "九夏助手 · " + endpoint.slice(0, 80);
    const tpl = await post<{ template_id: string; revision: number }>("/api/subject/agent-templates/create", {
      request_id: "desk_template_" + suffix,
      config: {
        metadata: {
          namespace: "jiuxia",
          name: `desktop_assistant_${suffix}`,
          title: `九夏桌面助手 · ${endpoint.slice(0, 48)}`,
          description: "统一桌面交互与跨窗口协作助手",
          tags: ["desktop", "assistant"],
          deprecated: false,
          icon: "",
        },
        model: { endpoint_name: endpoint, model_overrides: null },
        prompt: { system_prompt: buildDesktopTakeoverSystemPrompt() },
        context_policy: {
          max_iterations: -1,
          communication_timeout: 300,
          window: null,
          overrides: null,
        },
        available_members: [{
          namespace: "ghrah",
          name: "core",
          member: "ghrah.core.conversation",
          type: "operation",
          version: "0.1.0",
          ability_type: "external",
        }],
      },
    });
    const createdAgent = await post<{ agent_id: string; name?: string }>("/api/subject/project/project-agent-create", {
      request_id: "desk_agent_" + suffix,
      project_id: projectId,
      name: targetName,
      description: "统一桌面交互助手",
      template_id: tpl.template_id,
      template_revision: tpl.revision,
      abilities: [{
        package: "ghrah.core",
        version: "0.1.0",
        member: "conversation",
        kind: "operation",
      }],
    });
    const agentId = createdAgent.agent_id;
    const agentName = createdAgent.name ?? targetName;
    const phase = await startAgent(projectId, agentId);
    const roomLabel = "桌面会话 · " + endpoint.slice(0, 80);
    const createdRoom = await post<{ room_id: string; name?: string; revision?: number }>("/api/subject/project/room-create", {
      request_id: "desk_room_" + suffix,
      project_id: projectId,
      name: roomLabel,
    });
    const members = await rows("room-member-list", { project_id: projectId, room_id: createdRoom.room_id });
    if (members.length && (members.length !== 1 || members[0]?.agent_id !== agentId || members[0]?.archived)) {
      throw new Error("会话成员已变化，请在 Subject 检查后重试。");
    }
    if (!members.length) await post("/api/subject/project/room-member-add", {
      project_id: projectId,
      room_id: createdRoom.room_id,
      agent_id: agentId,
      expected_revision: Number(createdRoom.revision ?? 0),
    });

    return {
      key: `${projectId}:${createdRoom.room_id}:${agentId}`,
      projectId,
      projectName,
      roomId: createdRoom.room_id,
      roomName: createdRoom.name ?? roomLabel,
      agentId,
      agentName,
      phase,
    };
  }

  async function readRoomTranscript(projectId: string, roomId: string): Promise<SubjectRoomTranscript> {
    const data = await post<Record<string, unknown>>("/api/project-room/transcript", {
      project_id: projectId, room_id: roomId,
    });
    return parseRoomTranscriptPayload(data);
  }

  function subscribeRoomTranscript(params: {
    readonly projectId: string;
    readonly roomId: string;
    readonly onSnapshot: (snapshot: SubjectRoomTranscript) => void;
    readonly onDisconnect?: () => void;
  }): () => void {
    if (typeof EventSource === "undefined") {
      params.onDisconnect?.();
      return () => {};
    }
    const query = new URLSearchParams({
      project_id: params.projectId,
      room_id: params.roomId,
    });
    const source = new EventSource(`/api/project-room/stream?${query.toString()}`);
    let closed = false;
    const stop = () => {
      if (closed) return;
      closed = true;
      source.close();
    };
    const onAbort = () => stop();
    signal?.addEventListener("abort", onAbort, { once: true });

    source.addEventListener("transcript", (ev) => {
      if (closed) return;
      try {
        const parsed: unknown = JSON.parse((ev as MessageEvent<string>).data);
        params.onSnapshot(parseRoomTranscriptPayload(parsed));
      } catch {
        // 忽略损坏帧，等待下一帧或轮询恢复。
      }
    });
    source.addEventListener("auth", (ev) => {
      if (closed) return;
      stop();
      try {
        const parsed: unknown = JSON.parse((ev as MessageEvent<string>).data);
        const code = isObj(parsed) && typeof parsed.code === "string" ? parsed.code : "";
        if (code === "SESSION_LOCKED") auth?.onLocked();
        else auth?.onUnauthorized();
      } catch {
        auth?.onUnauthorized();
      }
    });
    source.addEventListener("error", () => {
      if (closed) return;
      stop();
      params.onDisconnect?.();
    });
    return () => {
      signal?.removeEventListener("abort", onAbort);
      stop();
    };
  }

  async function readBranchTranscript(
    binding: SubjectRoomBinding,
    branchId: string,
    maxPages = 3,
  ): Promise<SubjectTurn[]> {
    const pages: SubjectTurn[][] = [];
    let before: string | undefined;
    for (let i = 0; i < maxPages; i += 1) {
      const data = await post<{ turns?: unknown[]; next_before?: string | null }>(
        "/api/subject/project/project-agent-branch-transcript",
        {
          project_id: binding.projectId,
          agent_id: binding.agentId,
          branch_id: branchId,
          ...(before ? { before } : {}),
        },
      );
      const parsed = Array.isArray(data.turns) ? data.turns.filter(isObj).map(parseSubjectTurn) : [];
      pages.unshift(parsed);
      if (typeof data.next_before !== "string" || !data.next_before) break;
      before = data.next_before;
    }
    return pages.flat();
  }

  async function readAgentUsage(
    binding: SubjectRoomBinding,
    window: "24h" | "7d" | "all" = "7d",
  ): Promise<SubjectAgentUsage | null> {
    const data = await post<{ window?: unknown; totals?: unknown }>(
      "/api/subject/project/project-agent-usage",
      {
        project_id: binding.projectId,
        agent_id: binding.agentId,
        window,
      },
    );
    const totals = isObj(data.totals) ? data.totals : null;
    if (!totals) return null;
    return {
      window: typeof data.window === "string" ? data.window : window,
      calls: typeof totals.calls === "number" ? totals.calls : 0,
      measuredCalls: typeof totals.measured_calls === "number" ? totals.measured_calls : 0,
      inputTokens: typeof totals.input_tokens === "number" ? totals.input_tokens : null,
      outputTokens: typeof totals.output_tokens === "number" ? totals.output_tokens : null,
      cacheReadTokens: typeof totals.cache_read_tokens === "number" ? totals.cache_read_tokens : null,
    };
  }

  async function readTranscript(projectId: string, roomId: string): Promise<SubjectTurn[]> {
    return (await readRoomTranscript(projectId, roomId)).turns as SubjectTurn[];
  }

  async function discoverHostLocations(): Promise<SubjectHostLocations> {
    let defaultPath = "";
    const candidates: SubjectHostCandidate[] = [];
    const protectedRoots: string[] = [];
    try {
      const res = await fetch("/observer/desktop/host-locations", { signal, cache: "no-store" });
      if (res.ok) {
        const data: unknown = await res.json().catch(() => null);
        if (isObj(data)) {
          if (typeof data.default_path === "string") defaultPath = data.default_path;
          if (Array.isArray(data.candidates)) {
            for (const row of data.candidates) {
              if (isObj(row) && typeof row.label === "string" && typeof row.path === "string" && row.path) {
                candidates.push({ label: row.label, path: row.path });
              }
            }
          }
        }
      }
    } catch {
      // 忽略网络错误，尝试从实例存储报告推导本机路径。
    }
    try {
      const storage = await post<Record<string, unknown>>("/api/subject/instance-storage", {});
      const wsInfo = isObj(storage.workspace) ? storage.workspace : null;
      if (wsInfo && Array.isArray(wsInfo.protected)) {
        for (const item of wsInfo.protected) {
          if (isObj(item) && typeof item.path === "string" && item.path) {
            protectedRoots.push(item.path);
          }
        }
      }
      if (!defaultPath && Array.isArray(storage.paths)) {
        for (const entry of storage.paths) {
          if (!isObj(entry) || typeof entry.path !== "string") continue;
          const idx = entry.path.indexOf("/.agentconf");
          if (idx > 0) {
            defaultPath = entry.path.slice(0, idx);
            break;
          }
        }
        if (defaultPath) {
          candidates.push(
            { label: "此计算机", path: defaultPath },
            { label: "文稿", path: `${defaultPath}/Documents` },
            { label: "桌面", path: `${defaultPath}/Desktop` },
            { label: "工作区", path: `${defaultPath}/Workspace` },
          );
        }
      }
    } catch {
      // 实例存储只读接口不可用时仍保留已探测结果。
    }
    return { defaultPath, candidates, protectedRoots };
  }

  async function pickHostFolder(initialPath?: string): Promise<SubjectHostFolderPick> {
    try {
      const res = await fetch("/observer/desktop/pick-folder", {
        method: "POST",
        signal,
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(initialPath ? { initial_path: initialPath } : {}),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const code = isObj(data) && typeof data.error === "string" ? data.error : "";
        if (res.status === 401 && code === "UNAUTHENTICATED") auth?.onUnauthorized();
        if (res.status === 423 && code === "SESSION_LOCKED") auth?.onLocked();
        if (res.status === 404) return { supported: false, cancelled: false };
        const message = isObj(data) && typeof data.message === "string" ? data.message : "无法打开系统文件夹选择器。";
        return { supported: false, cancelled: false, error: message };
      }
      if (!isObj(data)) return { supported: false, cancelled: false };
      return {
        supported: data.supported === true,
        cancelled: data.cancelled === true,
        ...(typeof data.path === "string" ? { path: data.path } : {}),
        ...(typeof data.name === "string" ? { name: data.name } : {}),
        ...(typeof data.error === "string" ? { error: data.error } : {}),
      };
    } catch {
      return { supported: false, cancelled: false };
    }
  }

  async function browseHostFolders(path?: string): Promise<SubjectHostFolderBrowse> {
    const query = path ? `?path=${encodeURIComponent(path)}` : "";
    const res = await fetch(`/observer/desktop/browse-folders${query}`, { signal, cache: "no-store" });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok || !isObj(data)) {
      const code = isObj(data) && typeof data.error === "string" ? data.error : "";
      const message = isObj(data) && typeof data.message === "string" ? data.message : code || `HTTP ${res.status}`;
      if (res.status === 401 && code === "UNAUTHENTICATED") auth?.onUnauthorized();
      if (res.status === 423 && code === "SESSION_LOCKED") auth?.onLocked();
      throw Object.assign(new Error(message), { code, status: res.status }) as SubjectApiError;
    }
    const entries: SubjectHostFolderEntry[] = Array.isArray(data.entries)
      ? data.entries
        .filter((row): row is Record<string, unknown> => isObj(row) && typeof row.name === "string" && typeof row.path === "string")
        .map((row) => ({ name: String(row.name), path: String(row.path) }))
      : [];
    return {
      path: typeof data.path === "string" ? data.path : "",
      name: typeof data.name === "string" ? data.name : "",
      parent: typeof data.parent === "string" ? data.parent : null,
      home: typeof data.home === "string" ? data.home : "",
      entries,
      truncated: data.truncated === true,
    };
  }

  async function listWorkspaces(projectId: string): Promise<{ readonly items: SubjectWorkspaceMount[]; readonly revision: number }> {
    const items: SubjectWorkspaceMount[] = [];
    let cursor: string | null = null;
    let revision = 0;
    do {
      const page: { items?: unknown[]; next_cursor?: string | null; revision?: number } = await post(
        "/api/subject/project/workspace-list",
        { project_id: projectId, cursor },
      );
      if (typeof page.revision === "number") revision = page.revision;
      if (Array.isArray(page.items)) {
        for (const row of page.items) {
          if (!isObj(row) || typeof row.workspace_id !== "string" || typeof row.path !== "string") continue;
          items.push({
            workspace_id: row.workspace_id,
            name: typeof row.name === "string" ? row.name : row.path,
            path: row.path,
            is_default: row.is_default === true,
            available: row.available !== false,
          });
        }
      }
      cursor = typeof page.next_cursor === "string" ? page.next_cursor : null;
    } while (cursor !== null);
    return { items, revision };
  }

  async function attachWorkspace(params: {
    readonly projectId: string;
    readonly expectedRevision: number;
    readonly name: string;
    readonly path: string;
    readonly requestId?: string;
  }): Promise<SubjectWorkspaceMount> {
    const row = await post<Record<string, unknown>>("/api/subject/project/workspace-attach", {
      request_id: params.requestId ?? crypto.randomUUID(),
      project_id: params.projectId,
      expected_revision: params.expectedRevision,
      name: params.name,
      path: params.path,
    });
    return {
      workspace_id: String(row.workspace_id ?? ""),
      name: String(row.name ?? params.name),
      path: String(row.path ?? params.path),
      is_default: row.is_default === true,
      available: row.available !== false,
    };
  }

  async function getAgentWorkspace(projectId: string, agentId: string): Promise<SubjectWorkspaceConfig> {
    const data = await post<Record<string, unknown>>("/api/subject/project/workspace-agent-get", {
      project_id: projectId,
      agent_id: agentId,
    });
    const override = isObj(data.override)
      && typeof data.override.workspace_id === "string"
      && typeof data.override.subpath === "string"
      ? { workspace_id: data.override.workspace_id, subpath: data.override.subpath }
      : null;
    const problem = isObj(data.problem) && typeof data.problem.message === "string"
      ? {
        ...(typeof data.problem.code === "string" ? { code: data.problem.code } : {}),
        message: data.problem.message,
      }
      : null;
    return {
      revision: Number(data.revision ?? 0),
      current: typeof data.current === "string" ? data.current : null,
      next_start: typeof data.next_start === "string" ? data.next_start : null,
      problem,
      override,
      read_roots: Array.isArray(data.read_roots) ? data.read_roots.filter((r): r is string => typeof r === "string") : [],
      write_roots: Array.isArray(data.write_roots) ? data.write_roots.filter((r): r is string => typeof r === "string") : [],
    };
  }

  async function configureAgentWorkspace(params: {
    readonly projectId: string;
    readonly agentId: string;
    readonly expectedRevision: number;
    readonly override: SubjectWorkspaceLocation | null;
    readonly readRoots: readonly string[];
    readonly writeRoots: readonly string[];
  }): Promise<SubjectWorkspaceConfig> {
    await post("/api/subject/project/workspace-agent-configure", {
      project_id: params.projectId,
      agent_id: params.agentId,
      expected_revision: params.expectedRevision,
      override: params.override ? { ...params.override } : null,
      read_roots: [...params.readRoots],
      write_roots: [...params.writeRoots],
    });
    return getAgentWorkspace(params.projectId, params.agentId);
  }

  async function listAgentAbilities(projectId: string, agentId: string): Promise<SubjectAgentAbility[]> {
    const items: SubjectAgentAbility[] = [];
    let cursor: SubjectAbilityRef | null = null;
    do {
      const page: { items?: unknown[]; next_cursor?: unknown } = await post(
        "/api/subject/project/project-agent-ability-list",
        { project_id: projectId, agent_id: agentId, cursor },
      );
      if (Array.isArray(page.items)) {
        for (const row of page.items) {
          if (!isObj(row) || !isObj(row.ref)) continue;
          const ref = row.ref;
          if (typeof ref.package !== "string" || typeof ref.version !== "string" || typeof ref.member !== "string") continue;
          items.push({
            ref: { package: ref.package, version: ref.version, member: ref.member },
            visible: row.visible === true,
            bind: row.bind === true,
          });
        }
      }
      cursor = isObj(page.next_cursor)
        && typeof page.next_cursor.package === "string"
        && typeof page.next_cursor.version === "string"
        && typeof page.next_cursor.member === "string"
        ? {
          package: page.next_cursor.package,
          version: page.next_cursor.version,
          member: page.next_cursor.member,
        }
        : null;
    } while (cursor !== null);
    return items;
  }

  async function updateAgentAbilities(
    projectId: string,
    agentId: string,
    members: readonly SubjectAgentAbility[],
  ): Promise<void> {
    await post("/api/subject/project/project-agent-ability-update-members", {
      project_id: projectId,
      agent_id: agentId,
      members: members.map((item) => ({
        ref: { ...item.ref },
        visible: item.visible,
        bind: item.bind,
      })),
    });
  }

  async function respondHumanInput(params: {
    readonly projectId: string;
    readonly roomId: string;
    readonly agentId: string;
    readonly requestId: string;
    readonly kind: "ask" | "workspace_write" | "workspace_shell";
    readonly answers: readonly SubjectAskAnswer[] | SubjectApprovalAnswer | null;
  }): Promise<void> {
    await post("/api/project-room/respond", {
      project_id: params.projectId,
      room_id: params.roomId,
      agent_id: params.agentId,
      request_id: params.requestId,
      kind: params.kind,
      answers: params.answers,
    });
  }

  async function readTurnSteps(params: {
    readonly projectId: string;
    readonly agentId: string;
    readonly branchId: string;
    readonly turnId: string;
    readonly roomId?: string;
  }): Promise<SubjectTurnStep[]> {
    const pages: SubjectTurnStep[][] = [];
    let beforeStep: string | undefined;
    for (let i = 0; i < 4; i += 1) {
      const data = await post<{ steps?: unknown[]; next_before?: string | null }>(
        "/api/subject/project/project-agent-chain-turn",
        {
          project_id: params.projectId,
          agent_id: params.agentId,
          branch_id: params.branchId,
          turn_id: params.turnId,
          ...(params.roomId ? { room_id: params.roomId } : {}),
          ...(beforeStep ? { before_step: beforeStep } : {}),
        },
      );
      const parsed: SubjectTurnStep[] = Array.isArray(data.steps)
        ? data.steps.filter(isObj).map((step) => ({
          node_id: String(step.node_id ?? ""),
          kind: String(step.kind ?? ""),
          tool_name: typeof step.tool_name === "string" ? step.tool_name : null,
          error_code: typeof step.error_code === "string" ? step.error_code : null,
          recorded_at: String(step.recorded_at ?? ""),
          output: typeof step.output === "string" ? step.output : null,
        }))
        : [];
      pages.unshift(parsed);
      if (typeof data.next_before !== "string" || !data.next_before) break;
      beforeStep = data.next_before;
    }
    return pages.flat();
  }

  async function browseWorkspace(params: {
    readonly projectId: string;
    readonly workspaceId: string;
    readonly path?: string;
    readonly offset?: number;
  }): Promise<SubjectWorkspaceBrowse> {
    const data = await post<Record<string, unknown>>("/api/subject/project/workspace-browse", {
      project_id: params.projectId,
      workspace_id: params.workspaceId,
      path: params.path ?? "",
      offset: params.offset ?? 0,
    });
    const entries: SubjectWorkspaceBrowseEntry[] = Array.isArray(data.entries)
      ? data.entries.filter(isObj).map((entry) => ({
        name: String(entry.name ?? ""),
        path: String(entry.path ?? ""),
        kind: entry.kind === "directory" ? "directory" : "file",
        size: typeof entry.size === "number" ? entry.size : null,
      }))
      : [];
    return {
      workspace_id: String(data.workspace_id ?? params.workspaceId),
      workspace_name: String(data.workspace_name ?? ""),
      path: String(data.path ?? ""),
      parent: typeof data.parent === "string" ? data.parent : null,
      entries,
      total: Number(data.total ?? entries.length),
      offset: Number(data.offset ?? 0),
      next_offset: typeof data.next_offset === "number" ? data.next_offset : null,
    };
  }

  async function previewWorkspaceFile(params: {
    readonly projectId: string;
    readonly workspaceId: string;
    readonly path: string;
    readonly offset?: number;
  }): Promise<SubjectFilePreview> {
    const data = await post<Record<string, unknown>>("/api/subject/project/workspace-file-preview", {
      project_id: params.projectId,
      workspace_id: params.workspaceId,
      path: params.path,
      offset: params.offset ?? 0,
    });
    const kind = data.kind === "image" || data.kind === "binary" || data.kind === "too_large"
      ? data.kind : "text";
    return {
      workspace_id: String(data.workspace_id ?? params.workspaceId),
      path: String(data.path ?? params.path),
      name: String(data.name ?? params.path.split("/").at(-1) ?? params.path),
      kind,
      mime: String(data.mime ?? "text/plain"),
      size: Number(data.size ?? 0),
      offset: Number(data.offset ?? 0),
      next_offset: typeof data.next_offset === "number" ? data.next_offset : null,
      truncated: data.truncated === true,
      ...(typeof data.max_bytes === "number" ? { max_bytes: data.max_bytes } : {}),
      ...(typeof data.content === "string" ? { content: data.content } : {}),
      ...(typeof data.data === "string" ? { data: data.data } : {}),
    };
  }

  async function readWorkspaceTextFile(params: {
    readonly projectId: string;
    readonly workspaceId: string;
    readonly path: string;
  }): Promise<SubjectFilePreview> {
    const first = await previewWorkspaceFile({ ...params, offset: 0 });
    if (first.kind !== "text" || first.next_offset === null) return first;
    const chunks = [first.content ?? ""];
    let lastChunk = first;
    for (let guard = 0; guard < 12 && lastChunk.next_offset !== null; guard += 1) {
      lastChunk = await previewWorkspaceFile({ ...params, offset: lastChunk.next_offset });
      if (lastChunk.kind !== "text") break;
      chunks.push(lastChunk.content ?? "");
    }
    return {
      ...first,
      content: chunks.join(""),
      next_offset: lastChunk.next_offset,
      truncated: first.truncated || lastChunk.next_offset !== null,
    };
  }

  async function sendMessage(params: {
    readonly projectId: string;
    readonly roomId: string;
    readonly agentId: string;
    readonly text?: string;
    readonly blocks?: readonly SubjectRoomBlock[];
    readonly clientRequestId: string;
    readonly purpose?: "task" | "supplement";
  }) {
    const useBlocks = Boolean(params.blocks && params.blocks.length > 0);
    return post("/api/project-room/messages", {
      project_id: params.projectId,
      room_id: params.roomId,
      agent_id: params.agentId,
      client_request_id: params.clientRequestId,
      ...(params.purpose ? { purpose: params.purpose } : {}),
      ...(useBlocks ? { blocks: params.blocks } : { text: params.text ?? "" }),
    });
  }

  async function uploadRoomAttachment(params: {
    readonly projectId: string;
    readonly roomId: string;
    readonly file: File;
    readonly uploadSignal?: AbortSignal;
    readonly onProgress?: (ratio: number) => void;
  }): Promise<SubjectAttachment> {
    const receipt = await post<{ upload_token?: unknown }>("/api/project-room/attachment-reserve", {
      project_id: params.projectId,
      room_id: params.roomId,
    });
    if (typeof receipt.upload_token !== "string" || !/^[0-9a-f]{32}$/.test(receipt.upload_token)) {
      throw new Error("无法取得附件上传令牌");
    }
    const url = `/api/project-room/attachment-upload?upload_token=${receipt.upload_token}`;
    return new Promise<SubjectAttachment>((resolve, reject) => {
      if (signal?.aborted || params.uploadSignal?.aborted) {
        reject(new DOMException("上传已取消", "AbortError"));
        return;
      }
      const xhr = new XMLHttpRequest();
      const abort = () => xhr.abort();
      const cleanup = () => {
        signal?.removeEventListener("abort", abort);
        params.uploadSignal?.removeEventListener("abort", abort);
      };
      xhr.open("POST", url);
      xhr.responseType = "json";
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) params.onProgress?.(ev.loaded / ev.total);
      };
      xhr.onload = () => {
        cleanup();
        const data: unknown = xhr.response;
        if (xhr.status >= 200 && xhr.status < 300 && isObj(data)
          && typeof data.attachment_id === "string"
          && typeof data.filename === "string"
          && typeof data.mime === "string"
          && typeof data.size === "number") {
          resolve({
            attachment_id: data.attachment_id,
            filename: data.filename,
            mime: data.mime,
            size: data.size,
          });
          return;
        }
        const code = isObj(data) && typeof data.error === "string" ? data.error : "";
        const message = isObj(data) && typeof data.message === "string" ? data.message : code || `HTTP ${xhr.status}`;
        if (xhr.status === 401 && code === "UNAUTHENTICATED") auth?.onUnauthorized();
        if (xhr.status === 423 && code === "SESSION_LOCKED") auth?.onLocked();
        reject(Object.assign(new Error(message), { code, status: xhr.status }) as SubjectApiError);
      };
      xhr.onerror = () => { cleanup(); reject(new Error("上传连接失败")); };
      xhr.onabort = () => { cleanup(); reject(new DOMException("上传已取消", "AbortError")); };
      signal?.addEventListener("abort", abort, { once: true });
      params.uploadSignal?.addEventListener("abort", abort, { once: true });
      const form = new FormData();
      form.append("file", params.file, params.file.name);
      xhr.send(form);
    });
  }

  async function readRoomAttachmentPart(params: {
    readonly projectId: string;
    readonly roomId: string;
    readonly attachmentId: string;
    readonly offset?: number;
  }): Promise<SubjectAttachmentPart> {
    const data = await post<Record<string, unknown>>("/api/project-room/attachment-read", {
      project_id: params.projectId,
      room_id: params.roomId,
      attachment_id: params.attachmentId,
      offset: params.offset ?? 0,
    });
    return {
      attachment_id: String(data.attachment_id ?? params.attachmentId),
      filename: String(data.filename ?? "附件"),
      mime: String(data.mime ?? "application/octet-stream"),
      size: Number(data.size ?? 0),
      offset: Number(data.offset ?? 0),
      next_offset: typeof data.next_offset === "number" ? data.next_offset : null,
      data: typeof data.data === "string" ? data.data : "",
    };
  }

  async function readRoomAttachmentBlob(params: {
    readonly projectId: string;
    readonly roomId: string;
    readonly attachmentId: string;
  }): Promise<{ readonly meta: SubjectAttachment; readonly blob: Blob }> {
    const first = await readRoomAttachmentPart({ ...params, offset: 0 });
    const bytes = new Uint8Array(first.size);
    let currentPart = first;
    let offset = 0;
    for (let guard = 0; guard < 256; guard += 1) {
      const bin = atob(currentPart.data);
      for (let i = 0; i < bin.length && offset + i < bytes.length; i += 1) {
        bytes[offset + i] = bin.charCodeAt(i);
      }
      offset += bin.length;
      if (currentPart.next_offset === null || offset >= bytes.length) break;
      currentPart = await readRoomAttachmentPart({ ...params, offset: currentPart.next_offset });
    }
    return {
      meta: {
        attachment_id: first.attachment_id,
        filename: first.filename,
        mime: first.mime,
        size: first.size,
      },
      blob: new Blob([bytes], { type: first.mime }),
    };
  }

  async function createConversation(
    binding: SubjectRoomBinding,
    label?: string,
    endpointHint?: string,
  ): Promise<SubjectRoomBinding> {
    const inferredSuffix = binding.agentName.startsWith("九夏助手 · ")
      ? binding.agentName.slice("九夏助手 · ".length)
      : /^(桌面接管会话|桌面会话|日常对话) · (.+)$/.exec(binding.roomName)?.[2] ?? "";
    const endpointSuffix = (
      /^\d{2}:\d{2}(:\d{2})?$/.test(inferredSuffix) ? "" : inferredSuffix
    ) || (endpointHint?.trim().slice(0, 80) ?? "");
    const tag = (label?.trim() || new Date().toLocaleTimeString("zh-CN", {
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    })).slice(0, 32);
    const branch = await post<{ branch_id?: string }>("/api/subject/project/project-agent-branch-create", {
      request_id: "desk_branch_" + crypto.randomUUID().replaceAll("-", ""),
      project_id: binding.projectId,
      agent_id: binding.agentId,
      name: `对话 ${tag}`,
    });
    if (typeof branch.branch_id !== "string" || !branch.branch_id) {
      throw new Error("创建独立对话分支失败");
    }
    const roomName = endpointSuffix ? `桌面会话 · ${tag} · ${endpointSuffix}` : `桌面会话 · ${tag}`;
    const createdRoom = await post<{ room_id: string; name?: string; revision?: number }>(
      "/api/subject/project/room-create",
      {
        request_id: "desk_room_" + crypto.randomUUID().replaceAll("-", ""),
        project_id: binding.projectId,
        name: roomName,
      },
    );
    await post("/api/subject/project/room-member-add", {
      project_id: binding.projectId,
      room_id: createdRoom.room_id,
      agent_id: binding.agentId,
      expected_revision: Number(createdRoom.revision ?? 0),
      branch_id: branch.branch_id,
    });
    return {
      key: `${binding.projectId}:${createdRoom.room_id}:${binding.agentId}`,
      projectId: binding.projectId,
      projectName: binding.projectName,
      roomId: createdRoom.room_id,
      roomName: createdRoom.name ?? roomName,
      roomRevision: Number(createdRoom.revision ?? 0) + 1,
      agentId: binding.agentId,
      agentName: binding.agentName,
      phase: binding.phase,
    };
  }

  async function forkConversation(params: {
    readonly binding: SubjectRoomBinding;
    readonly sourceBranchId: string;
    readonly nodeId: string;
    readonly label?: string;
    readonly endpointHint?: string;
  }): Promise<{ readonly binding: SubjectRoomBinding; readonly branchId: string }> {
    const { binding } = params;
    const inferredSuffix = binding.agentName.startsWith("九夏助手 · ")
      ? binding.agentName.slice("九夏助手 · ".length)
      : /^(桌面接管会话|桌面会话|日常对话) · (.+)$/.exec(binding.roomName)?.[2] ?? "";
    const endpointSuffix = (
      /^\d{2}:\d{2}(:\d{2})?$/.test(inferredSuffix) ? "" : inferredSuffix
    ) || (params.endpointHint?.trim().slice(0, 80) ?? "");
    const cleanLabel = (params.label?.replace(/\s+/g, " ").trim() || new Date().toLocaleTimeString("zh-CN", {
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    })).slice(0, 20);
    const shortRand = crypto.randomUUID().replaceAll("-", "").slice(0, 6);
    const branchName = `分叉 ${cleanLabel} ${shortRand}`.slice(0, 64);
    const forked = await post<{ branch_id?: string }>("/api/subject/project/project-agent-chain-fork", {
      request_id: "desk_fork_" + crypto.randomUUID().replaceAll("-", ""),
      project_id: binding.projectId,
      agent_id: binding.agentId,
      branch_id: params.sourceBranchId,
      node_id: params.nodeId,
      terminal_only: true,
      name: branchName,
    });
    if (typeof forked.branch_id !== "string" || !forked.branch_id) {
      throw new Error("分叉对话分支失败");
    }
    const roomName = endpointSuffix
      ? `桌面会话 · 分叉 · ${cleanLabel} · ${endpointSuffix}`
      : `桌面会话 · 分叉 · ${cleanLabel}`;
    const createdRoom = await post<{ room_id: string; name?: string; revision?: number }>(
      "/api/subject/project/room-create",
      {
        request_id: "desk_fork_room_" + crypto.randomUUID().replaceAll("-", ""),
        project_id: binding.projectId,
        name: roomName,
      },
    );
    await post("/api/subject/project/room-member-add", {
      project_id: binding.projectId,
      room_id: createdRoom.room_id,
      agent_id: binding.agentId,
      expected_revision: Number(createdRoom.revision ?? 0),
      branch_id: forked.branch_id,
    });
    return {
      branchId: forked.branch_id,
      binding: {
        key: `${binding.projectId}:${createdRoom.room_id}:${binding.agentId}`,
        projectId: binding.projectId,
        projectName: binding.projectName,
        roomId: createdRoom.room_id,
        roomName: createdRoom.name ?? roomName,
        roomRevision: Number(createdRoom.revision ?? 0) + 1,
        agentId: binding.agentId,
        agentName: binding.agentName,
        phase: binding.phase,
      },
    };
  }

  async function renameRoom(projectId: string, roomId: string, name: string): Promise<void> {
    const latest = await post<{ revision?: number }>("/api/subject/project/room-get", {
      project_id: projectId,
      room_id: roomId,
    });
    await post("/api/subject/project/room-update", {
      project_id: projectId,
      room_id: roomId,
      expected_revision: Number(latest.revision ?? 0),
      name,
    });
  }

  async function archiveRoom(projectId: string, roomId: string): Promise<void> {
    const latest = await post<{ revision?: number }>("/api/subject/project/room-get", {
      project_id: projectId,
      room_id: roomId,
    });
    await post("/api/subject/project/room-archive", {
      project_id: projectId,
      room_id: roomId,
      expected_revision: Number(latest.revision ?? 0),
    });
  }

  async function readRoomBranch(binding: SubjectRoomBinding): Promise<SubjectBranchInfo | null> {
    const data = await post<{ items?: unknown[]; room_delivery?: unknown }>(
      "/api/subject/project/project-agent-branch-directory",
      { project_id: binding.projectId, agent_id: binding.agentId, room_id: binding.roomId, cursor: null },
    );
    const items: SubjectBranchInfo[] = Array.isArray(data.items)
      ? data.items.filter(isObj).map((row) => ({
        branch_id: String(row.branch_id ?? ""),
        name: String(row.name ?? ""),
        head_node_id: String(row.head_node_id ?? ""),
        archived: row.archived === true,
        is_main: row.is_main === true,
      })).filter((b) => Boolean(b.branch_id))
      : [];
    const delivery = isObj(data.room_delivery) ? data.room_delivery : null;
    const defaultId = typeof delivery?.default_branch_id === "string" ? delivery.default_branch_id : null;
    return (defaultId ? items.find((b) => b.branch_id === defaultId) : undefined)
      ?? items.find((b) => b.is_main)
      ?? items[0]
      ?? null;
  }

  async function getCompactionStatus(binding: SubjectRoomBinding, branchId?: string): Promise<SubjectCompactionStatus | null> {
    const branch = await readRoomBranch(binding);
    const targetBranchId = branchId || branch?.branch_id;
    if (!targetBranchId) return null;
    const data = await post<Record<string, unknown>>("/api/subject/project/project-agent-branch-compaction-status", {
      project_id: binding.projectId,
      agent_id: binding.agentId,
      room_id: binding.roomId,
      branch_id: targetBranchId,
    });
    const summaryObj = isObj(data.summary) ? data.summary : null;
    const budgetObj = isObj(data.budget) ? data.budget : null;
    const autoObj = isObj(data.automatic) ? data.automatic : null;
    return {
      branchId: targetBranchId,
      headNodeId: branch?.branch_id === targetBranchId ? branch.head_node_id : "",
      modelEndpoint: typeof data.model_endpoint === "string" ? data.model_endpoint : null,
      request: parseCompactionRequest(data.request),
      summary: summaryObj && typeof summaryObj.node_id === "string"
        ? {
          nodeId: summaryObj.node_id,
          throughSequence: String(summaryObj.through_sequence ?? "0"),
          modelEndpoint: typeof summaryObj.model_endpoint === "string" ? summaryObj.model_endpoint : null,
        }
        : null,
      budget: budgetObj
        ? {
          inputTokens: typeof budgetObj.estimated_input_tokens === "number" ? budgetObj.estimated_input_tokens : null,
          windowTokens: typeof budgetObj.context_window_tokens === "number" ? budgetObj.context_window_tokens : null,
          reservedOutputTokens: typeof budgetObj.reserved_output_tokens === "number" ? budgetObj.reserved_output_tokens : 0,
          threshold: typeof budgetObj.compaction_threshold === "number" ? budgetObj.compaction_threshold : null,
          observedAt: typeof budgetObj.observed_at === "string" ? budgetObj.observed_at : null,
        }
        : null,
      automatic: autoObj && typeof autoObj.state === "string"
        ? {
          state: autoObj.state,
          reason: typeof autoObj.reason === "string" ? autoObj.reason : null,
        }
        : null,
    };
  }

  async function compactBranch(binding: SubjectRoomBinding, branchId: string, expectedHead: string): Promise<SubjectCompactionRequest | null> {
    const data = await post<Record<string, unknown>>("/api/subject/project/project-agent-branch-compact", {
      request_id: crypto.randomUUID(),
      project_id: binding.projectId,
      agent_id: binding.agentId,
      room_id: binding.roomId,
      branch_id: branchId,
      expected_head: expectedHead,
    });
    return parseCompactionRequest(data);
  }

  async function pauseTurn(binding: SubjectRoomBinding, turn: SubjectTurn, mode: "soft" | "hard" = "soft") {
    const { agent_id, branch_id, turn_id, delivery_id, instance_id, generation } = turn;
    return post("/api/subject/project/project-agent-turn-pause", {
      request_id: crypto.randomUUID(),
      project_id: binding.projectId,
      room_id: binding.roomId,
      agent_id,
      branch_id,
      turn_id,
      delivery_id,
      instance_id,
      generation,
      mode,
    });
  }

  async function resumeTurn(binding: SubjectRoomBinding, turn: SubjectTurn) {
    const { agent_id, branch_id, turn_id, delivery_id, instance_id, generation } = turn;
    return post("/api/subject/project/project-agent-turn-resume", {
      request_id: crypto.randomUUID(),
      project_id: binding.projectId,
      room_id: binding.roomId,
      agent_id,
      branch_id,
      turn_id,
      delivery_id,
      instance_id,
      generation,
    });
  }

  async function modelDisplay(binding: SubjectRoomBinding) {
    const { core } = await post("/api/subject/project/project-agent-get", {
      project_id: binding.projectId, agent_id: binding.agentId,
    });
    if (!isObj(core)) return;
    const profile = isObj(core.endpoint_profile) ? core.endpoint_profile : {};
    const options = isObj(core.model_options) ? core.model_options : {};
    const effort = options.reasoning_effort;
    return {
      model: typeof profile.model === "string" ? profile.model : "",
      endpoint: typeof core.model_endpoint === "string" ? core.model_endpoint : "",
      effort: effort === "high" ? "高" : effort === "medium" ? "中" : effort === "low" ? "低" : "",
    };
  }

  async function abortTurn(binding: SubjectRoomBinding, turn: SubjectTurn) {
    const { agent_id, branch_id, turn_id, delivery_id, instance_id, generation } = turn;
    return post("/api/subject/project/project-agent-turn-abort", {
      request_id: crypto.randomUUID(), project_id: binding.projectId, room_id: binding.roomId,
      agent_id, branch_id, turn_id, delivery_id, instance_id, generation,
    });
  }

  return {
    abortTurn,
    pauseTurn,
    resumeTurn,
    modelDisplay,
    discover,
    startAgent,
    stopAgent,
    restartAgent,
    ensureUnifiedSession,
    createConversation,
    forkConversation,
    renameRoom,
    archiveRoom,
    readRoomBranch,
    getCompactionStatus,
    compactBranch,
    readRoomTranscript,
    subscribeRoomTranscript,
    readBranchTranscript,
    readAgentUsage,
    readTranscript,
    sendMessage,
    uploadRoomAttachment,
    readRoomAttachmentPart,
    readRoomAttachmentBlob,
    discoverHostLocations,
    pickHostFolder,
    browseHostFolders,
    listWorkspaces,
    attachWorkspace,
    getAgentWorkspace,
    configureAgentWorkspace,
    listAgentAbilities,
    updateAgentAbilities,
    respondHumanInput,
    readTurnSteps,
    browseWorkspace,
    previewWorkspaceFile,
    readWorkspaceTextFile,
  };
}
