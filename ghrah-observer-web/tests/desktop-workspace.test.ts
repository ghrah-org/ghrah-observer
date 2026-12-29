import assert from "node:assert/strict";
import test from "node:test";
import { parseHumanInput, type SubjectAgentAbility, type SubjectTurnStep, type SubjectWorkspaceConfig, type SubjectWorkspaceMount } from "../src/desktop/assistant-subject.ts";
import {
  buildActiveLocationRoots,
  buildNextWorkspaceRoots,
  extractWrittenArtifactsFromSteps,
  filterMentionCandidates,
  formatToolStepDetail,
  mergeWorkspaceAbilities,
  resolveWorkspaceRelativePath,
  selectSafeHostPaths,
  summarizeBoundWorkspaceTools,
  workspaceGrantLevel,
} from "../src/desktop/assistant-workspace.ts";
import { buildDesktopContextPreamble } from "../src/desktop/takeover-protocol.ts";

test("parseHumanInput 正确校验并解析 workspace_write、workspace_shell 与 ask 载荷", () => {
  const write = parseHumanInput({
    request_id: "req-1",
    expires_at: 1900000000,
    kind: "workspace_write",
    file_path: "/private/tmp/ws/report.md",
    bytes: 42,
    overwrite: false,
    preview: "# Report",
    truncated: false,
  });
  assert.equal(write?.kind, "workspace_write");
  assert.equal(write && write.kind === "workspace_write" ? write.file_path : "", "/private/tmp/ws/report.md");

  const ask = parseHumanInput({
    request_id: "req-2",
    expires_at: 1900000000,
    questions: [{
      id: "format",
      prompt: "输出格式？",
      kind: "choice",
      options: [
        { value: "md", label: "Markdown" },
        { value: "txt", label: "纯文本" },
      ],
      allow_other: true,
    }],
  });
  assert.equal(ask?.kind, "ask");

  assert.equal(parseHumanInput({ request_id: "bad", expires_at: "nope" }), null);
  assert.equal(parseHumanInput({ request_id: "bad", expires_at: 1, kind: "workspace_write" }), null);
});

test("mergeWorkspaceAbilities 保留已有能力并按读写级别与 Shell 开关准确绑定工具", () => {
  const initial: SubjectAgentAbility[] = [
    { ref: { package: "ghrah.core", version: "0.1.0", member: "ghrah.core.conversation" }, visible: true, bind: true },
  ];
  const rw = mergeWorkspaceAbilities(initial, true);
  assert.equal(rw.changed, true);
  assert.equal(rw.members.length, 7);
  const rwSummary = summarizeBoundWorkspaceTools(rw.members);
  assert.equal(rwSummary.readBound, true);
  assert.equal(rwSummary.writeBound, true);
  assert.equal(rwSummary.editBound, true);
  assert.equal(rwSummary.shellBound, false);
  assert.equal(rwSummary.askBound, true);

  // 重复合并应幂等
  const again = mergeWorkspaceAbilities(rw.members, true);
  assert.equal(again.changed, false);

  // 显式开启 Shell 时绑定 execute_command，关闭后解绑
  const withShell = mergeWorkspaceAbilities(rw.members, true, true);
  assert.equal(withShell.changed, true);
  assert.equal(summarizeBoundWorkspaceTools(withShell.members).shellBound, true);
  const withoutShell = mergeWorkspaceAbilities(withShell.members, true, false);
  assert.equal(withoutShell.changed, true);
  assert.equal(summarizeBoundWorkspaceTools(withoutShell.members).shellBound, false);

  // 切换为只读时解绑 write_file 与 edit_file，但保留只读工具与 conversation
  const ro = mergeWorkspaceAbilities(rw.members, false);
  assert.equal(ro.changed, true);
  const roSummary = summarizeBoundWorkspaceTools(ro.members);
  assert.equal(roSummary.readBound, true);
  assert.equal(roSummary.writeBound, false);
  assert.equal(roSummary.editBound, false);
  assert.equal(ro.members.some((m) => m.ref.member === "ghrah.core.conversation" && m.bind), true);

  // edit_file 绑定在 0.5.0，且遇到旧 0.1.0 成员条目时自动升级替换而非重复生成
  const migrated = mergeWorkspaceAbilities(
    [
      ...initial,
      { ref: { package: "ghrah.fs", version: "0.1.0", member: "ghrah.fs.edit_file" }, visible: true, bind: false },
    ],
    true,
  );
  const editEntries = migrated.members.filter((m) => m.ref.member === "ghrah.fs.edit_file");
  assert.equal(editEntries.length, 1);
  assert.equal(editEntries[0]?.ref.version, "0.5.0");
  assert.equal(editEntries[0]?.bind, true);
});

test("buildNextWorkspaceRoots 维护写根在读根内，并在固定运行目录失配时标记重启", () => {
  const base: SubjectWorkspaceConfig = {
    revision: 3,
    current: "/private/tmp/ws-a",
    next_start: "/private/tmp/ws-a",
    problem: null,
    override: null,
    read_roots: ["/private/tmp/ws-a"],
    write_roots: ["/private/tmp/ws-a"],
  };
  assert.equal(workspaceGrantLevel("/private/tmp/ws-a", base), "write");

  const addedB = buildNextWorkspaceRoots(base, "/private/tmp/ws-b", "read");
  assert.deepEqual(addedB.readRoots, ["/private/tmp/ws-a", "/private/tmp/ws-b"]);
  assert.deepEqual(addedB.writeRoots, ["/private/tmp/ws-a"]);
  assert.equal(addedB.needsRestart, false);

  // 撤销当前运行所在目录 ws-a，仅保留 ws-b，需要重启使新 cwd 生效
  const cfgWithBoth: SubjectWorkspaceConfig = {
    ...base,
    read_roots: addedB.readRoots,
    write_roots: addedB.writeRoots,
  };
  const revokedA = buildNextWorkspaceRoots(cfgWithBoth, "/private/tmp/ws-a", "none");
  assert.deepEqual(revokedA.readRoots, ["/private/tmp/ws-b"]);
  assert.deepEqual(revokedA.writeRoots, []);
  assert.equal(revokedA.needsRestart, true);
});

test("resolveWorkspaceRelativePath 与 extractWrittenArtifactsFromSteps 兼容 macOS 路径别名与截断回执", () => {
  const mounts: SubjectWorkspaceMount[] = [
    { workspace_id: "ws-root", name: "根目录", path: "/private/tmp/proj", is_default: true, available: true },
    { workspace_id: "ws-sub", name: "报告目录", path: "/private/tmp/proj/docs", is_default: false, available: true },
  ];

  // 嵌套挂载优先最长前缀，并兼容 /tmp <-> /private/tmp 别名
  const resolved = resolveWorkspaceRelativePath("/tmp/proj/docs/q4/report.md", mounts);
  assert.equal(resolved?.workspace.workspace_id, "ws-sub");
  assert.equal(resolved?.relativePath, "q4/report.md");
  assert.equal(resolveWorkspaceRelativePath("/private/tmp/other/a.md", mounts), null);

  const steps: SubjectTurnStep[] = [
    {
      node_id: "n1",
      kind: "tool_returned",
      tool_name: "write_file",
      error_code: "APPROVAL_DENIED",
      recorded_at: "2026-12-24T01:00:00Z",
      output: JSON.stringify({ file_path: "/private/tmp/proj/denied.md", bytes_written: 10 }),
    },
    {
      node_id: "n2",
      kind: "tool_returned",
      tool_name: "write_file",
      error_code: null,
      recorded_at: "2026-12-24T01:01:00Z",
      output: '{"bytes_written": 128, "file_path": "/private/tmp/proj/docs/report.md", "extra": "truncated…',
    },
  ];
  const artifacts = extractWrittenArtifactsFromSteps([
    ...steps,
    {
      node_id: "n3",
      kind: "tool_returned",
      tool_name: "ghrah.fs.edit_file",
      error_code: null,
      recorded_at: "2026-12-24T01:02:00Z",
      output: JSON.stringify({ file_path: "/private/tmp/proj/docs/edited.md", replacements: 1 }),
    },
  ], mounts);
  assert.equal(artifacts.length, 2);
  assert.equal(artifacts[0]?.fileName, "report.md");
  assert.equal(artifacts[0]?.bytesWritten, 128);
  assert.equal(artifacts[0]?.workspace?.workspace_id, "ws-sub");
  assert.equal(artifacts[0]?.relativePath, "report.md");
  assert.equal(artifacts[1]?.fileName, "edited.md");
  assert.equal(artifacts[1]?.bytesWritten, null);
  assert.equal(artifacts[1]?.relativePath, "edited.md");
});

test("formatToolStepDetail 与 filterMentionCandidates 正确格式化工具回执并过滤噪音目录", () => {
  const shellStep: SubjectTurnStep = {
    node_id: "s1",
    kind: "tool_returned",
    tool_name: "ghrah.shell.execute_command",
    error_code: null,
    recorded_at: "2026-12-28T01:00:00Z",
    output: JSON.stringify({
      command: "python3 -V",
      working_dir: "/tmp/proj",
      exit_code: 0,
      stdout: "Python 3.15.1",
      stderr: "",
      timed_out: false,
      receipt: { started: true },
    }),
  };
  const shellDetail = formatToolStepDetail(shellStep);
  assert.equal(shellDetail?.badge, "exit 0");
  assert.equal(shellDetail?.badgeKind, "ok");
  assert.match(shellDetail?.body ?? "", /Python 3\.15\.1/);
  assert.equal(shellDetail?.body.includes("receipt"), false);

  const editStep: SubjectTurnStep = {
    node_id: "s2",
    kind: "tool_returned",
    tool_name: "edit_file",
    error_code: null,
    recorded_at: "2026-12-28T01:01:00Z",
    output: JSON.stringify({ file_path: "/tmp/proj/guide.md", replacements: 1 }),
  };
  const editDetail = formatToolStepDetail(editStep);
  assert.equal(editDetail?.target, "guide.md");
  assert.equal(editDetail?.badge, "替换 1 处");

  const candidates = filterMentionCandidates(
    [
      { path: "node_modules/pkg/readme.md", name: "readme.md", size: 10 },
      { path: ".git/HEAD", name: "HEAD", size: 10 },
      { path: "docs/sub/readme.md", name: "readme.md", size: 20 },
      { path: "README.md", name: "README.md", size: 30 },
    ],
    "read",
  );
  assert.deepEqual(candidates.map((c) => c.path), ["README.md", "docs/sub/readme.md"]);
});

test("buildDesktopContextPreamble 仅在存在授权工作区时注入 workspace 上下文", () => {
  const inspection = {
    desktopId: "d1",
    frontWindow: null,
    availableApps: [],
    windows: [],
    appStates: {},
    capabilities: {},
  };
  const withoutWs = buildDesktopContextPreamble(inspection, []);
  assert.equal(withoutWs.includes('"workspace"'), false);

  const withWs = buildDesktopContextPreamble(inspection, [], 2600, {
    cwd: "/private/tmp/ws",
    readRoots: ["/private/tmp/ws"],
    writeRoots: ["/private/tmp/ws"],
    tools: ["list_directory", "read_file", "search_files", "write_file", "edit_file"],
    mentionedFiles: [{
      path: "/private/tmp/ws/notes.md",
      relativePath: "notes.md",
      excerpt: "待修订内容",
    }],
  });
  assert.equal(withWs.includes('"workspace"'), true);
  assert.equal(withWs.includes("/private/tmp/ws"), true);
  assert.equal(withWs.includes('"mentioned_files"'), true);
  assert.equal(withWs.includes("待修订内容"), true);
});

test("selectSafeHostPaths 排除与受保护目录重叠的候选，buildActiveLocationRoots 正确检测运行目录切换", () => {
  const safe = selectSafeHostPaths(
    [
      { label: "此计算机", path: "/Users/demo" },
      { label: "文稿", path: "/Users/demo/Documents" },
      { label: "桌面", path: "/Users/demo/Desktop" },
    ],
    ["/Users/demo/.ghrah-data/subject-project"],
  );
  assert.deepEqual(safe, ["/Users/demo/Documents", "/Users/demo/Desktop"]);

  const cfg: SubjectWorkspaceConfig = {
    revision: 1,
    current: "/Users/demo/Documents",
    next_start: "/Users/demo/Documents",
    problem: null,
    override: null,
    read_roots: ["/Users/demo/Documents"],
    write_roots: ["/Users/demo/Documents"],
  };
  const same = buildActiveLocationRoots(cfg, "/Users/demo/Documents");
  assert.equal(same.needsRestart, false);
  const switched = buildActiveLocationRoots(cfg, "/Users/demo/Workspace/app");
  assert.equal(switched.needsRestart, true);
  assert.deepEqual(switched.readRoots, ["/Users/demo/Workspace/app"]);
  assert.deepEqual(switched.writeRoots, ["/Users/demo/Workspace/app"]);
});
