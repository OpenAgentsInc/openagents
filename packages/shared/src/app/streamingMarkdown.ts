import remend, { type RemendOptions } from "remend";
import { splitGfmTableRow } from "./richMarkdown.ts";

const STREAMING_REMEND_OPTIONS: RemendOptions = {
  linkMode: "text-only",
  pendingInlineMarkers: true,
  katex: false,
  inlineKatex: false,
};

const FENCE_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const PARTIAL_FENCE_OPEN_RE = /^[ \t]{0,3}`{1,3}[a-zA-Z0-9_+-]*$/;
const PARTIAL_FENCE_CLOSE_RE = /^[ \t]{0,3}`{1,2}[ \t]*$/;
const BARE_HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]*$/;
const BARE_LIST_OR_QUOTE_RE = /^[ \t]{0,3}(?:>+[ \t]*|[-*+][ \t]+|\d+[.)][ \t]*)$/;
const BARE_RULE_OR_DASH_RE = /^[ \t]{0,3}(?:-{1,2}|\*{1,2}|_{1,2})[ \t]*$/;
const BARE_PIPE_LINE_RE = /^[ \t]*\|+[ \t]*$/;
const PARTIAL_TABLE_SEP_RE = /^[ \t]*\|?[ \t:|-]+$/;
const FULL_TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;

function isInsideUnclosedCodeFence(lines: readonly string[]): boolean {
  let openMarker: string | null = null;
  for (const line of lines) {
    const match = FENCE_LINE_RE.exec(line);
    if (!match) continue;
    const fence = match[1]!;
    if (openMarker === null) {
      openMarker = fence;
    } else if (fence[0] === openMarker[0] && fence.length >= openMarker.length) {
      const rest = line.slice(match[0].length).trim();
      if (rest.length === 0) {
        openMarker = null;
      }
    }
  }
  return openMarker !== null;
}

function isCompleteTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  if (!trimmed.includes("|") && !FULL_TABLE_SEP_CELL_RE.test(trimmed)) return false;
  const cells = splitGfmTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((cell) => FULL_TABLE_SEP_CELL_RE.test(cell.replace(/\s+/g, "")));
}

function isPartialTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return false;
  if (!PARTIAL_TABLE_SEP_RE.test(trimmed)) return false;
  return trimmed.includes("|") || trimmed.includes("-");
}

function makeSyntheticSeparator(colCount: number): string {
  const cols = Math.max(1, colCount);
  return `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
}

/**
 * Counts meaningful cells in a streaming GFM header row.
 * Ignores an empty trailing cell after a just-typed `|` (e.g., `| File | ` → 1 cell).
 */
function countHeaderCells(headerLine: string): number {
  const cells = splitGfmTableRow(headerLine);
  let count = cells.length;
  while (count > 1 && cells[count - 1] === "") {
    count -= 1;
  }
  return Math.max(1, count);
}

/**
 * Heals incomplete trailing GFM tables during streaming so raw `| Col |` header
 * rows and partial `|---|---` separator lines NEVER render as plain paragraph text.
 *
 * - Single streaming header row (`| File | Purpose`) → synthesizes `| --- | --- |`
 *   so it renders immediately inside a real `<table>`.
 * - Header + partial separator (`| File | Purpose |\n|---`) → completes the
 *   separator line cleanly so dashes/pipes never flash.
 * - Active table + bare trailing `|` → trims the empty row starter until cell text arrives.
 * - Active table + partial body row (`| README | **doc`) → heals inline syntax
 *   inside the trailing cell via `remend`.
 */
function healTrailingTable(lines: string[]): string[] {
  if (lines.length === 0) return lines;

  // Allow a single trailing newline right after a table header or row
  // (e.g. `"| File | Purpose |\n"` before the separator line starts streaming).
  let lastNonEmpty = lines.length - 1;
  let trailingBlankCount = 0;
  while (lastNonEmpty >= 0 && (lines[lastNonEmpty] ?? "").trim().length === 0) {
    lastNonEmpty -= 1;
    trailingBlankCount += 1;
  }
  if (lastNonEmpty < 0 || trailingBlankCount > 1) return lines;

  // Locate the start of the last non-blank contiguous block.
  let blockStart = lastNonEmpty;
  while (blockStart > 0 && (lines[blockStart - 1] ?? "").trim().length > 0) {
    blockStart -= 1;
  }

  const block = lines.slice(blockStart, lastNonEmpty + 1);
  if (block.length === 0) return lines;

  const firstLine = block[0] ?? "";
  const firstTrimmed = firstLine.trim();

  // Case A: Single-line streaming table header (must start with `|`, e.g. `| File` or `| File | Purpose |`).
  if (block.length === 1) {
    if (BARE_PIPE_LINE_RE.test(firstTrimmed)) {
      return lines.slice(0, blockStart);
    }
    if (firstTrimmed.startsWith("|")) {
      const cells = splitGfmTableRow(firstLine);
      if (cells.some((c) => c.length > 0)) {
        const healedHeader = healTableRowInlineCells(firstLine);
        const colCount = countHeaderCells(healedHeader);
        return [
          ...lines.slice(0, blockStart),
          healedHeader,
          makeSyntheticSeparator(colCount),
        ];
      }
      return lines.slice(0, blockStart);
    }
    return lines;
  }

  // Case B: Two-line block where line 0 looks like a table header and line 1 is
  // a streaming/partial GFM separator (`|`, `|-`, `|---`, `| --- | :--`).
  const secondLine = block[1] ?? "";
  const headerHasPipe = firstTrimmed.includes("|");
  if (block.length === 2 && headerHasPipe) {
    if (isCompleteTableSeparatorLine(secondLine)) {
      return lines;
    }
    if (isPartialTableSeparatorLine(secondLine)) {
      const colCount = Math.max(
        countHeaderCells(firstLine),
        splitGfmTableRow(secondLine).filter((c) => c.length > 0).length,
      );
      return [
        ...lines.slice(0, blockStart),
        healTableRowInlineCells(firstLine),
        makeSyntheticSeparator(colCount),
      ];
    }
  }

  // Case C: Multi-line table already established (`block[0]` header + `block[1]` separator).
  if (headerHasPipe && (isCompleteTableSeparatorLine(secondLine) || isPartialTableSeparatorLine(secondLine))) {
    const outBlock = [...block];
    if (!isCompleteTableSeparatorLine(secondLine)) {
      const colCount = Math.max(
        countHeaderCells(firstLine),
        splitGfmTableRow(secondLine).filter((c) => c.length > 0).length,
      );
      outBlock[1] = makeSyntheticSeparator(colCount);
    }

    const lastIdx = outBlock.length - 1;
    const lastRow = outBlock[lastIdx] ?? "";
    if (lastIdx >= 2) {
      if (BARE_PIPE_LINE_RE.test(lastRow.trim())) {
        // Hold a lone `|` starting the next row until its first cell text arrives.
        outBlock.pop();
      } else if (lastRow.includes("|")) {
        outBlock[lastIdx] = healTableRowInlineCells(lastRow);
      }
    }
    return [...lines.slice(0, blockStart), ...outBlock];
  }

  return lines;
}

/**
 * Heals incomplete inline Markdown (`**bold`, `` `code ``, `[label](url`) inside
 * the trailing cell of a streaming GFM table row without breaking pipe delimiters.
 */
function healTableRowInlineCells(rowLine: string): string {
  const trimmed = rowLine.trim();
  const hasLeadingPipe = trimmed.startsWith("|");
  const hasTrailingPipe = trimmed.endsWith("|") && !trimmed.endsWith("\\|");
  const cells = splitGfmTableRow(rowLine);
  if (cells.length === 0) return rowLine;

  const healedCells = cells.map((cell, idx) => {
    if (idx !== cells.length - 1 || cell.length === 0) return cell;
    return remend(cell, STREAMING_REMEND_OPTIONS);
  });

  const body = healedCells.join(" | ");
  if (hasLeadingPipe || hasTrailingPipe) {
    return `| ${body} |`;
  }
  return body;
}

/**
 * Self-healing streaming Markdown preprocessor built on `remend`
 * plus streaming GFM table synthesis and incomplete
 * block-opener holdback.
 *
 * Ensures raw Markdown syntax (`| Col |`, `|---|---|`, `###`, ```` ``` ````,
 * `**`, `` ` ``, `[label](url`) never flashes during live streaming.
 * Never run on completed messages.
 */
export function healStreamingMarkdown(raw: string): string {
  if (!raw) return raw;

  const normalized = raw.replace(/\r\n/g, "\n");
  let lines = normalized.split("\n");
  const lastLine = lines[lines.length - 1] ?? "";
  const prevLines = lines.slice(0, -1);

  // 1. Inside an unclosed fenced code block that already started on an earlier line:
  //    only strip a partial closing `` ` `` / `` `` `` line at the bottom.
  if (isInsideUnclosedCodeFence(prevLines)) {
    if (PARTIAL_FENCE_CLOSE_RE.test(lastLine)) {
      lines = prevLines;
    }
    return lines.join("\n");
  }

  // 2. Hold incomplete block-opener prefixes on the active trailing line so
  //    bare `###`, ```` ```ts ````, `---`, `>`, `- `, `1. `, or `|` never flash raw.
  if (
    PARTIAL_FENCE_OPEN_RE.test(lastLine) ||
    BARE_HEADING_RE.test(lastLine) ||
    BARE_LIST_OR_QUOTE_RE.test(lastLine) ||
    BARE_RULE_OR_DASH_RE.test(lastLine)
  ) {
    lines = prevLines;
  }

  // 3. Heal any trailing streaming GFM table (header, partial separator, or partial body row).
  const beforeTableLen = lines.length;
  lines = healTrailingTable(lines);
  const tableWasHealed =
    lines.length !== beforeTableLen ||
    (lines.length >= 2 &&
      (lines[lines.length - 1] ?? "").trim().startsWith("|") &&
      (isCompleteTableSeparatorLine(lines[lines.length - 1] ?? "") ||
        lines.some((l) => isCompleteTableSeparatorLine(l))));

  const rejoined = lines.join("\n");
  if (!rejoined.trim()) return "";

  // If the trailing block is a healed GFM table, inline cells were already healed
  // per-cell by `remend` above so avoid running `remend` across the synthetic separator.
  if (tableWasHealed && (lines[lines.length - 1] ?? "").trim().startsWith("|")) {
    return rejoined;
  }

  // 4. Heal all remaining inline Markdown via Vercel's `remend`.
  return remend(rejoined, STREAMING_REMEND_OPTIONS);
}
