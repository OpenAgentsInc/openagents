/**
 * Rich Markdown block & inline parser for OpenAgents mobile (`OAMarkdownView` +
 * GFM tables + blockquotes + nested lists + strikethrough + inline citation pills).
 *
 * Kept intentionally separate from `transcriptParser.ts` so callers can upgrade
 * incrementally without merge conflicts.
 */

export type RichInlineSpan =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bold"; readonly text: string }
  | { readonly kind: "italic"; readonly text: string }
  | { readonly kind: "strikethrough"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly url: string }
  | {
      readonly kind: "file_link";
      readonly label: string;
      readonly path: string;
      readonly url: string;
      readonly line?: number;
      readonly endLine?: number;
    }
  | { readonly kind: "citation"; readonly id: string; readonly label: string };

export interface AttributedInlineRun {
  readonly kind: RichInlineSpan["kind"];
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly url?: string;
  readonly citationId?: string;
}

export interface AttributedInlineModel {
  readonly plainText: string;
  readonly runs: ReadonlyArray<AttributedInlineRun>;
}

export type TableAlignment = "left" | "center" | "right";

export interface RichListItem {
  readonly depth: number;
  readonly ordered: boolean;
  readonly marker: string;
  readonly text: string;
}

export type RichMarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "blockquote"; readonly lines: ReadonlyArray<string>; readonly text: string }
  | { readonly kind: "list"; readonly items: ReadonlyArray<RichListItem> }
  | {
      readonly kind: "table";
      readonly headers: ReadonlyArray<string>;
      readonly alignments: ReadonlyArray<TableAlignment>;
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    }
  | { readonly kind: "code"; readonly language: string; readonly code: string }
  | { readonly kind: "thematic_break" };

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\[[^\]\n]+\]\((?:https?|file):\/\/[^)\s]+\)|\[#([0-9]{1,8})\](?!\()|~~[^~\n]+~~|\*\*[^*\n]+\*\*|https?:\/\/[^\s<>]+|\*[^*\n]+\*)/g;

function parseFileLinkTarget(rawUrl: string): {
  readonly path: string;
  readonly line?: number;
  readonly endLine?: number;
} | null {
  if (!rawUrl.startsWith("file://")) return null;
  const hashIdx = rawUrl.indexOf("#");
  const baseUrl = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const fragment = hashIdx >= 0 ? rawUrl.slice(hashIdx + 1) : "";
  let filePath = baseUrl.replace(/^file:\/\/(?:localhost)?/i, "");
  try {
    filePath = decodeURIComponent(filePath);
  } catch {
    // Keep raw path if percent-decoding fails.
  }
  if (!filePath) return null;
  let line: number | undefined;
  let endLine: number | undefined;
  const lineMatch = /^L(\d+)(?:-L?(\d+))?$/i.exec(fragment);
  if (lineMatch) {
    line = Number.parseInt(lineMatch[1]!, 10);
    if (lineMatch[2]) endLine = Number.parseInt(lineMatch[2], 10);
  }
  return { path: filePath, ...(line !== undefined ? { line } : {}), ...(endLine !== undefined ? { endLine } : {}) };
}

function splitTrailingUrlPunctuation(rawUrl: string): readonly [string, string] {
  let url = rawUrl;
  let trailing = "";
  const punct = new Set([".", ",", ";", ":", "!", "?", "]", "}", ">"]);

  while (url.length > 0) {
    const last = url[url.length - 1]!;
    if (punct.has(last)) {
      trailing = last + trailing;
      url = url.slice(0, -1);
    } else if (last === ")") {
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < url.length; i++) {
        if (url[i] === "(") opens += 1;
        else if (url[i] === ")") closes += 1;
      }
      if (closes > opens) {
        trailing = last + trailing;
        url = url.slice(0, -1);
      } else {
        break;
      }
    } else {
      break;
    }
  }
  return [url, trailing];
}

/**
 * Parses inline Markdown spans including `` `code` ``, `**bold**`, `*italic*`,
 * `~~strikethrough~~`, `[label](https://...)`, bare `https://...` URLs, and
 * `[#123]` inline citation pills without inserting synthetic spaces or splitting
 * trailing punctuation onto separate flex children.
 */
export function parseRichInlineMarkdown(input: string): ReadonlyArray<RichInlineSpan> {
  if (!input) return [];

  const spans: RichInlineSpan[] = [];
  const tokenRe = new RegExp(INLINE_TOKEN_RE.source, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > lastIndex) {
      spans.push({ kind: "text", text: input.slice(lastIndex, match.index) });
    }

    const tok = match[0]!;
    const citeDigits = match[2];

    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      spans.push({ kind: "code", text: tok.slice(1, -1) });
    } else if (citeDigits !== undefined) {
      spans.push({ kind: "citation", id: citeDigits, label: `#${citeDigits}` });
    } else if (tok.startsWith("[")) {
      const linkMatch = /^\[([^\]\n]+)\]\(((?:https?|file):\/\/[^)\s]+)\)$/.exec(tok);
      if (linkMatch) {
        const label = linkMatch[1]!;
        const url = linkMatch[2]!;
        const fileTarget = parseFileLinkTarget(url);
        if (fileTarget) {
          spans.push({
            kind: "file_link",
            label,
            url,
            path: fileTarget.path,
            ...(fileTarget.line !== undefined ? { line: fileTarget.line } : {}),
            ...(fileTarget.endLine !== undefined ? { endLine: fileTarget.endLine } : {}),
          });
        } else {
          spans.push({ kind: "link", label, url });
        }
      } else {
        spans.push({ kind: "text", text: tok });
      }
    } else if (tok.startsWith("http://") || tok.startsWith("https://")) {
      const [cleanUrl, trailing] = splitTrailingUrlPunctuation(tok);
      if (cleanUrl.length > 0) {
        spans.push({ kind: "link", label: cleanUrl, url: cleanUrl });
      }
      if (trailing.length > 0) {
        spans.push({ kind: "text", text: trailing });
      }
    } else if (tok.startsWith("~~") && tok.endsWith("~~") && tok.length > 4) {
      spans.push({ kind: "strikethrough", text: tok.slice(2, -2) });
    } else if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      spans.push({ kind: "bold", text: tok.slice(2, -2) });
    } else if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      spans.push({ kind: "italic", text: tok.slice(1, -1) });
    } else {
      spans.push({ kind: "text", text: tok });
    }

    lastIndex = match.index + tok.length;
  }

  if (lastIndex < input.length) {
    spans.push({ kind: "text", text: input.slice(lastIndex) });
  }

  return spans;
}

/**
 * Concatenates parsed inline spans into their exact continuous attributed display text
 * (zero synthetic padding or spaces before punctuation).
 */
export function flattenRichInlinePlainText(spans: ReadonlyArray<RichInlineSpan>): string {
  let out = "";
  for (const span of spans) {
    if (span.kind === "link" || span.kind === "file_link" || span.kind === "citation") {
      out += span.label;
    } else {
      out += span.text;
    }
  }
  return out;
}

/**
 * Builds a single continuous attributed inline model (`plainText` + exact `[start, end)`
 * style runs), mirroring the native `NSAttributedString` / `SpannableStringBuilder` layout.
 */
export function buildAttributedInlineModel(input: string): AttributedInlineModel {
  const spans = parseRichInlineMarkdown(input);
  const runs: AttributedInlineRun[] = [];
  let plainText = "";

  for (const span of spans) {
    const start = plainText.length;
    if (span.kind === "link" || span.kind === "file_link") {
      plainText += span.label;
      runs.push({
        kind: span.kind,
        start,
        end: plainText.length,
        text: span.label,
        url: span.url,
      });
    } else if (span.kind === "citation") {
      plainText += span.label;
      runs.push({
        kind: "citation",
        start,
        end: plainText.length,
        text: span.label,
        citationId: span.id,
      });
    } else {
      plainText += span.text;
      runs.push({
        kind: span.kind,
        start,
        end: plainText.length,
        text: span.text,
      });
    }
  }

  return { plainText, runs };
}

/**
 * Splits a single GFM table row into trimmed cells, preserving escaped `\|` pipes
 * and pipes inside inline `` `code` `` spans.
 */
export function splitGfmTableRow(line: string): ReadonlyArray<string> {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = "";
  let inCode = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "\\" && trimmed[i + 1] === "|") {
      cur += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const GFM_TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;

function parseGfmTableSeparator(line: string): ReadonlyArray<TableAlignment> | null {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return null;
  if (!trimmed.includes("|") && !GFM_TABLE_SEP_CELL_RE.test(trimmed)) return null;

  const cells = splitGfmTableRow(trimmed);
  if (cells.length === 0) return null;

  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    const clean = cell.replace(/\s+/g, "");
    if (!GFM_TABLE_SEP_CELL_RE.test(clean)) return null;
    const left = clean.startsWith(":");
    const right = clean.endsWith(":");
    if (left && right) alignments.push("center");
    else if (right) alignments.push("right");
    else alignments.push("left");
  }
  return alignments;
}

function isGfmTableStart(headerLine: string, separatorLine: string | undefined): boolean {
  if (!separatorLine) return false;
  if (!headerLine.includes("|")) return false;
  const sep = parseGfmTableSeparator(separatorLine);
  if (!sep || sep.length === 0) return false;
  const headerCells = splitGfmTableRow(headerLine);
  return headerCells.length >= 1 && headerCells.some((c) => c.length > 0);
}

const LIST_ITEM_RE = /^([ \t]*)(?:([-*•])|(\d+[.)]))\s+(.+)$/;
const THEMATIC_BREAK_RE = /^(?:---+|\*\*\*+|___+)$/;

function computeIndentDepth(indent: string): number {
  let spaces = 0;
  for (let i = 0; i < indent.length; i++) {
    spaces += indent[i] === "\t" ? 2 : 1;
  }
  return Math.min(4, Math.floor(spaces / 2));
}

/**
 * Full block-level rich Markdown parser supporting:
 * - Headings (`#`, `##`, `###`, standalone `**Bold Heading**`)
 * - Paragraphs
 * - GFM Tables (header, column alignment `:---` / `:---:` / `---:`, escaped pipes)
 * - Blockquotes (`> ...`)
 * - Nested bullet & numbered lists (indented `depth: 0..4`)
 * - Fenced code blocks
 * - Thematic breaks (`---`, `***`, `___`)
 */
export function parseRichMarkdownBlocks(raw: string): ReadonlyArray<RichMarkdownBlock> {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  const blocks: RichMarkdownBlock[] = [];
  const lines = text.split("\n");
  let i = 0;

  let paragraphBuf: string[] = [];
  let listBuf: RichListItem[] = [];
  let quoteBuf: string[] = [];

  const flushParagraph = () => {
    if (paragraphBuf.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraphBuf.join("\n").trim() });
      paragraphBuf = [];
    }
  };

  const flushList = () => {
    if (listBuf.length > 0) {
      blocks.push({ kind: "list", items: [...listBuf] });
      listBuf = [];
    }
  };

  const flushQuote = () => {
    if (quoteBuf.length > 0) {
      blocks.push({
        kind: "blockquote",
        lines: [...quoteBuf],
        text: quoteBuf.join("\n").trim(),
      });
      quoteBuf = [];
    }
  };

  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    // 1. Fenced code block
    if (trimmed.startsWith("```")) {
      flushAll();
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      const code = codeLines.join("\n").trimEnd();
      if (code.length > 0) {
        blocks.push({ kind: "code", language: language || "code", code });
      }
      continue;
    }

    // 2. Blank line
    if (trimmed.length === 0) {
      flushAll();
      i += 1;
      continue;
    }

    // 3. GFM Table (header + separator + 0..N rows)
    if (isGfmTableStart(line, lines[i + 1])) {
      flushAll();
      const rawHeaders = splitGfmTableRow(line);
      const sepAlignments = parseGfmTableSeparator(lines[i + 1]!) ?? [];
      const colCount = Math.max(rawHeaders.length, sepAlignments.length);
      const headers = Array.from({ length: colCount }, (_, idx) => rawHeaders[idx] ?? "");
      const alignments: TableAlignment[] = Array.from(
        { length: colCount },
        (_, idx) => sepAlignments[idx] ?? "left",
      );
      i += 2;

      const rows: Array<ReadonlyArray<string>> = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        const rowTrimmed = rowLine.trim();
        if (rowTrimmed.length === 0 || !rowTrimmed.includes("|")) break;
        if (rowTrimmed.startsWith("```") || rowTrimmed.startsWith(">")) break;
        const rawCells = splitGfmTableRow(rowLine);
        rows.push(Array.from({ length: colCount }, (_, idx) => rawCells[idx] ?? ""));
        i += 1;
      }

      blocks.push({ kind: "table", headers, alignments, rows });
      continue;
    }

    // 4. Blockquote (`> ...`)
    if (trimmed.startsWith(">")) {
      flushParagraph();
      flushList();
      const content = trimmed.replace(/^>+\s?/, "");
      quoteBuf.push(content);
      i += 1;
      continue;
    }
    flushQuote();

    // 5. Thematic break (`---`, `***`, `___`)
    if (THEMATIC_BREAK_RE.test(trimmed)) {
      flushAll();
      blocks.push({ kind: "thematic_break" });
      i += 1;
      continue;
    }

    // 6. ATX Heading (`#`, `##`, `###`, `####`)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushAll();
      const level = Math.min(3, headingMatch[1]!.length) as 1 | 2 | 3;
      blocks.push({
        kind: "heading",
        level,
        text: headingMatch[2]!.replace(/\*\*/g, "").trim(),
      });
      i += 1;
      continue;
    }

    // 7. Standalone `**Bold Heading**`
    const boldHeadingMatch = /^\*\*([^*\n]{2,90})\*\*:?$/.exec(trimmed);
    if (boldHeadingMatch) {
      flushAll();
      blocks.push({ kind: "heading", level: 3, text: boldHeadingMatch[1]!.trim() });
      i += 1;
      continue;
    }

    // 8. Nested bullet or numbered list item
    const listMatch = LIST_ITEM_RE.exec(line);
    if (listMatch) {
      flushParagraph();
      const indent = listMatch[1] ?? "";
      const orderedMarker = listMatch[3];
      const itemText = listMatch[4]!.trim();
      const ordered = orderedMarker !== undefined;
      listBuf.push({
        depth: computeIndentDepth(indent),
        ordered,
        marker: ordered ? (orderedMarker!.endsWith(".") ? orderedMarker! : `${orderedMarker!.slice(0, -1)}.`) : "•",
        text: itemText,
      });
      i += 1;
      continue;
    }

    flushList();
    paragraphBuf.push(line);
    i += 1;
  }

  flushAll();
  return blocks;
}

/**
 * Fast detector for whether a text payload passed to `<RichText />` contains block-level
 * rich Markdown structures (GFM tables, blockquotes, thematic breaks, or multi-line lists)
 * that should be rendered via `<RichMarkdownDocument />`.
 */
export function hasRichBlockSyntax(input: string): boolean {
  if (!input) return false;
  const trimmed = input.trim();
  if (trimmed.startsWith(">")) return true;
  if (!trimmed.includes("\n")) return false;
  const lines = trimmed.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const t = line.trim();
    if (t.startsWith(">") || t.startsWith("```") || THEMATIC_BREAK_RE.test(t)) return true;
    if (isGfmTableStart(line, lines[i + 1])) return true;
    if (LIST_ITEM_RE.test(line)) return true;
  }
  return false;
}
