import { computed, defineComponent, h, ref, type VNodeChild } from "vue";
import { icon } from "./art.ts";

export type MdAlign = "left" | "center" | "right" | null;

export type MdInline =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "strong"; readonly children: readonly MdInline[] }
  | { readonly type: "em"; readonly children: readonly MdInline[] }
  | { readonly type: "del"; readonly children: readonly MdInline[] }
  | { readonly type: "link"; readonly href: string; readonly children: readonly MdInline[] };

export interface MdListItem {
  readonly checked: boolean | null;
  readonly blocks: readonly MdBlock[];
}

export type MdBlock =
  | { readonly type: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string }
  | { readonly type: "paragraph"; readonly lines: readonly string[] }
  | { readonly type: "code"; readonly lang: string; readonly content: string }
  | { readonly type: "blockquote"; readonly blocks: readonly MdBlock[] }
  | { readonly type: "list"; readonly ordered: boolean; readonly start: number; readonly items: readonly MdListItem[] }
  | { readonly type: "table"; readonly headers: readonly string[]; readonly aligns: readonly MdAlign[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: "hr" };

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const BASE_URL = new URL("https://desktop.ghrah.invalid/");

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;
const HR_RE = /^[ \t]{0,3}(?:([-*_])[ \t]*){3,}$/;
const QUOTE_RE = /^[ \t]{0,3}> ?(.*)$/;
const UL_ITEM_RE = /^([ \t]*)([-*+])[ \t]+(.*)$/;
const OL_ITEM_RE = /^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)$/;
const TABLE_SEP_RE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/;
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]+(.*)$/;
const ESCAPABLE_RE = /^[\\`*_{}\[\]()#+\-.!|>~]/;

// 仅允许明确协议或常见 Web 顶级域名触发自动链接，避免把 .md/.txt/.py/.sh 文件名误判为网址。
const AUTO_LINK_RE = /(?:https?:\/\/[^\s<>'"`（）《》【】「」『』，。、；：！？]+)|(?:(?:www\.)?[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.(?:com|org|net|edu|gov|cn|io|dev|app|co|ai|me|uk|jp|de|fr|ca|au|hk|tw|sg|cc|xyz|info|biz|tv|gg)(?:\/[^\s<>'"`（）《》【】「」『』，。、；：！？]*)?)/g;

/** 仅放行 http/https/mailto/tel 链接，阻断 javascript:/data: 等危险协议。 */
export function normalizeSafeHref(raw: string): string | null {
  const trimmed = raw.trim().replace(/^<|>$/g, "").trim();
  if (!trimmed || /[\s\u0000-\u001f]/.test(trimmed)) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate, BASE_URL);
    if (!SAFE_PROTOCOLS.has(parsed.protocol)) return null;
    if (parsed.origin === BASE_URL.origin && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
    return candidate;
  } catch {
    return null;
  }
}

function indentWidth(raw: string): number {
  let width = 0;
  for (let i = 0; i < raw.length; i += 1) width += raw[i] === "\t" ? 2 : 1;
  return width;
}

function stripIndent(line: string, count: number): string {
  let removed = 0;
  let idx = 0;
  while (idx < line.length && removed < count) {
    const ch = line[idx];
    if (ch === " ") {
      removed += 1;
      idx += 1;
    } else if (ch === "\t") {
      removed += 2;
      idx += 1;
    } else {
      break;
    }
  }
  return line.slice(idx);
}

function splitTableRow(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|") && !inner.endsWith("\\|")) inner = inner.slice(0, -1);
  const cells: string[] = [];
  let buf = "";
  let inCode = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === "\\" && i + 1 < inner.length) {
      buf += inner[i + 1] === "|" ? "|" : ch + inner[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function parseTableAligns(line: string): MdAlign[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}

function isTableStart(lines: readonly string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const head = lines[index] ?? "";
  const sep = lines[index + 1] ?? "";
  if (!head.includes("|") || !TABLE_SEP_RE.test(sep)) return false;
  const sepCells = splitTableRow(sep);
  if (!sepCells.length || !sepCells.every((c) => /^:?-{3,}:?$/.test(c))) return false;
  const headCells = splitTableRow(head);
  return headCells.length === sepCells.length && headCells.length >= 2;
}

function isListMarker(line: string): { ordered: boolean; indent: number; start: number; contentIndent: number; rest: string } | null {
  const ul = UL_ITEM_RE.exec(line);
  if (ul) {
    const indent = indentWidth(ul[1] ?? "");
    return { ordered: false, indent, start: 1, contentIndent: indent + 2, rest: ul[3] ?? "" };
  }
  const ol = OL_ITEM_RE.exec(line);
  if (ol) {
    const indent = indentWidth(ol[1] ?? "");
    const num = Number(ol[2] ?? "1");
    const markerLen = (ol[2]?.length ?? 1) + 2;
    return { ordered: true, indent, start: Number.isFinite(num) ? num : 1, contentIndent: indent + markerLen, rest: ol[4] ?? "" };
  }
  return null;
}

function isBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (!line.trim()) return true;
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line) && !UL_ITEM_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  if (isListMarker(line)) return true;
  return false;
}

/** 将 Markdown 源码解析为结构化块级 AST。 */
export function parseMarkdownBlocks(source: string, depth = 0): MdBlock[] {
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const fenceChar = marker[0]!;
      const fenceLen = marker.length;
      const lang = (fence[2] ?? "").trim().split(/\s+/)[0] ?? "";
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const current = lines[i]!;
        const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(current);
        if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
          i += 1;
          break;
        }
        body.push(current);
        i += 1;
      }
      blocks.push({ type: "code", lang, content: body.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(6, Math.max(1, heading[1]!.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: "heading", level, text: (heading[2] ?? "").trim() });
      i += 1;
      continue;
    }

    if (HR_RE.test(line) && !UL_ITEM_RE.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line) && depth < 4) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const m = QUOTE_RE.exec(lines[i]!);
        if (!m) break;
        quoted.push(m[1] ?? "");
        i += 1;
      }
      blocks.push({ type: "blockquote", blocks: parseMarkdownBlocks(quoted.join("\n"), depth + 1) });
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]!);
      const aligns = parseTableAligns(lines[i + 1]!);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        const cells = splitTableRow(rowLine);
        while (cells.length < headers.length) cells.push("");
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      blocks.push({ type: "table", headers, aligns, rows });
      continue;
    }

    const listHead = isListMarker(line);
    if (listHead && depth < 5) {
      const ordered = listHead.ordered;
      const start = listHead.start;
      const baseIndent = listHead.indent;
      const items: MdListItem[] = [];

      while (i < lines.length) {
        const marker = isListMarker(lines[i]!);
        if (!marker || marker.ordered !== ordered || marker.indent !== baseIndent) break;

        let firstLine = marker.rest;
        let checked: boolean | null = null;
        if (!ordered) {
          const task = TASK_PREFIX_RE.exec(firstLine);
          if (task) {
            checked = task[1]!.toLowerCase() === "x";
            firstLine = task[2] ?? "";
          }
        }
        const itemLines = [firstLine];
        const contentIndent = Math.max(baseIndent + 2, marker.contentIndent);
        i += 1;

        while (i < lines.length) {
          const next = lines[i]!;
          if (!next.trim()) {
            let lookahead = i + 1;
            while (lookahead < lines.length && !lines[lookahead]!.trim()) lookahead += 1;
            if (lookahead >= lines.length) break;
            const afterBlank = lines[lookahead]!;
            const nextIndent = indentWidth(/^[ \t]*/.exec(afterBlank)?.[0] ?? "");
            const nextMarker = isListMarker(afterBlank);
            if (nextMarker && nextMarker.indent <= baseIndent) break;
            if (nextIndent < baseIndent + 2) break;
            itemLines.push("");
            i += 1;
            continue;
          }
          const nextMarker = isListMarker(next);
          if (nextMarker && nextMarker.indent <= baseIndent) break;
          const nextIndent = indentWidth(/^[ \t]*/.exec(next)?.[0] ?? "");
          if (nextIndent < baseIndent + 1 && isBlockStart(lines, i)) break;
          itemLines.push(nextIndent >= baseIndent + 2 ? stripIndent(next, Math.min(contentIndent, nextIndent)) : next.trimStart());
          i += 1;
        }

        const itemBlocks = parseMarkdownBlocks(itemLines.join("\n"), depth + 1);
        items.push({ checked, blocks: itemBlocks });
      }

      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    const para: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      para.push(lines[i]!);
      i += 1;
    }
    blocks.push({ type: "paragraph", lines: para });
  }

  return blocks;
}

function trimTrailingPunctuation(raw: string): { readonly url: string; readonly suffix: string } {
  let url = raw;
  let suffix = "";
  while (url.length > 0) {
    const tail = url[url.length - 1]!;
    if (/[.,;:!?]/.test(tail)) {
      suffix = tail + suffix;
      url = url.slice(0, -1);
      continue;
    }
    if (tail === ")" || tail === "]") {
      const open = tail === ")" ? "(" : "[";
      let balance = 0;
      for (let i = 0; i < url.length; i += 1) {
        if (url[i] === open) balance += 1;
        else if (url[i] === tail) balance -= 1;
      }
      if (balance < 0) {
        suffix = tail + suffix;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, suffix };
}

function linkifyPlainText(text: string): MdInline[] {
  if (!text) return [];
  const out: MdInline[] = [];
  let last = 0;
  AUTO_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AUTO_LINK_RE.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const prev = start > 0 ? text[start - 1] : "";
    const isExplicit = /^https?:\/\//i.test(raw);
    if (!isExplicit && prev && /[a-zA-Z0-9_@./-]/.test(prev)) continue;
    const { url, suffix } = trimTrailingPunctuation(raw);
    if (!url) continue;
    const end = start + url.length;
    const next = end < text.length ? text[end] : "";
    if (!isExplicit && !url.includes("/") && next && /[a-zA-Z0-9_-]/.test(next)) continue;
    const href = normalizeSafeHref(url);
    if (!href) continue;
    if (start > last) out.push({ type: "text", text: text.slice(last, start) });
    out.push({ type: "link", href, children: [{ type: "text", text: url }] });
    last = end;
    if (suffix) AUTO_LINK_RE.lastIndex = end;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out.length ? out : [{ type: "text", text }];
}

function findMatchingDelimiter(text: string, start: number, marker: string): number {
  const len = marker.length;
  let i = start;
  while (i + len <= text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < text.length && text[i + ticks] === "`") ticks += 1;
      const closeTick = text.indexOf("`".repeat(ticks), i + ticks);
      if (closeTick === -1) return -1;
      i = closeTick + ticks;
      continue;
    }
    if (text.startsWith(marker, i)) {
      const prev = text[i - 1];
      const next = text[i + len];
      const ch0 = marker[0]!;
      const sameCharAdj = len === 1
        ? prev === ch0 || next === ch0
        : len === 2
          ? prev === ch0 || next === ch0
          : false;
      if (!sameCharAdj && prev && !/\s/.test(prev)) return i;
    }
    i += 1;
  }
  return -1;
}

function parseBracketLink(text: string, start: number): { label: string; dest: string; end: number } | null {
  let depth = 0;
  let i = start + 1;
  let labelEnd = -1;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < text.length && text[i + ticks] === "`") ticks += 1;
      const closeTick = text.indexOf("`".repeat(ticks), i + ticks);
      if (closeTick === -1) return null;
      i = closeTick + ticks;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      if (depth === 0) {
        labelEnd = i;
        break;
      }
      depth -= 1;
    }
    i += 1;
  }
  if (labelEnd === -1 || text[labelEnd + 1] !== "(") return null;
  let j = labelEnd + 2;
  while (j < text.length && /\s/.test(text[j]!)) j += 1;
  let dest = "";
  if (text[j] === "<") {
    const closeAngle = text.indexOf(">", j + 1);
    if (closeAngle === -1) return null;
    dest = text.slice(j + 1, closeAngle);
    j = closeAngle + 1;
  } else {
    let parenDepth = 0;
    const destStart = j;
    while (j < text.length) {
      const ch = text[j]!;
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "(") parenDepth += 1;
      else if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if (/\s/.test(ch) && parenDepth === 0) {
        break;
      }
      j += 1;
    }
    dest = text.slice(destStart, j);
  }
  while (j < text.length && /\s/.test(text[j]!)) j += 1;
  // 忽略可选的 "title" / 'title'
  if (text[j] === '"' || text[j] === "'") {
    const quote = text[j]!;
    j += 1;
    while (j < text.length && text[j] !== quote) {
      j += text[j] === "\\" ? 2 : 1;
    }
    if (text[j] === quote) j += 1;
    while (j < text.length && /\s/.test(text[j]!)) j += 1;
  }
  if (text[j] !== ")" || !dest) return null;
  return { label: text.slice(start + 1, labelEnd), dest, end: j + 1 };
}

/** 解析单段 Markdown 行内语法（支持中文标点紧贴加粗、行内代码、安全链接与裸网址识别）。 */
export function parseMarkdownInline(text: string, depth = 0, allowLinks = true): MdInline[] {
  if (!text) return [];
  if (depth > 6) return [{ type: "text", text }];

  const out: MdInline[] = [];
  let plain = "";

  const flushPlain = () => {
    if (!plain) return;
    if (allowLinks) out.push(...linkifyPlainText(plain));
    else out.push({ type: "text", text: plain });
    plain = "";
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;

    if (ch === "\\" && i + 1 < text.length && ESCAPABLE_RE.test(text[i + 1]!)) {
      plain += text[i + 1]!;
      i += 2;
      continue;
    }

    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < text.length && text[i + ticks] === "`") ticks += 1;
      const close = text.indexOf("`".repeat(ticks), i + ticks);
      if (close !== -1) {
        flushPlain();
        let code = text.slice(i + ticks, close);
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        out.push({ type: "code", text: code });
        i = close + ticks;
        continue;
      }
    }

    if (allowLinks && ch === "[") {
      const link = parseBracketLink(text, i);
      if (link) {
        const href = normalizeSafeHref(link.dest);
        if (href) {
          flushPlain();
          const children = parseMarkdownInline(link.label, depth + 1, false);
          out.push({ type: "link", href, children: children.length ? children : [{ type: "text", text: link.label || href }] });
          i = link.end;
          continue;
        }
      }
    }

    if (allowLinks && ch === "<") {
      const closeAngle = text.indexOf(">", i + 1);
      if (closeAngle > i + 1) {
        const inner = text.slice(i + 1, closeAngle);
        if (/^(?:https?:\/\/|mailto:)/i.test(inner)) {
          const href = normalizeSafeHref(inner);
          if (href) {
            flushPlain();
            out.push({ type: "link", href, children: [{ type: "text", text: inner.replace(/^mailto:/i, "") }] });
            i = closeAngle + 1;
            continue;
          }
        }
      }
    }

    if (text.startsWith("***", i) && text[i + 3] && !/\s/.test(text[i + 3]!) && text[i + 3] !== "*") {
      const close = findMatchingDelimiter(text, i + 3, "***");
      if (close > i + 3) {
        flushPlain();
        out.push({
          type: "strong",
          children: [{ type: "em", children: parseMarkdownInline(text.slice(i + 3, close), depth + 1, allowLinks) }],
        });
        i = close + 3;
        continue;
      }
    }

    if ((text.startsWith("**", i) || text.startsWith("__", i)) && text[i + 2] && !/\s/.test(text[i + 2]!)) {
      const marker = text.slice(i, i + 2);
      const prev = i > 0 ? text[i - 1] : undefined;
      const validBoundary = marker === "**" || !(prev && /[a-zA-Z0-9_]/.test(prev));
      if (validBoundary && text[i + 2] !== marker[0]) {
        const close = findMatchingDelimiter(text, i + 2, marker);
        const after = close !== -1 ? text[close + 2] : undefined;
        const validEnd = marker === "**" || !(after && /[a-zA-Z0-9_]/.test(after));
        if (close > i + 2 && validEnd) {
          flushPlain();
          out.push({
            type: "strong",
            children: parseMarkdownInline(text.slice(i + 2, close), depth + 1, allowLinks),
          });
          i = close + 2;
          continue;
        }
      }
    }

    if (text.startsWith("~~", i) && text[i + 2] && !/\s/.test(text[i + 2]!) && text[i + 2] !== "~") {
      const close = findMatchingDelimiter(text, i + 2, "~~");
      if (close > i + 2) {
        flushPlain();
        out.push({
          type: "del",
          children: parseMarkdownInline(text.slice(i + 2, close), depth + 1, allowLinks),
        });
        i = close + 2;
        continue;
      }
    }

    if (ch === "*" && text[i + 1] && !/\s/.test(text[i + 1]!) && text[i + 1] !== "*" && text[i - 1] !== "*") {
      const close = findMatchingDelimiter(text, i + 1, "*");
      if (close > i + 1) {
        flushPlain();
        out.push({
          type: "em",
          children: parseMarkdownInline(text.slice(i + 1, close), depth + 1, allowLinks),
        });
        i = close + 1;
        continue;
      }
    }

    plain += ch;
    i += 1;
  }

  flushPlain();
  return out;
}

function renderInlineNodes(nodes: readonly MdInline[], keyPrefix: string): VNodeChild[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}:${index}`;
    switch (node.type) {
      case "text":
        return node.text;
      case "code":
        return h("code", { key, class: "jx-md-inline-code" }, node.text);
      case "strong":
        return h("strong", { key }, renderInlineNodes(node.children, key));
      case "em":
        return h("em", { key }, renderInlineNodes(node.children, key));
      case "del":
        return h("del", { key }, renderInlineNodes(node.children, key));
      case "link":
        return h("a", {
          key,
          class: "jx-md-link",
          href: node.href,
          target: /^https?:\/\//i.test(node.href) ? "_blank" : undefined,
          rel: /^https?:\/\//i.test(node.href) ? "noopener noreferrer" : undefined,
        }, renderInlineNodes(node.children, key));
    }
  });
}

function renderParagraphLines(lines: readonly string[], keyPrefix: string): VNodeChild[] {
  const out: VNodeChild[] = [];
  lines.forEach((line, index) => {
    if (index > 0) out.push(h("br", { key: `${keyPrefix}:br:${index}` }));
    out.push(...renderInlineNodes(parseMarkdownInline(line), `${keyPrefix}:l${index}`));
  });
  return out;
}

/** 补齐流式输出中尚未闭合的代码围栏，避免代码生成中途闪烁原始反引号。 */
export function stabilizeStreamingMarkdown(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let openFence: { char: string; len: number } | null = null;
  for (const line of lines) {
    if (!openFence) {
      const m = FENCE_OPEN_RE.exec(line);
      if (m) {
        const fence = m[1]!;
        const info = m[2] ?? "";
        if (!(fence[0] === "`" && info.includes("`"))) {
          openFence = { char: fence[0]!, len: fence.length };
        }
      }
    } else {
      const trimmed = line.trim();
      if (trimmed.length >= openFence.len && trimmed === openFence.char.repeat(trimmed.length)) {
        openFence = null;
      }
    }
  }
  if (!openFence) return raw;
  return `${raw}\n${openFence.char.repeat(openFence.len)}`;
}

/** 渲染桌面助手的 Markdown 正文（纯 VNode，无 innerHTML，支持代码块一键复制与安全可点击链接）。 */
export const MarkdownContent = defineComponent({
  props: {
    text: { type: String, required: true },
    streaming: { type: Boolean, default: false },
  },
  setup(props) {
    const copiedCodeKey = ref<string | null>(null);
    let copyResetTimer: number | undefined;
    const blocks = computed(() =>
      parseMarkdownBlocks(props.streaming ? stabilizeStreamingMarkdown(props.text) : props.text),
    );

    async function copyCode(key: string, content: string) {
      try {
        await navigator.clipboard.writeText(content);
        copiedCodeKey.value = key;
        window.clearTimeout(copyResetTimer);
        copyResetTimer = window.setTimeout(() => {
          if (copiedCodeKey.value === key) copiedCodeKey.value = null;
        }, 1600);
      } catch {
        // 剪贴板不可用时静默降级，用户仍可直接选中复制。
      }
    }

    function renderBlocks(items: readonly MdBlock[], keyPrefix: string): VNodeChild[] {
      return items.map((block, index) => {
        const key = `${keyPrefix}:b${index}`;
        switch (block.type) {
          case "heading":
            return h(`h${block.level}`, { key }, renderInlineNodes(parseMarkdownInline(block.text), key));
          case "paragraph":
            return h("p", { key }, renderParagraphLines(block.lines, key));
          case "hr":
            return h("hr", { key });
          case "blockquote":
            return h("blockquote", { key }, renderBlocks(block.blocks, key));
          case "code": {
            const copied = copiedCodeKey.value === key;
            return h("div", { key, class: "jx-md-code" }, [
              h("div", { class: "jx-md-code-head" }, [
                h("span", { class: "jx-md-code-lang" }, block.lang || "text"),
                h("button", {
                  type: "button",
                  class: ["jx-md-code-copy", copied && "is-copied"],
                  onClick: () => void copyCode(key, block.content),
                }, [icon(copied ? "check" : "copy"), copied ? "已复制" : "复制"]),
              ]),
              h("pre", [h("code", block.content)]),
            ]);
          }
          case "list": {
            const tag = block.ordered ? "ol" : "ul";
            const hasTasks = block.items.some((item) => item.checked !== null);
            return h(tag, {
              key,
              start: block.ordered && block.start !== 1 ? block.start : undefined,
              class: hasTasks ? "jx-md-task-list" : undefined,
            }, block.items.map((item, itemIdx) => {
              const itemKey = `${key}:i${itemIdx}`;
              const isCompactSingle = item.blocks.length === 1 && item.blocks[0]?.type === "paragraph";
              const body = isCompactSingle && item.blocks[0]?.type === "paragraph"
                ? renderParagraphLines(item.blocks[0].lines, itemKey)
                : renderBlocks(item.blocks, itemKey);
              if (item.checked === null) return h("li", { key: itemKey }, body);
              return h("li", { key: itemKey, class: "jx-md-task-item" }, [
                h("input", { type: "checkbox", checked: item.checked, disabled: true, "aria-label": item.checked ? "已完成项" : "未完成项" }),
                h("div", { class: "jx-md-task-body" }, body),
              ]);
            }));
          }
          case "table":
            return h("div", { key, class: "jx-md-table-wrap" }, [
              h("table", [
                h("thead", [
                  h("tr", block.headers.map((cell, ci) => h("th", {
                    key: `${key}:h${ci}`,
                    style: block.aligns[ci] ? { textAlign: block.aligns[ci] } : undefined,
                  }, renderInlineNodes(parseMarkdownInline(cell), `${key}:h${ci}`)))),
                ]),
                h("tbody", block.rows.map((row, ri) => h("tr", { key: `${key}:r${ri}` }, row.map((cell, ci) => h("td", {
                  key: `${key}:r${ri}:c${ci}`,
                  style: block.aligns[ci] ? { textAlign: block.aligns[ci] } : undefined,
                }, renderInlineNodes(parseMarkdownInline(cell), `${key}:r${ri}:c${ci}`)))))),
              ]),
            ]);
        }
      });
    }

    return () => h("div", { class: ["jx-md", props.streaming && "is-streaming"] }, renderBlocks(blocks.value, "md"));
  },
});
