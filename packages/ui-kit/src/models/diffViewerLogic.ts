import {
  deltaE2000,
  fromCss,
  wcagContrast,
  type LchColor,
} from "@openagentsinc/design-tokens";

export type ParsedDiffLineKind = "add" | "del" | "context" | "hunk" | "moved";

export interface DiffInlineSegment {
  readonly text: string;
  readonly changed: boolean;
}

export type FindMatchKind = "none" | "passive" | "active";

export interface DiffRenderedSegment {
  readonly text: string;
  readonly changed: boolean;
  readonly matchKind: FindMatchKind;
  readonly matchIndex?: number | undefined;
}

export interface ParsedDiffLine {
  readonly index: number;
  readonly kind: ParsedDiffLineKind;
  readonly text: string;
  readonly oldLine?: number | undefined;
  readonly newLine?: number | undefined;
  readonly inlineSegments?: readonly DiffInlineSegment[] | undefined;
}

export interface ParsedDiffDocument {
  readonly lines: readonly ParsedDiffLine[];
  readonly additions: number;
  readonly deletions: number;
  readonly hunks: number;
  readonly movedCount: number;
}

export interface SplitDiffCell {
  readonly kind: ParsedDiffLineKind | "blank";
  readonly text: string;
  readonly lineNumber?: number | undefined;
  readonly inlineSegments?: readonly DiffInlineSegment[] | undefined;
}

export type SplitDiffRow =
  | {
      readonly kind: "hunk";
      readonly index: number;
      readonly text: string;
    }
  | {
      readonly kind: "pair";
      readonly index: number;
      readonly left: SplitDiffCell;
      readonly right: SplitDiffCell;
    };

export interface ParseDiffOptions {
  readonly inlineWordDiff?: boolean | undefined;
  readonly detectMovedLines?: boolean | undefined;
}

export interface FindMatchGuardInput {
  readonly editorBg: string | LchColor;
  readonly matchBg: string | LchColor;
  readonly matchInk: string | LchColor;
  readonly activeMatchBg: string | LchColor;
  readonly activeMatchInk: string | LchColor;
}

export interface FindMatchGuardReport {
  readonly passiveWcag: number;
  readonly activeWcag: number;
  readonly passiveDeltaE: number;
  readonly activeDeltaE: number;
  readonly activeVsPassiveDeltaE: number;
  readonly passesWcag: boolean;
  readonly passesDeltaE: boolean;
  readonly needsInsetBorder: boolean;
}

export const MIN_FIND_MATCH_WCAG = 4.5;
export const MIN_FIND_MATCH_DELTA_E = 10;

const WORD_TOKEN_RE = /[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g;
const MAX_LCS_TOKENS = 160;

/**
 * Computes inline word-diff highlight block padding in pixels:
 * `max(0, round((lineHeight - fontSize) / 2 - 2))`
 */
export function computeInlineHighlightPaddingBlockPx(
  lineHeightPx: number,
  fontSizePx: number,
): number {
  if (!Number.isFinite(lineHeightPx) || !Number.isFinite(fontSizePx)) {
    return 0;
  }
  return Math.max(0, Math.round((lineHeightPx - fontSizePx) / 2 - 2));
}

export function formatInlineHighlightPaddingBlock(
  lineHeightPx: number,
  fontSizePx: number,
): string {
  return `${computeInlineHighlightPaddingBlockPx(lineHeightPx, fontSizePx)}px`;
}

function tokenizeWords(text: string): string[] {
  if (!text) return [];
  return text.match(WORD_TOKEN_RE) ?? [text];
}

function coalesceSegments(segments: readonly DiffInlineSegment[]): readonly DiffInlineSegment[] {
  const merged: DiffInlineSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === seg.changed) {
      merged[merged.length - 1] = {
        text: prev.text + seg.text,
        changed: prev.changed,
      };
    } else {
      merged.push(seg);
    }
  }
  return merged;
}

/**
 * Word-level inline diff tokenizer between a removed line (`oldText`) and
 * added line (`newText`). Uses token LCS with a safe linear prefix/suffix
 * fallback for very long lines so runtime stays bounded.
 */
export function tokenizeInlineWordDiff(
  oldText: string,
  newText: string,
): {
  readonly oldSegments: readonly DiffInlineSegment[];
  readonly newSegments: readonly DiffInlineSegment[];
} {
  if (oldText === newText) {
    return {
      oldSegments: oldText ? [{ text: oldText, changed: false }] : [],
      newSegments: newText ? [{ text: newText, changed: false }] : [],
    };
  }

  const oldTokens = tokenizeWords(oldText);
  const newTokens = tokenizeWords(newText);

  if (oldTokens.length === 0) {
    return {
      oldSegments: [],
      newSegments: newText ? [{ text: newText, changed: true }] : [],
    };
  }
  if (newTokens.length === 0) {
    return {
      oldSegments: oldText ? [{ text: oldText, changed: true }] : [],
      newSegments: [],
    };
  }

  // Strip common prefix and suffix tokens to minimize DP matrix size
  let prefix = 0;
  const minLen = Math.min(oldTokens.length, newTokens.length);
  while (prefix < minLen && oldTokens[prefix] === newTokens[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldTokens[oldTokens.length - 1 - suffix] === newTokens[newTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMid = oldTokens.slice(prefix, oldTokens.length - suffix);
  const newMid = newTokens.slice(prefix, newTokens.length - suffix);

  const oldSegs: DiffInlineSegment[] = [];
  const newSegs: DiffInlineSegment[] = [];

  if (prefix > 0) {
    const commonPrefix = oldTokens.slice(0, prefix).join("");
    oldSegs.push({ text: commonPrefix, changed: false });
    newSegs.push({ text: commonPrefix, changed: false });
  }

  if (oldMid.length > MAX_LCS_TOKENS || newMid.length > MAX_LCS_TOKENS) {
    if (oldMid.length > 0) {
      oldSegs.push({ text: oldMid.join(""), changed: true });
    }
    if (newMid.length > 0) {
      newSegs.push({ text: newMid.join(""), changed: true });
    }
  } else if (oldMid.length > 0 || newMid.length > 0) {
    const m = oldMid.length;
    const n = newMid.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () =>
      new Array<number>(n + 1).fill(0),
    );

    for (let i = m - 1; i >= 0; i -= 1) {
      const row = dp[i]!;
      const nextRow = dp[i + 1]!;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (oldMid[i] === newMid[j]) {
          row[j] = nextRow[j + 1]! + 1;
        } else {
          row[j] = Math.max(nextRow[j]!, row[j + 1]!);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldMid[i] === newMid[j]) {
        oldSegs.push({ text: oldMid[i]!, changed: false });
        newSegs.push({ text: newMid[j]!, changed: false });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        oldSegs.push({ text: oldMid[i]!, changed: true });
        i += 1;
      } else {
        newSegs.push({ text: newMid[j]!, changed: true });
        j += 1;
      }
    }
    while (i < m) {
      oldSegs.push({ text: oldMid[i]!, changed: true });
      i += 1;
    }
    while (j < n) {
      newSegs.push({ text: newMid[j]!, changed: true });
      j += 1;
    }
  }

  if (suffix > 0) {
    const commonSuffix = oldTokens.slice(oldTokens.length - suffix).join("");
    oldSegs.push({ text: commonSuffix, changed: false });
    newSegs.push({ text: commonSuffix, changed: false });
  }

  return {
    oldSegments: coalesceSegments(oldSegs),
    newSegments: coalesceSegments(newSegs),
  };
}

/**
 * Parses raw unified diff text into structured lines, optional word-level
 * inline diff segments for paired `del`/`add` blocks, and summary counters.
 */
export function parseDiffDocument(
  rawDiff: string,
  options: ParseDiffOptions = {},
): ParsedDiffDocument {
  const inlineWordDiff = options.inlineWordDiff ?? true;
  const detectMovedLines = options.detectMovedLines ?? false;
  const normalized = rawDiff.replace(/\r\n/g, "\n").trimEnd();
  if (!normalized) {
    return { lines: [], additions: 0, deletions: 0, hunks: 0, movedCount: 0 };
  }

  const rawLines = normalized.split("\n");
  const parsed: ParsedDiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;
  let hunks = 0;

  for (const line of rawLines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode ") ||
      line.startsWith("deleted file mode ") ||
      line.startsWith("similarity index ") ||
      line.startsWith("rename from ") ||
      line.startsWith("rename to ")
    ) {
      continue;
    }

    if (line.startsWith("@@")) {
      const match = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      if (match) {
        oldLine = Number.parseInt(match[1]!, 10);
        newLine = Number.parseInt(match[2]!, 10);
      }
      parsed.push({ index: parsed.length, kind: "hunk", text: line });
      hunks += 1;
      continue;
    }

    if (line.startsWith("\\ No newline")) {
      continue;
    }

    if (line.startsWith("+")) {
      parsed.push({
        index: parsed.length,
        kind: "add",
        newLine,
        text: line.slice(1),
      });
      newLine += 1;
      additions += 1;
      continue;
    }

    if (line.startsWith("-")) {
      parsed.push({
        index: parsed.length,
        kind: "del",
        oldLine,
        text: line.slice(1),
      });
      oldLine += 1;
      deletions += 1;
      continue;
    }

    const text = line.startsWith(" ") ? line.slice(1) : line;
    parsed.push({
      index: parsed.length,
      kind: "context",
      oldLine,
      newLine,
      text,
    });
    oldLine += 1;
    newLine += 1;
  }

  // Optional moved-line detection: identical trimmed non-trivial lines removed and added elsewhere
  let movedCount = 0;
  if (detectMovedLines) {
    const delTextBuckets = new Map<string, number[]>();
    for (let i = 0; i < parsed.length; i += 1) {
      const entry = parsed[i]!;
      if (entry.kind === "del") {
        const key = entry.text.trim();
        if (key.length >= 4) {
          const list = delTextBuckets.get(key) ?? [];
          list.push(i);
          delTextBuckets.set(key, list);
        }
      }
    }
    for (let i = 0; i < parsed.length; i += 1) {
      const entry = parsed[i]!;
      if (entry.kind !== "add") continue;
      const key = entry.text.trim();
      const bucket = delTextBuckets.get(key);
      if (bucket && bucket.length > 0) {
        const delIdx = bucket.shift()!;
        // Only classify as moved when separated from the original deletion
        if (Math.abs(i - delIdx) > 1) {
          parsed[delIdx] = { ...parsed[delIdx]!, kind: "moved" };
          parsed[i] = { ...entry, kind: "moved" };
          movedCount += 1;
        }
      }
    }
  }

  // Pair contiguous `del` + `add` runs to compute inline word-diff segments
  if (inlineWordDiff) {
    let i = 0;
    while (i < parsed.length) {
      if (parsed[i]!.kind !== "del") {
        i += 1;
        continue;
      }
      const delStart = i;
      while (i < parsed.length && parsed[i]!.kind === "del") {
        i += 1;
      }
      const delEnd = i;
      const addStart = i;
      while (i < parsed.length && parsed[i]!.kind === "add") {
        i += 1;
      }
      const addEnd = i;
      const pairCount = Math.min(delEnd - delStart, addEnd - addStart);
      for (let k = 0; k < pairCount; k += 1) {
        const delLine = parsed[delStart + k]!;
        const addLine = parsed[addStart + k]!;
        const { oldSegments, newSegments } = tokenizeInlineWordDiff(
          delLine.text,
          addLine.text,
        );
        parsed[delStart + k] = { ...delLine, inlineSegments: oldSegments };
        parsed[addStart + k] = { ...addLine, inlineSegments: newSegments };
      }
    }
  }

  return {
    lines: parsed,
    additions,
    deletions,
    hunks,
    movedCount,
  };
}

/**
 * Converts parsed unified diff lines into side-by-side split rows, pairing
 * adjacent deletion/addition runs and filling uneven sides with blank cells.
 */
export function buildSplitDiffRows(
  lines: readonly ParsedDiffLine[],
): readonly SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === "hunk") {
      rows.push({ kind: "hunk", index: rows.length, text: line.text });
      i += 1;
      continue;
    }

    if (line.kind === "context" || line.kind === "moved") {
      rows.push({
        kind: "pair",
        index: rows.length,
        left: {
          kind: line.kind,
          text: line.text,
          lineNumber: line.oldLine,
          inlineSegments: line.inlineSegments,
        },
        right: {
          kind: line.kind,
          text: line.text,
          lineNumber: line.newLine,
          inlineSegments: line.inlineSegments,
        },
      });
      i += 1;
      continue;
    }

    const delRun: ParsedDiffLine[] = [];
    const addRun: ParsedDiffLine[] = [];
    while (i < lines.length && lines[i]!.kind === "del") {
      delRun.push(lines[i]!);
      i += 1;
    }
    while (i < lines.length && lines[i]!.kind === "add") {
      addRun.push(lines[i]!);
      i += 1;
    }

    const maxRun = Math.max(delRun.length, addRun.length);
    for (let k = 0; k < maxRun; k += 1) {
      const leftLine = delRun[k];
      const rightLine = addRun[k];
      rows.push({
        kind: "pair",
        index: rows.length,
        left: leftLine
          ? {
              kind: leftLine.kind,
              text: leftLine.text,
              lineNumber: leftLine.oldLine,
              inlineSegments: leftLine.inlineSegments,
            }
          : { kind: "blank", text: "" },
        right: rightLine
          ? {
              kind: rightLine.kind,
              text: rightLine.text,
              lineNumber: rightLine.newLine,
              inlineSegments: rightLine.inlineSegments,
            }
          : { kind: "blank", text: "" },
      });
    }
  }

  return rows;
}

/**
 * Overlays case-insensitive find-query matches onto a line's inline diff
 * segments while incrementing a shared global match counter so active match
 * indexing stays exact across all lines.
 */
export function applyFindMatchesToSegments(
  segments: readonly DiffInlineSegment[],
  query: string,
  activeMatchIndex: number,
  counter: { count: number },
): readonly DiffRenderedSegment[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return segments.map((seg) => ({
      text: seg.text,
      changed: seg.changed,
      matchKind: "none",
    }));
  }

  const fullText = segments.map((seg) => seg.text).join("");
  const lowerFull = fullText.toLowerCase();
  const matchSpans: Array<{ readonly start: number; readonly end: number; readonly matchIndex: number }> = [];

  let searchFrom = 0;
  while (searchFrom <= lowerFull.length - needle.length) {
    const foundAt = lowerFull.indexOf(needle, searchFrom);
    if (foundAt === -1) break;
    const matchIndex = counter.count;
    counter.count += 1;
    matchSpans.push({
      start: foundAt,
      end: foundAt + needle.length,
      matchIndex,
    });
    searchFrom = foundAt + needle.length;
  }

  if (matchSpans.length === 0) {
    return segments.map((seg) => ({
      text: seg.text,
      changed: seg.changed,
      matchKind: "none",
    }));
  }

  const out: DiffRenderedSegment[] = [];
  let charOffset = 0;
  let spanIdx = 0;

  for (const seg of segments) {
    const segStart = charOffset;
    const segEnd = charOffset + seg.text.length;
    let cursor = segStart;

    while (spanIdx < matchSpans.length && matchSpans[spanIdx]!.end <= segStart) {
      spanIdx += 1;
    }

    let localSpanIdx = spanIdx;
    while (localSpanIdx < matchSpans.length && matchSpans[localSpanIdx]!.start < segEnd) {
      const span = matchSpans[localSpanIdx]!;
      if (span.start > cursor) {
        out.push({
          text: fullText.slice(cursor, span.start),
          changed: seg.changed,
          matchKind: "none",
        });
      }
      const sliceStart = Math.max(cursor, span.start);
      const sliceEnd = Math.min(segEnd, span.end);
      if (sliceEnd > sliceStart) {
        out.push({
          text: fullText.slice(sliceStart, sliceEnd),
          changed: seg.changed,
          matchKind: span.matchIndex === activeMatchIndex ? "active" : "passive",
          matchIndex: span.matchIndex,
        });
      }
      cursor = sliceEnd;
      if (span.end <= segEnd) {
        localSpanIdx += 1;
      } else {
        break;
      }
    }

    if (cursor < segEnd) {
      out.push({
        text: fullText.slice(cursor, segEnd),
        changed: seg.changed,
        matchKind: "none",
      });
    }
    charOffset = segEnd;
  }

  return out;
}

function toLch(input: string | LchColor): LchColor {
  return typeof input === "string" ? fromCss(input) : input;
}

/**
 * Evaluates the find-match dual guard:
 *   1. `wcagContrast(matchInk, matchBg) >= 4.5` (for passive & active matches)
 *   2. `deltaE2000(matchBg, editorBg) >= 10`
 *   3. Sets `needsInsetBorder = true` whenever `deltaE2000(activeMatchBg, matchBg) < 10`
 *      or either match lacks `>= 10` perceptual separation from `editorBg`.
 */
export function evaluateFindMatchGuard(
  input: FindMatchGuardInput,
): FindMatchGuardReport {
  const editorBg = toLch(input.editorBg);
  const matchBg = toLch(input.matchBg);
  const matchInk = toLch(input.matchInk);
  const activeMatchBg = toLch(input.activeMatchBg);
  const activeMatchInk = toLch(input.activeMatchInk);

  const passiveWcag = wcagContrast(matchInk, matchBg);
  const activeWcag = wcagContrast(activeMatchInk, activeMatchBg);
  const passiveDeltaE = deltaE2000(matchBg, editorBg);
  const activeDeltaE = deltaE2000(activeMatchBg, editorBg);
  const activeVsPassiveDeltaE = deltaE2000(activeMatchBg, matchBg);

  const passesWcag =
    passiveWcag >= MIN_FIND_MATCH_WCAG && activeWcag >= MIN_FIND_MATCH_WCAG;
  const passesDeltaE =
    passiveDeltaE >= MIN_FIND_MATCH_DELTA_E &&
    activeDeltaE >= MIN_FIND_MATCH_DELTA_E;
  const needsInsetBorder =
    activeVsPassiveDeltaE < MIN_FIND_MATCH_DELTA_E || !passesDeltaE;

  return {
    passiveWcag,
    activeWcag,
    passiveDeltaE,
    activeDeltaE,
    activeVsPassiveDeltaE,
    passesWcag,
    passesDeltaE,
    needsInsetBorder,
  };
}
