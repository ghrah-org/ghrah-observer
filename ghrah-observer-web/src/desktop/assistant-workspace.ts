import type {
  SubjectAbilityRef,
  SubjectAgentAbility,
  SubjectFilePreview,
  SubjectTurnStep,
  SubjectWorkspaceConfig,
  SubjectWorkspaceMount,
} from "./assistant-subject.ts";

export const HOST_LOCATION_NAME = "此计算机";

export const WORKSPACE_READ_REFS: readonly SubjectAbilityRef[] = [
  { package: "ghrah.fs", version: "0.1.0", member: "ghrah.fs.list_directory" },
  { package: "ghrah.fs", version: "0.1.0", member: "ghrah.fs.read_file" },
  { package: "ghrah.fs", version: "0.1.0", member: "ghrah.fs.search_files" },
];

export const WORKSPACE_WRITE_REF: SubjectAbilityRef = {
  package: "ghrah.fs",
  version: "0.1.0",
  member: "ghrah.fs.write_file",
};

export const WORKSPACE_EDIT_REF: SubjectAbilityRef = {
  package: "ghrah.fs",
  version: "0.5.0",
  member: "ghrah.fs.edit_file",
};

export const WORKSPACE_SHELL_REF: SubjectAbilityRef = {
  package: "ghrah.shell",
  version: "0.1.0",
  member: "ghrah.shell.execute_command",
};

export const WORKSPACE_ASK_REF: SubjectAbilityRef = {
  package: "ghrah.human_input",
  version: "0.1.0",
  member: "ghrah.human_input.ask",
};

export type WorkspaceGrantLevel = "none" | "read" | "write";

export interface WorkspaceToolSummary {
  readonly readBound: boolean;
  readonly writeBound: boolean;
  readonly editBound: boolean;
  readonly shellBound: boolean;
  readonly askBound: boolean;
  readonly boundTools: readonly string[];
}

export interface FormattedToolStepDetail {
  readonly target: string;
  readonly badge: string;
  readonly badgeKind?: "ok" | "err" | "warn";
  readonly body: string;
}

export interface MentionCandidate {
  readonly path: string;
  readonly name: string;
  readonly size: number | null;
}

export const IGNORED_MENTION_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  "dist",
  "build",
  "target",
  ".next",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
]);

export interface WrittenArtifactRef {
  readonly filePath: string;
  readonly fileName: string;
  readonly bytesWritten: number | null;
  readonly workspace: SubjectWorkspaceMount | null;
  readonly relativePath: string | null;
}

export interface VerifiedArtifact extends WrittenArtifactRef {
  readonly status: "loading" | "verified" | "changed" | "error";
  readonly preview: SubjectFilePreview | null;
  readonly error: string | null;
}

const TOOL_LABELS: Readonly<Record<string, string>> = {
  list_directory: "查看目录",
  read_file: "读取文件",
  search_files: "搜索文件",
  write_file: "写入文件",
  edit_file: "编辑文件",
  move_file: "移动文件",
  delete_file: "删除文件",
  ask: "向你确认",
  execute_command: "执行命令",
};

/** 将底层工具名转为面向用户的中文名称。 */
export function toolDisplayName(name: string): string {
  const leaf = name.split(".").at(-1) ?? name;
  return TOOL_LABELS[leaf] ?? leaf;
}

const TOOL_ERRORS: Readonly<Record<string, string>> = {
  ABILITY_DENIED: "工具未授权",
  ACCESS_DENIED: "路径未在授权范围内",
  APPROVAL_DENIED: "已拒绝执行",
  APPROVAL_EXPIRED: "审批已到期，未执行",
  INVALID_ARGUMENT: "参数无效或待替换文本不唯一",
  INVALID_TOOL_ARGUMENTS: "工具参数无效",
  SANDBOX_START_FAILED: "终端沙箱启动失败",
  SANDBOX_UNAVAILABLE: "当前系统不支持终端沙箱（需 Linux Bubblewrap）",
  TOOL_FAILED: "工具执行失败",
  TOOL_INTERRUPTED: "工具执行已中断",
  TOOL_EFFECT_UNKNOWN: "工具执行状态待确认",
  TOOL_PAYLOAD_TOO_LARGE: "文件或输出超过大小上限",
  TOOL_TIMEOUT: "工具执行超时",
  TOOL_UNAVAILABLE: "工作区工具暂不可用",
  WORKSPACE_PLAN_CHANGED: "工作区状态已变更，请重新发起",
};

function refKey(ref: SubjectAbilityRef): string {
  return `${ref.package}@${ref.version}:${ref.member}`;
}

function memberKey(ref: SubjectAbilityRef): string {
  return `${ref.package}:${ref.member}`;
}

function normalizePosix(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

function pathVariants(path: string): string[] {
  const clean = normalizePosix(path);
  const out = [clean];
  if (clean.startsWith("/private/tmp/") || clean === "/private/tmp") {
    out.push(clean.slice("/private".length));
  } else if (clean.startsWith("/tmp/") || clean === "/tmp") {
    out.push("/private" + clean);
  }
  if (clean.startsWith("/private/var/") || clean === "/private/var") {
    out.push(clean.slice("/private".length));
  } else if (clean.startsWith("/var/") || clean === "/var") {
    out.push("/private" + clean);
  }
  return out;
}

function isSameOrChild(child: string, parent: string): boolean {
  const parentVariants = pathVariants(parent);
  for (const c of pathVariants(child)) {
    for (const p of parentVariants) {
      if (c === p) return true;
      if (p === "/" ? c.startsWith("/") : c.startsWith(p + "/")) return true;
    }
  }
  return false;
}

export function pathsOverlap(a: string, b: string): boolean {
  return isSameOrChild(a, b) || isSameOrChild(b, a);
}

/** 从本机候选中筛出不与受保护目录重叠的「此计算机」默认挂载路径。 */
export function selectSafeHostPaths(
  candidates: readonly { readonly label: string; readonly path: string }[],
  protectedRoots: readonly string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of candidates) {
    const clean = normalizePosix(item.path);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    if (protectedRoots.some((root) => pathsOverlap(clean, root))) continue;
    out.push(clean);
  }
  return out;
}

/** 切换单一活动工作位置（此计算机或选定项目），并在固定运行目录变更时提示重启生效。 */
export function buildActiveLocationRoots(
  config: SubjectWorkspaceConfig,
  targetPath: string,
): {
  readonly readRoots: string[];
  readonly writeRoots: string[];
  readonly needsRestart: boolean;
} {
  const target = normalizePosix(targetPath);
  const needsRestart = Boolean(
    config.current && !(isSameOrChild(config.current, target) && isSameOrChild(target, config.current)),
  );
  return {
    readRoots: [target],
    writeRoots: [target],
    needsRestart,
  };
}

/** 判断两个路径在规范化与 macOS 路径别名下是否指向同一目录。 */
export function isSameDirectory(a: string, b: string): boolean {
  return isSameOrChild(a, b) && isSameOrChild(b, a);
}

/** 合并 Agent 能力成员，确保工作区读写/局部修改与可选终端命令准确绑定。 */
export function mergeWorkspaceAbilities(
  current: readonly SubjectAgentAbility[],
  enableWrite: boolean,
  enableShell = false,
): { readonly changed: boolean; readonly members: SubjectAgentAbility[] } {
  const desired = new Map<string, SubjectAgentAbility>();
  for (const ref of WORKSPACE_READ_REFS) {
    desired.set(memberKey(ref), { ref, visible: true, bind: true });
  }
  desired.set(memberKey(WORKSPACE_WRITE_REF), {
    ref: WORKSPACE_WRITE_REF,
    visible: true,
    bind: enableWrite,
  });
  desired.set(memberKey(WORKSPACE_EDIT_REF), {
    ref: WORKSPACE_EDIT_REF,
    visible: true,
    bind: enableWrite,
  });
  desired.set(memberKey(WORKSPACE_ASK_REF), {
    ref: WORKSPACE_ASK_REF,
    visible: true,
    bind: true,
  });
  const shellKey = memberKey(WORKSPACE_SHELL_REF);
  const hasShell = current.some((item) => memberKey(item.ref) === shellKey);
  if (enableShell || hasShell) {
    desired.set(shellKey, {
      ref: WORKSPACE_SHELL_REF,
      visible: true,
      bind: enableShell,
    });
  }

  let changed = false;
  const seen = new Set<string>();
  const members: SubjectAgentAbility[] = [];
  for (const item of current) {
    const key = memberKey(item.ref);
    const target = desired.get(key);
    if (target) {
      if (seen.has(key)) {
        changed = true;
        continue;
      }
      seen.add(key);
      if (
        item.ref.version !== target.ref.version ||
        item.visible !== target.visible ||
        item.bind !== target.bind
      ) {
        changed = true;
      }
      members.push({ ref: { ...target.ref }, visible: target.visible, bind: target.bind });
    } else {
      members.push({ ref: { ...item.ref }, visible: item.visible, bind: item.bind });
    }
  }
  for (const [key, target] of desired) {
    if (!seen.has(key)) {
      changed = true;
      members.push({ ref: { ...target.ref }, visible: target.visible, bind: target.bind });
    }
  }
  return { changed, members };
}

/** 统计当前 Agent 已绑定的工作区相关工具。 */
export function summarizeBoundWorkspaceTools(abilities: readonly SubjectAgentAbility[]): WorkspaceToolSummary {
  const bound = new Set(abilities.filter((a) => a.bind).map((a) => refKey(a.ref)));
  const readBound = WORKSPACE_READ_REFS.every((ref) => bound.has(refKey(ref)));
  const writeBound = bound.has(refKey(WORKSPACE_WRITE_REF));
  const editBound = bound.has(refKey(WORKSPACE_EDIT_REF));
  const shellBound = bound.has(refKey(WORKSPACE_SHELL_REF));
  const askBound = bound.has(refKey(WORKSPACE_ASK_REF));
  const boundTools: string[] = [];
  for (const ref of [
    ...WORKSPACE_READ_REFS,
    WORKSPACE_WRITE_REF,
    WORKSPACE_EDIT_REF,
    WORKSPACE_SHELL_REF,
    WORKSPACE_ASK_REF,
  ]) {
    if (bound.has(refKey(ref))) {
      boundTools.push(ref.member.split(".").at(-1) ?? ref.member);
    }
  }
  return { readBound, writeBound, editBound, shellBound, askBound, boundTools };
}

/** 判断单个挂载目录对当前 Agent 的授权级别。 */
export function workspaceGrantLevel(
  mountPath: string,
  config: SubjectWorkspaceConfig | null,
): WorkspaceGrantLevel {
  if (!config) return "none";
  if (config.write_roots.some((root) => isSameOrChild(mountPath, root))) return "write";
  if (config.read_roots.some((root) => isSameOrChild(mountPath, root))) return "read";
  return "none";
}

/** 根据目标目录的授权切换计算新的读写根，并检查固定运行目录是否需要重启生效。 */
export function buildNextWorkspaceRoots(
  config: SubjectWorkspaceConfig,
  targetPath: string,
  level: WorkspaceGrantLevel,
): {
  readonly readRoots: string[];
  readonly writeRoots: string[];
  readonly needsRestart: boolean;
} {
  const reads = new Set(config.read_roots.map(normalizePosix));
  const writes = new Set(config.write_roots.map(normalizePosix));
  const target = normalizePosix(targetPath);

  if (level === "none") {
    for (const root of [...reads]) {
      if (isSameOrChild(root, target) && isSameOrChild(target, root)) reads.delete(root);
    }
    for (const root of [...writes]) {
      if (isSameOrChild(root, target)) writes.delete(root);
    }
  } else if (level === "read") {
    reads.add(target);
    for (const root of [...writes]) {
      if (isSameOrChild(root, target) && isSameOrChild(target, root)) writes.delete(root);
    }
  } else {
    reads.add(target);
    writes.add(target);
  }

  // Subject 要求写根必须位于同一 Agent 的读根之内。
  for (const root of [...writes]) {
    if (![...reads].some((r) => isSameOrChild(root, r))) writes.delete(root);
  }

  const readRoots = [...reads];
  const writeRoots = [...writes];
  const needsRestart = Boolean(
    config.current && readRoots.length > 0 && !readRoots.some((r) => isSameOrChild(config.current!, r)),
  );
  return { readRoots, writeRoots, needsRestart };
}

/** 将后端返回的绝对文件路径解析为项目已挂载 Workspace 内的相对路径。 */
export function resolveWorkspaceRelativePath(
  filePath: string,
  mounts: readonly SubjectWorkspaceMount[],
): { readonly workspace: SubjectWorkspaceMount; readonly relativePath: string } | null {
  const fileVariants = pathVariants(filePath);
  const candidates = mounts
    .filter((m) => m.available)
    .sort((a, b) => normalizePosix(b.path).length - normalizePosix(a.path).length);

  for (const workspace of candidates) {
    const rootVariants = pathVariants(workspace.path);
    for (const fv of fileVariants) {
      for (const rv of rootVariants) {
        const prefix = rv === "/" ? "/" : rv + "/";
        if (fv.startsWith(prefix)) {
          const rel = fv.slice(prefix.length).replace(/^\/+/, "");
          if (rel && !rel.split("/").includes("..")) {
            return { workspace, relativePath: rel };
          }
        }
      }
    }
  }
  return null;
}

function parseWriteToolReceipt(output: string): { filePath: string; bytesWritten: number | null } | null {
  const trimmed = output.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (typeof rec.file_path === "string" && rec.file_path.trim()) {
        return {
          filePath: rec.file_path.trim(),
          bytesWritten: typeof rec.bytes_written === "number" && Number.isFinite(rec.bytes_written)
            ? rec.bytes_written : null,
        };
      }
    }
  } catch {
    // chain-turn 的 output 在 360 字符处可能被截断，退回键值提取。
    const pathMatch = /"file_path"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(trimmed);
    if (pathMatch?.[1]) {
      try {
        const filePath = JSON.parse(`"${pathMatch[1]}"`) as string;
        const bytesMatch = /"bytes_written"\s*:\s*(\d+)/.exec(trimmed);
        return {
          filePath,
          bytesWritten: bytesMatch?.[1] ? Number(bytesMatch[1]) : null,
        };
      } catch { /* 忽略无法解析的片段 */ }
    }
  }
  return null;
}

/** 从 project-agent-chain-turn 步骤中提取本轮实际写入或修改成功的文件清单。 */
export function extractWrittenArtifactsFromSteps(
  steps: readonly SubjectTurnStep[],
  mounts: readonly SubjectWorkspaceMount[],
): WrittenArtifactRef[] {
  const byPath = new Map<string, WrittenArtifactRef>();
  for (const step of steps) {
    if (step.kind !== "tool_returned" || step.error_code || !step.output) continue;
    const name = step.tool_name?.split(".").at(-1) ?? "";
    if (name !== "write_file" && name !== "edit_file") continue;
    const receipt = parseWriteToolReceipt(step.output);
    if (!receipt) continue;
    const resolved = resolveWorkspaceRelativePath(receipt.filePath, mounts);
    const fileName = receipt.filePath.split("/").at(-1) || receipt.filePath;
    byPath.set(normalizePosix(receipt.filePath), {
      filePath: receipt.filePath,
      fileName,
      bytesWritten: receipt.bytesWritten,
      workspace: resolved?.workspace ?? null,
      relativePath: resolved?.relativePath ?? null,
    });
  }
  return [...byPath.values()];
}

function clipStepText(text: string, maxChars = 1200): string {
  const clean = text.trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}\n…（已截断）` : clean;
}

function basenameOf(path: string): string {
  return path.split("/").filter(Boolean).at(-1) || path;
}

/** 将 project-agent-chain-turn 的单步 tool_returned 输出整理为可读摘要与展开正文。 */
export function formatToolStepDetail(step: SubjectTurnStep): FormattedToolStepDetail | null {
  const leaf = step.tool_name?.split(".").at(-1) ?? "";
  const raw = (step.output ?? "").trim();
  if (!raw && !step.error_code) return null;

  let parsed: Record<string, unknown> | null = null;
  if (raw.startsWith("{")) {
    try {
      const obj: unknown = JSON.parse(raw);
      if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch { /* 截断的 JSON 回退原始文本。 */ }
  }

  if (step.error_code) {
    const errMessage = typeof parsed?.message === "string" && parsed.message.trim()
      ? parsed.message.trim()
      : raw || humanizeToolError(step.error_code);
    return {
      target: "",
      badge: humanizeToolError(step.error_code) || step.error_code,
      badgeKind: "err",
      body: clipStepText(errMessage),
    };
  }

  if (leaf === "execute_command" && parsed) {
    const cmd = typeof parsed.command === "string" ? parsed.command.trim() : "";
    const exitCode = typeof parsed.exit_code === "number" ? parsed.exit_code : null;
    const timedOut = parsed.timed_out === true;
    const cwd = typeof parsed.working_dir === "string" ? parsed.working_dir.trim() : "";
    const stdout = typeof parsed.stdout === "string" ? parsed.stdout.trim() : "";
    const stderr = typeof parsed.stderr === "string" ? parsed.stderr.trim() : "";
    const parts: string[] = [];
    if (cmd) parts.push(`$ ${cmd}`);
    if (cwd) parts.push(`目录：${cwd}`);
    if (stdout) parts.push(stdout);
    if (stderr) parts.push(`[stderr]\n${stderr}`);
    if (!stdout && !stderr) parts.push("（无输出）");
    return {
      target: cmd.length > 42 ? cmd.slice(0, 42) + "…" : cmd,
      badge: timedOut ? "超时" : exitCode !== null ? `exit ${exitCode}` : "",
      badgeKind: timedOut || (exitCode !== null && exitCode !== 0) ? "err" : "ok",
      body: clipStepText(parts.join("\n")),
    };
  }

  if ((leaf === "write_file" || leaf === "edit_file") && parsed) {
    const fp = typeof parsed.file_path === "string" ? parsed.file_path : "";
    const bytes = typeof parsed.bytes_written === "number" ? formatBytes(parsed.bytes_written) : "";
    const reps = typeof parsed.replacements === "number" ? `替换 ${parsed.replacements} 处` : "";
    return {
      target: fp ? basenameOf(fp) : "",
      badge: bytes || reps,
      body: clipStepText([fp, bytes || reps].filter(Boolean).join("\n")),
    };
  }

  if (leaf === "read_file" && parsed) {
    const fp = typeof parsed.file_path === "string" ? parsed.file_path : "";
    const total = typeof parsed.total_lines === "number" ? `${parsed.total_lines} 行` : "";
    const content = typeof parsed.content === "string" ? parsed.content : "";
    return {
      target: fp ? basenameOf(fp) : "",
      badge: total,
      body: clipStepText([fp, content].filter(Boolean).join("\n\n"), 800),
    };
  }

  if (leaf === "list_directory" && parsed) {
    const dir = typeof parsed.dir_path === "string" ? parsed.dir_path : "";
    const total = typeof parsed.total_entries === "number" ? `${parsed.total_entries} 项` : "";
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries
        .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
        .slice(0, 20)
        .map((e) => `${e.type === "directory" ? "▸ " : "  "}${String(e.name ?? e.path ?? "")}`)
      : [];
    return {
      target: dir ? basenameOf(dir) : "",
      badge: total,
      body: clipStepText([dir, ...entries].filter(Boolean).join("\n"), 800),
    };
  }

  if (leaf === "search_files" && parsed) {
    const pattern = typeof parsed.pattern === "string" ? parsed.pattern : "";
    const total = typeof parsed.total === "number" ? `${parsed.total} 处匹配` : "";
    const matches = Array.isArray(parsed.matches)
      ? parsed.matches
        .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
        .slice(0, 12)
        .map((m) => `${basenameOf(String(m.file ?? ""))}:${String(m.line ?? "")}  ${String(m.text ?? "").trim()}`)
      : [];
    return {
      target: pattern,
      badge: total,
      body: clipStepText(matches.length ? matches.join("\n") : raw, 800),
    };
  }

  const fallbackPath = /"(?:file_path|dir_path|path)"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(raw);
  let target = "";
  if (fallbackPath?.[1]) {
    try { target = basenameOf(JSON.parse(`"${fallbackPath[1]}"`) as string); } catch { /* ignore */ }
  }
  return {
    target,
    badge: "",
    body: clipStepText(raw, 800),
  };
}

/** 按文件名与路径匹配优先级筛选 @ 引用候选文件，跳过常见噪音目录。 */
export function filterMentionCandidates(
  entries: readonly MentionCandidate[],
  query: string,
  limit = 8,
): MentionCandidate[] {
  const needle = query.trim().toLowerCase();
  const filtered = entries.filter((item) => {
    const segments = item.path.split("/");
    if (segments.some((seg) => IGNORED_MENTION_DIRS.has(seg))) return false;
    if (!needle) return true;
    return item.path.toLowerCase().includes(needle);
  });
  filtered.sort((a, b) => {
    if (needle) {
      const score = (item: MentionCandidate) => {
        const name = item.name.toLowerCase();
        const path = item.path.toLowerCase();
        if (name === needle || path === needle) return 0;
        if (name.startsWith(needle)) return 1;
        if (name.includes(needle)) return 2;
        if (path.startsWith(needle)) return 3;
        return 4;
      };
      const diff = score(a) - score(b);
      if (diff !== 0) return diff;
    }
    const depthDiff = a.path.split("/").length - b.path.split("/").length;
    if (depthDiff !== 0) return depthDiff;
    return a.path.localeCompare(b.path);
  });
  return filtered.slice(0, limit);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function humanizeToolName(name: string): string {
  const leaf = name.split(".").at(-1) ?? name;
  return TOOL_LABELS[leaf] ?? name;
}

export function humanizeToolError(code: string | null | undefined, toolName?: string): string {
  if (!code) return "";
  if (code === "APPROVAL_DENIED") {
    const leaf = toolName?.split(".").at(-1) ?? "";
    if (leaf === "write_file" || leaf === "edit_file") return "已拒绝写入";
    if (leaf === "execute_command") return "已拒绝执行";
  }
  return TOOL_ERRORS[code] ?? code;
}

export function defaultMountName(rawPath: string): string {
  const clean = normalizePosix(rawPath);
  return clean.split("/").filter(Boolean).at(-1) || "工作区目录";
}
