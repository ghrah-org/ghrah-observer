import { computed, defineComponent, h, reactive, ref, type PropType } from "vue";
import { icon } from "./art.ts";
import type {
  SubjectApprovalAnswer,
  SubjectAskAnswer,
  SubjectAskInput,
  SubjectHumanInput,
  SubjectRoomBlock,
  SubjectTurnStep,
  SubjectTurnToolCall,
  SubjectWorkspaceShellInput,
  SubjectWorkspaceWriteInput,
} from "./assistant-subject.ts";
import {
  formatBytes,
  formatToolStepDetail,
  humanizeToolError,
  humanizeToolName,
  type FormattedToolStepDetail,
  type VerifiedArtifact,
} from "./assistant-workspace.ts";

function errorCode(failure: unknown): string {
  return failure instanceof Error && "code" in failure && typeof failure.code === "string"
    ? failure.code : "";
}

/** 2×2 四圆点灰阶脉动指示器，区分进行中与静默态，避免阶段性步骤产生误导性绿勾。 */
export const ActivityDots = defineComponent({
  props: {
    idle: { type: Boolean, default: false },
  },
  setup(props) {
    return () => h("span", {
      class: ["jx-dots", props.idle && "is-idle"],
      "aria-hidden": "true",
    }, [
      h("i", { class: "jx-dot-1" }),
      h("i", { class: "jx-dot-2" }),
      h("i", { class: "jx-dot-3" }),
      h("i", { class: "jx-dot-4" }),
    ]);
  },
});

/** 展示本轮后端受管工具的阶段性步骤：进行中用四点脉动，完成后折叠为低干扰摘要，展开可查看每步回执。 */
export const ToolCallsStrip = defineComponent({
  props: {
    calls: { type: Array as PropType<readonly SubjectTurnToolCall[]>, required: true },
    active: { type: Boolean, default: false },
    waitingInput: { type: Boolean, default: false },
    steps: { type: Array as PropType<readonly SubjectTurnStep[]>, default: () => [] },
    stepsLoading: { type: Boolean, default: false },
    onLoadSteps: Function as PropType<() => void>,
  },
  setup(props) {
    const open = ref(false);
    const expandedCalls = reactive(new Set<string>());

    function toggleList() {
      open.value = !open.value;
      if (open.value) props.onLoadSteps?.();
    }

    function toggleCall(callId: string) {
      if (expandedCalls.has(callId)) expandedCalls.delete(callId);
      else expandedCalls.add(callId);
    }

    return () => {
      if (!props.calls.length) return null;
      const calls = props.calls;
      const running = [...calls].reverse().find((c) => c.state === "running" || c.state === "queued");
      const failedCalls = calls.filter((c) => c.state === "failed");
      const failedCount = failedCalls.length;
      let summary = "";
      if (props.waitingInput) {
        summary = running ? `等待确认 · ${humanizeToolName(running.name)}` : "等待你的确认…";
      } else if (props.active) {
        if (running) {
          const name = humanizeToolName(running.name);
          summary = running.state === "queued" ? `等待确认 · ${name}` : `正在${name}…`;
        } else if (calls.length === 1) {
          summary = `已${humanizeToolName(calls[0]!.name)}，继续思考…`;
        } else {
          summary = `已执行 ${calls.length} 步，继续思考…`;
        }
      } else if (failedCount === 1) {
        const reason = humanizeToolError(failedCalls[0]!.error, failedCalls[0]!.name) || "1 项未完成";
        summary = `已执行 ${calls.length} 步 · ${reason}`;
      } else if (failedCount > 1) {
        summary = `已执行 ${calls.length} 步 · ${failedCount} 项未完成`;
      } else if (calls.length === 1) {
        summary = `已${humanizeToolName(calls[0]!.name)}`;
      } else {
        summary = `已执行 ${calls.length} 步`;
      }

      const stepQueues = new Map<string, SubjectTurnStep[]>();
      for (const step of props.steps) {
        if (step.kind !== "tool_returned") continue;
        const leaf = step.tool_name?.split(".").at(-1) ?? "";
        if (!leaf) continue;
        const bucket = stepQueues.get(leaf);
        if (bucket) bucket.push(step);
        else stepQueues.set(leaf, [step]);
      }
      const detailsByCall = new Map<string, FormattedToolStepDetail>();
      for (const call of calls) {
        const leaf = call.name.split(".").at(-1) ?? call.name;
        const matched = stepQueues.get(leaf)?.shift();
        if (matched) {
          const formatted = formatToolStepDetail(matched);
          if (formatted) detailsByCall.set(call.call_id, formatted);
        }
      }

      const statusGlyph = props.active
        ? h(ActivityDots)
        : props.waitingInput
          ? h("span", { class: "jx-step-status-ico is-waiting", "aria-hidden": "true" }, [icon("helpCircle")])
          : h("span", {
            class: ["jx-step-status-ico", failedCount > 0 ? "is-err" : "is-done"],
            "aria-hidden": "true",
          }, [icon(failedCount > 0 ? "alertCircle" : "check")]);

      return h("div", {
        class: ["jx-steps", props.active && "is-active", failedCount > 0 && "has-failed"],
        role: "region",
        "aria-label": "工具执行步骤",
      }, [
        h("button", {
          type: "button",
          class: "jx-steps-toggle",
          "aria-expanded": open.value,
          onClick: toggleList,
        }, [
          statusGlyph,
          h("span", { class: "jx-steps-summary", role: props.active ? "status" : undefined }, summary),
          h("span", { class: "jx-steps-caret" }, [icon(open.value ? "chevronDown" : "chevronRight")]),
        ]),
        open.value && h("ol", { class: "jx-steps-list" }, [
          ...calls.map((call) => {
            const stateClass = call.state === "failed" ? "is-failed"
              : call.state === "running" || call.state === "queued" ? "is-running" : "is-done";
            const detail = detailsByCall.get(call.call_id);
            const stateText = call.state === "failed" ? (humanizeToolError(call.error, call.name) || "未完成")
              : call.state === "running" ? "进行中"
                : call.state === "queued" ? "待确认" : (detail?.badge || "");
            const hasDetail = Boolean(detail?.body);
            const isDetailOpen = hasDetail && expandedCalls.has(call.call_id);
            const rowChildren = [
              h("span", { class: "jx-step-dot", "aria-hidden": "true" }),
              h("span", { class: "jx-step-name" }, humanizeToolName(call.name)),
              detail?.target && h("span", { class: "jx-step-target", title: detail.target }, detail.target),
              stateText && h("small", {
                class: detail?.badgeKind === "err" ? "is-err" : detail?.badgeKind === "ok" ? "is-ok" : undefined,
              }, stateText),
              hasDetail && h("span", { class: "jx-steps-caret" }, [icon(isDetailOpen ? "chevronDown" : "chevronRight")]),
            ];
            return h("li", { key: call.call_id, class: [stateClass, hasDetail && "has-detail"] }, [
              hasDetail
                ? h("button", {
                  type: "button",
                  class: "jx-step-row",
                  "aria-expanded": isDetailOpen,
                  onClick: () => toggleCall(call.call_id),
                }, rowChildren)
                : h("div", { class: "jx-step-row is-static" }, rowChildren),
              isDetailOpen && detail && h("pre", {
                class: "jx-step-detail",
                "aria-label": `${humanizeToolName(call.name)}执行详情`,
              }, detail.body),
            ]);
          }),
          props.stepsLoading && h("li", { key: "__loading__", class: "jx-step-loading" }, [
            h("small", "正在读取步骤详情…"),
          ]),
        ]),
      ]);
    };
  },
});

const WriteApprovalCard = defineComponent({
  props: {
    request: { type: Object as PropType<SubjectWorkspaceWriteInput>, required: true },
    canRespond: { type: Boolean, required: true },
    onRespond: { type: Function as PropType<(answer: SubjectApprovalAnswer) => Promise<void>>, required: true },
  },
  setup(props) {
    const busy = ref(false);
    const done = ref(false);
    const error = ref("");

    async function submit(approve: boolean) {
      if (!props.canRespond || busy.value || done.value) return;
      busy.value = true;
      error.value = "";
      try {
        await props.onRespond({ approve });
        done.value = true;
      } catch (failure) {
        const code = errorCode(failure);
        error.value = code === "IDEMPOTENCY_CONFLICT" ? "此写入请求已有审批结果。"
          : code === "ROOM_READ_ONLY" || code === "ACCESS_DENIED" ? "当前会话不允许审批此操作。"
            : "提交审批失败，请稍后重试。";
      } finally {
        busy.value = false;
      }
    }

    return () => {
      const req = props.request;
      const fileName = req.file_path.split("/").at(-1) || req.file_path;
      const isDiffEdit = req.overwrite && req.preview.startsWith("- ");
      const heading = isDiffEdit ? "请求修改文件" : req.overwrite ? "请求覆盖文件" : "请求创建文件";
      const badge = isDiffEdit ? "修改" : req.overwrite ? "覆盖" : "新建";
      return h("section", { class: "jx-hitl", role: "region", "aria-label": "文件写入审批" }, [
        h("header", [
          h("div", { class: "jx-hitl-title" }, [
            icon("shield"),
            h("strong", heading),
            h("span", { class: ["jx-badge", req.overwrite && "is-warn"] }, badge),
          ]),
          h("small", formatBytes(req.bytes)),
        ]),
        h("div", { class: "jx-hitl-meta" }, [
          h("strong", fileName),
          h("code", req.file_path),
        ]),
        req.preview && h("pre", { class: "jx-hitl-preview", "aria-label": "待写入内容预览" }, req.preview),
        req.truncated && h("small", "仅显示部分预览，批准后将应用完整变更。"),
        props.canRespond && h("footer", [
          h("button", {
            type: "button", class: "jx-primary", disabled: busy.value || done.value,
            onClick: () => void submit(true),
          }, busy.value ? "正在提交…" : isDiffEdit ? "批准修改" : "批准写入"),
          h("button", {
            type: "button", disabled: busy.value || done.value,
            onClick: () => void submit(false),
          }, isDiffEdit ? "拒绝修改" : "拒绝写入"),
        ]),
        !props.canRespond && h("small", "当前会话为只读状态，无法提交审批。"),
        error.value && h("p", { role: "alert" }, error.value),
      ]);
    };
  },
});

const ShellApprovalCard = defineComponent({
  props: {
    request: { type: Object as PropType<SubjectWorkspaceShellInput>, required: true },
    canRespond: { type: Boolean, required: true },
    onRespond: { type: Function as PropType<(answer: SubjectApprovalAnswer) => Promise<void>>, required: true },
  },
  setup(props) {
    const busy = ref(false);
    const done = ref(false);
    const error = ref("");

    async function submit(approve: boolean) {
      if (!props.canRespond || busy.value || done.value) return;
      busy.value = true;
      error.value = "";
      try {
        await props.onRespond({ approve });
        done.value = true;
      } catch (failure) {
        const code = errorCode(failure);
        error.value = code === "IDEMPOTENCY_CONFLICT" ? "此命令已有审批结果。"
          : code === "ROOM_READ_ONLY" || code === "ACCESS_DENIED" ? "当前无法审批此命令。"
            : "提交审批失败，请稍后重试。";
      } finally {
        busy.value = false;
      }
    }

    return () => {
      const req = props.request;
      return h("section", { class: "jx-hitl", role: "region", "aria-label": "命令执行审批" }, [
        h("header", [
          h("div", { class: "jx-hitl-title" }, [icon("shield"), h("strong", "请求执行工作区命令")]),
          h("small", `超时 ${Math.round(req.timeout_ms / 1000)} 秒`),
        ]),
        h("pre", { class: "jx-hitl-preview", "aria-label": "待执行命令" }, req.command),
        h("small", `工作目录：${req.cwd}`),
        h("small", `读取范围：${req.read_roots.join("、") || "无"}`),
        h("small", `写入范围：${req.write_roots.join("、") || "无"}`),
        props.canRespond && h("footer", [
          h("button", {
            type: "button", class: "jx-primary", disabled: busy.value || done.value,
            onClick: () => void submit(true),
          }, busy.value ? "正在提交…" : "批准执行"),
          h("button", {
            type: "button", disabled: busy.value || done.value,
            onClick: () => void submit(false),
          }, "拒绝执行"),
        ]),
        error.value && h("p", { role: "alert" }, error.value),
      ]);
    };
  },
});

function parseOptionBadge(label: string): { readonly text: string; readonly recommended: boolean } {
  const match = /^(.+?)\s*(?:[（(]\s*(?:推荐|Recommended)\s*[）)])\s*$/i.exec(label);
  if (match && match[1]?.trim()) return { text: match[1].trim(), recommended: true };
  const prefix = /^(?:[（(]\s*(?:推荐|Recommended)\s*[）)])\s*(.+)$/i.exec(label);
  if (prefix && prefix[1]?.trim()) return { text: prefix[1].trim(), recommended: true };
  return { text: label, recommended: false };
}

const AskInputCard = defineComponent({
  props: {
    request: { type: Object as PropType<SubjectAskInput>, required: true },
    canRespond: { type: Boolean, required: true },
    onRespond: { type: Function as PropType<(answers: readonly SubjectAskAnswer[] | null) => Promise<void>>, required: true },
  },
  setup(props) {
    const text = reactive(new Map<string, string>());
    const selections = reactive(new Map<string, string[]>());
    const activeIndex = ref(0);
    const busy = ref(false);
    const done = ref(false);
    const error = ref("");
    const available = computed(() => props.canRespond && !busy.value && !done.value);
    const draft = computed(() => props.request.questions.map((question): SubjectAskAnswer => {
      const value = (text.get(question.id) ?? "").trim();
      if (question.kind === "text") return { id: question.id, text: value };
      return {
        id: question.id,
        selected: selections.get(question.id) ?? [],
        ...(value ? { other: value } : {}),
      };
    }));
    const isAnswered = (idx: number): boolean => {
      const answer = draft.value[idx];
      if (!answer) return false;
      return "text" in answer ? Boolean(answer.text) : Boolean(answer.selected.length || answer.other);
    };
    const complete = computed(() => draft.value.every((answer) =>
      "text" in answer ? Boolean(answer.text) : Boolean(answer.selected.length || answer.other),
    ));

    function nextUnansweredIndex(from: number): number {
      const total = props.request.questions.length;
      for (let offset = 1; offset < total; offset += 1) {
        const candidate = (from + offset) % total;
        if (!isAnswered(candidate)) return candidate;
      }
      return Math.min(from + 1, total - 1);
    }

    async function submit(answers: readonly SubjectAskAnswer[] | null) {
      if (!available.value || (answers && !complete.value)) return;
      busy.value = true;
      error.value = "";
      try {
        await props.onRespond(answers);
        done.value = true;
      } catch (failure) {
        const code = errorCode(failure);
        error.value = code === "IDEMPOTENCY_CONFLICT" ? "此提问已有答复。"
          : code === "INVALID_ARGUMENT" ? "请检查答复内容后重试。"
            : "提交答复失败，请重试。";
      } finally {
        busy.value = false;
      }
    }

    return () => {
      const questions = props.request.questions;
      const total = questions.length;
      const idx = Math.min(Math.max(activeIndex.value, 0), Math.max(total - 1, 0));
      const question = questions[idx];
      if (!question) return null;
      const selected = selections.get(question.id) ?? [];
      const currentText = text.get(question.id) ?? "";
      const currentAnswered = isAnswered(idx);
      const hasMoreSteps = total > 1 && idx < total - 1 && !complete.value;

      function pickOption(value: string) {
        if (!available.value || !question || question.kind === "text") return;
        if (!question.multiple) {
          text.delete(question.id);
          selections.set(question.id, [value]);
          if (total > 1 && idx < total - 1) {
            activeIndex.value = nextUnansweredIndex(idx);
          }
        } else {
          const next = selected.includes(value)
            ? selected.filter((v) => v !== value)
            : [...selected, value];
          selections.set(question.id, next);
        }
      }

      function onPrimaryAction() {
        if (hasMoreSteps) {
          if (currentAnswered) activeIndex.value = nextUnansweredIndex(idx);
          return;
        }
        void submit(draft.value);
      }

      return h("form", {
        class: "jx-ask-card",
        "aria-label": "助手追问",
        onSubmit: (event: Event) => {
          event.preventDefault();
          onPrimaryAction();
        },
        onKeydown: (event: KeyboardEvent) => {
          if (event.isComposing || !available.value || question.kind === "text") return;
          const target = event.target as HTMLElement | null;
          if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
          if (/^[1-9]$/.test(event.key)) {
            const option = question.options[Number(event.key) - 1];
            if (option) {
              event.preventDefault();
              pickOption(option.value);
            }
          }
        },
      }, [
        h("header", { class: "jx-ask-head" }, [
          h("div", { class: "jx-ask-badge" }, [icon("helpCircle"), h("span", "问题")]),
          h("div", { class: "jx-ask-head-right" }, [
            total > 1 && h("div", { class: "jx-ask-stepper", role: "group", "aria-label": "切换问题" }, [
              h("button", {
                type: "button",
                class: "jx-ask-step-btn",
                "aria-label": "上一题",
                disabled: idx <= 0,
                onClick: () => { activeIndex.value = Math.max(0, idx - 1); },
              }, icon("chevronLeft")),
              h("span", { class: "jx-ask-step-count" }, `${idx + 1} / ${total}`),
              h("button", {
                type: "button",
                class: "jx-ask-step-btn",
                "aria-label": "下一题",
                disabled: idx >= total - 1,
                onClick: () => { activeIndex.value = Math.min(total - 1, idx + 1); },
              }, icon("chevronRight")),
            ]),
            props.canRespond && h("button", {
              type: "button",
              class: "jx-ask-close",
              "aria-label": "关闭提问",
              title: "跳过此提问",
              disabled: !available.value,
              onClick: () => void submit(null),
            }, icon("close")),
          ]),
        ]),
        h("div", { class: "jx-ask-prompt" }, [
          h("span", question.prompt),
          question.kind !== "text" && question.multiple && h("small", "可多选"),
        ]),
        question.kind === "text"
          ? h("textarea", {
            class: "jx-ask-textarea",
            rows: 3,
            maxlength: 512,
            placeholder: "输入你的回复…",
            "aria-label": question.prompt,
            disabled: !available.value,
            value: currentText,
            onInput: (e: Event) => { text.set(question.id, (e.target as HTMLTextAreaElement).value); },
          })
          : h("div", {
            class: "jx-ask-list",
            role: "listbox",
            "aria-label": question.prompt,
            "aria-multiselectable": question.multiple ? "true" : undefined,
          }, question.options.map((opt, optIdx) => {
            const isSelected = selected.includes(opt.value);
            const badge = parseOptionBadge(opt.label);
            return h("button", {
              key: opt.value,
              type: "button",
              role: "option",
              class: ["jx-ask-row", isSelected && "is-selected"],
              "aria-selected": isSelected ? "true" : "false",
              disabled: !available.value,
              onClick: () => pickOption(opt.value),
            }, [
              h("span", { class: "jx-ask-num", "aria-hidden": "true" }, String(optIdx + 1)),
              h("span", { class: "jx-ask-copy" }, [
                h("span", { class: "jx-ask-label-line" }, [
                  h("strong", badge.text),
                  badge.recommended && h("span", { class: "jx-ask-rec" }, "推荐"),
                ]),
                opt.description && h("small", opt.description),
              ]),
              h("span", { class: "jx-ask-trail", "aria-hidden": "true" }, [
                icon(question.multiple ? "check" : "arrowRight"),
              ]),
            ]);
          })),
        props.canRespond && h("footer", { class: "jx-ask-foot" }, [
          question.kind !== "text" && question.allow_other
            ? h("label", { class: "jx-ask-free" }, [
              icon("pencil"),
              h("input", {
                type: "text",
                maxlength: 512,
                placeholder: "或自行撰写回复",
                "aria-label": "自行撰写回复",
                disabled: !available.value,
                value: currentText,
                onInput: (e: Event) => {
                  const val = (e.target as HTMLInputElement).value;
                  if (!question.multiple && val) selections.delete(question.id);
                  text.set(question.id, val);
                },
              }),
            ])
            : h("span", { class: "jx-ask-foot-spacer" }),
          h("div", { class: "jx-ask-btns" }, [
            h("button", {
              type: "button",
              class: "jx-ask-skip",
              disabled: !available.value,
              onClick: () => void submit(null),
            }, "跳过"),
            h("button", {
              type: "submit",
              class: "jx-ask-submit",
              disabled: !available.value || (hasMoreSteps ? !currentAnswered : !complete.value),
            }, busy.value ? "发送中…" : hasMoreSteps ? "下一题" : "发送"),
          ]),
        ]),
        !props.canRespond && h("small", { class: "jx-ask-ro" }, "当前会话为只读状态，无法提交答复。"),
        error.value && h("p", { role: "alert", class: "jx-ask-err" }, error.value),
      ]);
    };
  },
});

/** 统一分发三种原生 human_input 交互卡片。 */
export const NativeHumanInputCard = defineComponent({
  props: {
    request: { type: Object as PropType<SubjectHumanInput>, required: true },
    canRespond: { type: Boolean, required: true },
    onRespond: {
      type: Function as PropType<(answers: readonly SubjectAskAnswer[] | SubjectApprovalAnswer | null) => Promise<void>>,
      required: true,
    },
  },
  setup(props) {
    return () => {
      if (props.request.kind === "workspace_write") {
        return h(WriteApprovalCard, {
          key: props.request.request_id,
          request: props.request,
          canRespond: props.canRespond,
          onRespond: (answer) => props.onRespond(answer),
        });
      }
      if (props.request.kind === "workspace_shell") {
        return h(ShellApprovalCard, {
          key: props.request.request_id,
          request: props.request,
          canRespond: props.canRespond,
          onRespond: (answer) => props.onRespond(answer),
        });
      }
      return h(AskInputCard, {
        key: props.request.request_id,
        request: props.request,
        canRespond: props.canRespond,
        onRespond: (answers) => props.onRespond(answers),
      });
    };
  },
});

export interface LoadedTurnAttachment {
  readonly status: "loading" | "ready" | "error";
  readonly filename: string;
  readonly mime: string;
  readonly size: number;
  readonly imageUrl?: string;
}

/** 展示历史轮次中用户随消息附带的图像或文件附件。 */
export const TurnAttachmentBadges = defineComponent({
  props: {
    blocks: { type: Array as PropType<readonly SubjectRoomBlock[]>, required: true },
    loaded: { type: Object as PropType<ReadonlyMap<string, LoadedTurnAttachment>>, required: true },
    onLoad: { type: Function as PropType<(attachmentId: string) => void>, required: true },
  },
  setup(props) {
    return () => {
      const attachments = props.blocks.filter((b): b is Extract<SubjectRoomBlock, { attachment_id: string }> => b.type !== "text");
      if (!attachments.length) return null;
      return h("div", { class: "jx-turn-atts", role: "region", "aria-label": "消息附件" }, attachments.map((block) => {
        const info = props.loaded.get(block.attachment_id);
        if (!info) props.onLoad(block.attachment_id);
        return h("div", { key: block.attachment_id, class: "jx-turn-att" }, [
          block.type === "image" && info?.imageUrl
            ? h("img", { src: info.imageUrl, alt: info.filename || "图片附件" })
            : icon("file"),
          h("span", info?.filename || (block.type === "image" ? "图片附件" : "文件附件")),
          info?.status === "ready" && info.size > 0 && h("small", formatBytes(info.size)),
        ]);
      }));
    };
  },
});

/** 写入完成后的简洁成果文件卡片：默认单行收起，按需展开预览或直接在编辑器打开。 */
export const ArtifactPreviewCard = defineComponent({
  props: {
    artifact: { type: Object as PropType<VerifiedArtifact>, required: true },
    defaultOpen: { type: Boolean, default: false },
    onReverify: { type: Function as PropType<() => void>, required: true },
    onOpenInEditor: { type: Function as PropType<(content: string, fileName: string) => void>, required: true },
    onCopy: { type: Function as PropType<(content: string) => void>, required: true },
  },
  setup(props) {
    const open = ref(props.defaultOpen);
    return () => {
      const item = props.artifact;
      const preview = item.preview;
      const displayPath = item.workspace && item.relativePath
        ? `${item.workspace.name} / ${item.relativePath}`
        : item.filePath;
      const textContent = preview?.kind === "text" ? (preview.content ?? "") : null;
      const metaParts: string[] = [];
      if (item.status === "loading") metaParts.push("读取中…");
      else if (preview) metaParts.push(formatBytes(preview.size));
      if (item.status === "changed") metaParts.push("内容已变化");
      else if (item.status === "error") metaParts.push("读取失败");

      function togglePreview() {
        const next = !open.value;
        open.value = next;
        if (next) props.onReverify();
      }

      return h("section", {
        class: ["jx-artifact", item.status === "changed" && "is-warn", item.status === "error" && "is-err"],
        role: "region",
        "aria-label": `成果文件 ${item.fileName}`,
      }, [
        h("div", { class: "jx-artifact-row" }, [
          h("button", {
            type: "button",
            class: "jx-artifact-main",
            title: displayPath,
            onClick: () => {
              if (textContent !== null) props.onOpenInEditor(textContent, item.fileName);
              else if (preview) togglePreview();
            },
          }, [
            h("span", { class: "jx-artifact-ico", "aria-hidden": "true" }, [icon("file")]),
            h("span", { class: "jx-artifact-info" }, [
              h("strong", item.fileName),
              metaParts.length > 0 && h("small", metaParts.join(" · ")),
            ]),
          ]),
          h("div", { class: "jx-artifact-actions" }, [
            textContent !== null && h("button", {
              type: "button",
              class: "jx-artifact-open",
              "aria-label": "在编辑器打开",
              title: "在文本编辑器打开",
              onClick: () => props.onOpenInEditor(textContent, item.fileName),
            }, "打开"),
            preview && h("button", {
              type: "button",
              class: "jx-icon jx-artifact-btn",
              "aria-label": open.value ? "收起预览" : "预览内容",
              title: open.value ? "收起预览" : "预览内容",
              "aria-pressed": open.value,
              onClick: togglePreview,
            }, icon(open.value ? "chevronDown" : "eye")),
            textContent !== null && h("button", {
              type: "button",
              class: "jx-icon jx-artifact-btn",
              "aria-label": "复制内容",
              title: "复制内容",
              onClick: () => props.onCopy(textContent),
            }, icon("copy")),
          ]),
        ]),
        (item.status === "changed" || item.status === "error") && h("div", { class: "jx-artifact-alert" }, [
          h("small", { role: item.status === "error" ? "alert" : "status" },
            item.status === "changed" ? "文件已在外部修改" : (item.error || "无法读取文件内容")),
          h("button", {
            type: "button",
            class: "jx-artifact-retry",
            "aria-label": "重新校验",
            onClick: props.onReverify,
          }, item.status === "changed" ? "刷新" : "重试"),
        ]),
        open.value && preview && preview.kind === "text" && h("pre", {
          class: "jx-artifact-body",
          "aria-label": `${item.fileName} 文件预览`,
        }, textContent || "（空文件）"),
        open.value && preview && preview.kind === "image" && preview.data && h("img", {
          class: "jx-artifact-img",
          alt: item.fileName,
          src: `data:${preview.mime};base64,${preview.data}`,
        }),
        open.value && preview && (preview.kind === "binary" || preview.kind === "too_large") &&
          h("small", { class: "jx-artifact-note" },
            preview.kind === "binary" ? "该文件为二进制格式，暂不支持文本预览。" : "文件超过预览大小上限。"),
      ]);
    };
  },
});
