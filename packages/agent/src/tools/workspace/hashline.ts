/**
 * Hashline content-anchored line identifiers (`<line>#<2-char-hash> | <content>`) and
 * atomic bottom-up multi-hunk range edits (`replace`, `insert_after`, `delete`).
 *
 * Design invariants (`#14886` / `OMP-03`):
 * - Deterministic 2-char Crockford base32 (`0-9a-hjkmnp-tv-z`, 1,024 buckets) FNV-1a hash
 *   over trimmed, typography-normalized line content so trailing/leading whitespace jitter
 *   never invalidates anchors and confusable glyphs (`i`/`l`/`o`/`u`) are avoided.
 * - Dynamic line-number width (`String(endLine).length`) keeps `read` overhead `< 3%`.
 * - Anchor validation checks exact `line` first, searches a `±10`-line local window for a
 *   unique relocated match when earlier edits shifted offsets, and otherwise fails closed
 *   returning the exact refreshed `±6`-line hashline slice around the target line.
 * - Multi-hunk `edits[]` validate all spans upfront, reject overlapping mutations, and apply
 *   strictly bottom-up while preserving dominant CRLF/LF line endings.
 */

export const CROCKFORD_BASE32_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"
export const HASHLINE_SEARCH_RADIUS = 10
export const HASHLINE_ERROR_WINDOW_RADIUS = 6
const HASHLINE_MAX_WINDOW_LINE_CHARS = 240

export type HashlineEditOp = "replace" | "insert_after" | "delete"

export interface HashlineEditInput {
  readonly startAnchor: string
  readonly endAnchor?: string | undefined
  readonly op: HashlineEditOp
  readonly content?: string | undefined
}

export interface ParsedHashlineAnchor {
  readonly line: number
  readonly hash: string
}

export interface ResolveHashlineAnchorOptions {
  readonly allowZeroForInsertTop?: boolean | undefined
  readonly searchRadius?: number | undefined
  readonly errorWindowRadius?: number | undefined
}

export type ResolvedHashlineAnchorResult =
  | {
      readonly ok: true
      readonly line: number
      readonly relocated: boolean
    }
  | {
      readonly ok: false
      readonly reason: "invalid_format" | "empty_file" | "stale_anchor" | "ambiguous_relocation"
      readonly message: string
      readonly refreshedWindow?: string | undefined
      readonly windowStartLine?: number | undefined
      readonly windowEndLine?: number | undefined
    }

export interface ApplyHashlineEditsOptions {
  readonly searchRadius?: number | undefined
  readonly errorWindowRadius?: number | undefined
}

export type ApplyHashlineEditsResult =
  | {
      readonly ok: true
      readonly content: string
      readonly appliedCount: number
      readonly relocatedCount: number
      readonly minTouchedLine: number
      readonly maxTouchedLine: number
    }
  | {
      readonly ok: false
      readonly error: string
      readonly preview: string
      readonly refreshedWindow?: string | undefined
      readonly windowStartLine?: number | undefined
      readonly windowEndLine?: number | undefined
    }

function normalizeLineForHash(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
    .trim()
}

/**
 * Compute a deterministic 2-character Crockford base32 hash (`1,024` buckets) over the
 * trimmed, typography-normalized content of `line`.
 */
export function computeLineHash(line: string): string {
  const normalized = normalizeLineForHash(line)
  let h = 0x811c9dc5
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  const folded = ((h >>> 20) ^ (h >>> 10) ^ h) & 0x3ff
  const hi = (folded >>> 5) & 0x1f
  const lo = folded & 0x1f
  return `${CROCKFORD_BASE32_ALPHABET[hi]!}${CROCKFORD_BASE32_ALPHABET[lo]!}`
}

/**
 * Format a single 1-based line with its 2-character content hash (`42#a7 | const x = 1`).
 */
export function formatHashline(lineNumber: number, line: string, padWidth = 1): string {
  const numStr = padWidth > 1 ? String(lineNumber).padStart(padWidth, " ") : String(lineNumber)
  return `${numStr}#${computeLineHash(line)} | ${line}`
}

/**
 * Format a 1-based inclusive `[startLine .. endLine]` slice of `lines` with dynamic
 * column alignment (`padWidth = String(endLine).length`).
 */
export function formatHashlineSlice(
  lines: ReadonlyArray<string>,
  startLine: number,
  endLine: number,
  options?: { readonly maxLineChars?: number | undefined }
): string {
  if (lines.length === 0) return ""
  const safeStart = Math.max(1, Math.min(lines.length, startLine))
  const safeEnd = Math.max(safeStart, Math.min(lines.length, endLine))
  const padWidth = String(safeEnd).length
  const maxChars = options?.maxLineChars
  const formatted: Array<string> = []
  for (let ln = safeStart; ln <= safeEnd; ln += 1) {
    const raw = lines[ln - 1] ?? ""
    const display =
      maxChars !== undefined && raw.length > maxChars ? `${raw.slice(0, maxChars)}…` : raw
    formatted.push(formatHashline(ln, raw, padWidth).replace(` | ${raw}`, ` | ${display}`))
  }
  return formatted.join("\n")
}

const ANCHOR_TOKEN_RE = /^(?:L)?(\d+)#([0-9a-z]{2})$/i
const ECHOED_HASHLINE_PREFIX_RE = /^\s*\d+#[0-9a-z]{2}\s*\|\s?/i

/**
 * Parse `"42#a7"` (tolerating optional leading `"L"` or copied `"42#a7 | <content>"` suffixes).
 */
export function parseHashlineAnchor(raw: string): ParsedHashlineAnchor | undefined {
  const head = raw.split("|")[0]?.trim() ?? ""
  if (head.length === 0) return undefined
  const match = ANCHOR_TOKEN_RE.exec(head)
  if (!match) return undefined
  const line = Number.parseInt(match[1]!, 10)
  if (!Number.isSafeInteger(line) || line < 0) return undefined
  return {
    line,
    hash: match[2]!.toLowerCase()
  }
}

function buildErrorWindow(
  lines: ReadonlyArray<string>,
  targetLine: number,
  radius: number
): {
  readonly snippet: string
  readonly startLine: number
  readonly endLine: number
} {
  const center = Math.max(1, Math.min(lines.length, Math.max(1, targetLine)))
  const startLine = Math.max(1, center - radius)
  const endLine = Math.min(lines.length, center + radius)
  const body = formatHashlineSlice(lines, startLine, endLine, {
    maxLineChars: HASHLINE_MAX_WINDOW_LINE_CHARS
  })
  return {
    snippet: `Refreshed lines ${startLine}-${endLine} (of ${lines.length}):\n${body}`,
    startLine,
    endLine
  }
}

/**
 * Validate `rawAnchor` against `lines` (`1`-based):
 * 1. Exact match at `parsed.line` -> `{ ok: true, line, relocated: false }`
 * 2. Unique hash match within `±searchRadius` (`±10` by default) -> `{ ok: true, line, relocated: true }`
 * 3. Otherwise fail closed with the refreshed `±errorWindowRadius` (`±6`) hashline slice.
 */
export function resolveHashlineAnchor(
  lines: ReadonlyArray<string>,
  rawAnchor: string,
  options: ResolveHashlineAnchorOptions = {}
): ResolvedHashlineAnchorResult {
  const parsed = parseHashlineAnchor(rawAnchor)
  if (!parsed) {
    return {
      ok: false,
      reason: "invalid_format",
      message: `Invalid hashline anchor '${rawAnchor}': expected '<line>#<2-char-hash>' (e.g. '42#a7').`
    }
  }

  if (parsed.line === 0) {
    if (options.allowZeroForInsertTop) {
      return { ok: true, line: 0, relocated: false }
    }
    const win =
      lines.length > 0
        ? buildErrorWindow(lines, 1, options.errorWindowRadius ?? HASHLINE_ERROR_WINDOW_RADIUS)
        : undefined
    return {
      ok: false,
      reason: "invalid_format",
      message: `Invalid line 0 in anchor '${rawAnchor}': line numbers are 1-based (line 0 is only valid for op: 'insert_after' at top of file).`,
      ...(win
        ? {
            refreshedWindow: win.snippet,
            windowStartLine: win.startLine,
            windowEndLine: win.endLine
          }
        : {})
    }
  }

  if (lines.length === 0) {
    return {
      ok: false,
      reason: "empty_file",
      message: `Anchor '${rawAnchor}' cannot resolve against an empty file (use op: 'insert_after' with startAnchor: '0#00' or write).`
    }
  }

  if (parsed.line >= 1 && parsed.line <= lines.length) {
    const exactHash = computeLineHash(lines[parsed.line - 1]!)
    if (exactHash === parsed.hash) {
      return { ok: true, line: parsed.line, relocated: false }
    }
  }

  const searchRadius = options.searchRadius ?? HASHLINE_SEARCH_RADIUS
  const errorRadius = options.errorWindowRadius ?? HASHLINE_ERROR_WINDOW_RADIUS
  const lo = Math.max(1, parsed.line - searchRadius)
  const hi = Math.min(lines.length, parsed.line + searchRadius)
  const candidates: Array<number> = []
  for (let ln = lo; ln <= hi; ln += 1) {
    if (computeLineHash(lines[ln - 1]!) === parsed.hash) {
      candidates.push(ln)
    }
  }

  if (candidates.length === 1) {
    return { ok: true, line: candidates[0]!, relocated: true }
  }

  const win = buildErrorWindow(lines, parsed.line, errorRadius)
  if (candidates.length > 1) {
    return {
      ok: false,
      reason: "ambiguous_relocation",
      message: `Stale anchor '${rawAnchor}': hash '#${parsed.hash}' matched ${candidates.length} lines (${candidates.join(", ")}) within ±${searchRadius} lines.`,
      refreshedWindow: win.snippet,
      windowStartLine: win.startLine,
      windowEndLine: win.endLine
    }
  }

  const actualDetail =
    parsed.line <= lines.length
      ? `line ${parsed.line} currently has anchor '${parsed.line}#${computeLineHash(lines[parsed.line - 1]!)}'`
      : `file currently has ${lines.length} lines`
  return {
    ok: false,
    reason: "stale_anchor",
    message: `Stale anchor '${rawAnchor}' (${actualDetail}, and '#${parsed.hash}' was not uniquely found within ±${searchRadius} lines).`,
    refreshedWindow: win.snippet,
    windowStartLine: win.startLine,
    windowEndLine: win.endLine
  }
}

/**
 * Strip accidentally echoed `<line>#<hash> | ` prefixes when every non-empty line in
 * `contentLines` carries a hashline gutter prefix.
 */
export function stripEchoedHashlinePrefixes(
  contentLines: ReadonlyArray<string>
): ReadonlyArray<string> {
  const nonEmpty = contentLines.filter((ln) => ln.trim().length > 0)
  if (nonEmpty.length === 0) return contentLines
  if (!nonEmpty.every((ln) => ECHOED_HASHLINE_PREFIX_RE.test(ln))) {
    return contentLines
  }
  return contentLines.map((ln) =>
    ECHOED_HASHLINE_PREFIX_RE.test(ln) ? ln.replace(ECHOED_HASHLINE_PREFIX_RE, "") : ln
  )
}

function splitReplacementLines(rawContent: string): ReadonlyArray<string> {
  const normalized = rawContent.replaceAll("\r\n", "\n")
  // Strip a single trailing newline on snippet blocks so `"const x = 2\n"` replaces 1 line cleanly
  const trimmedTrailing =
    normalized.length > 0 && normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized
  const rawLines = trimmedTrailing.split("\n")
  return stripEchoedHashlinePrefixes(rawLines)
}

function detectDominantNewline(source: string): string {
  if (!source.includes("\r\n")) return "\n"
  const crlfCount = source.split("\r\n").length - 1
  const lfCount = source.split("\n").length - 1 - crlfCount
  return crlfCount >= lfCount ? "\r\n" : "\n"
}

interface ResolvedHunk {
  readonly inputIndex: number
  readonly op: HashlineEditOp
  readonly startLine: number
  readonly endLine: number
  readonly replacementLines: ReadonlyArray<string>
  readonly relocated: boolean
}

/**
 * Build a refreshed `±6`-line hashline window around the first parseable anchor in `edits`
 * (used when `FileStateCache` rejects an unread/stale file edit so the model recovers in 1 step).
 */
export function buildRefreshedAnchorWindowForEdits(
  source: string,
  edits: ReadonlyArray<{ readonly startAnchor?: string | undefined }>,
  errorWindowRadius = HASHLINE_ERROR_WINDOW_RADIUS
):
  | {
      readonly snippet: string
      readonly startLine: number
      readonly endLine: number
      readonly totalLines: number
    }
  | undefined {
  const lines = source.length === 0 ? [] : source.split(/\r?\n/)
  if (lines.length === 0) return undefined
  for (const hunk of edits) {
    if (typeof hunk.startAnchor !== "string") continue
    const parsed = parseHashlineAnchor(hunk.startAnchor)
    if (parsed) {
      const win = buildErrorWindow(lines, Math.max(1, parsed.line), errorWindowRadius)
      return { ...win, totalLines: lines.length }
    }
  }
  const win = buildErrorWindow(lines, 1, errorWindowRadius)
  return { ...win, totalLines: lines.length }
}

/**
 * Validate and atomically apply multi-hunk `HashlineEditInput` operations bottom-up.
 */
export function applyHashlineEdits(
  source: string,
  edits: ReadonlyArray<HashlineEditInput>,
  options: ApplyHashlineEditsOptions = {}
): ApplyHashlineEditsResult {
  if (edits.length === 0) {
    return {
      ok: false,
      error: "Invalid arguments for edit: 'edits' array must contain at least one edit hunk.",
      preview: "empty edits"
    }
  }

  const newline = detectDominantNewline(source)
  const lines = source.length === 0 ? [] : source.split(/\r?\n/)
  const searchRadius = options.searchRadius ?? HASHLINE_SEARCH_RADIUS
  const errorWindowRadius = options.errorWindowRadius ?? HASHLINE_ERROR_WINDOW_RADIUS

  const resolvedHunks: Array<ResolvedHunk> = []

  for (let i = 0; i < edits.length; i += 1) {
    const hunk = edits[i]!
    if (hunk.op !== "replace" && hunk.op !== "insert_after" && hunk.op !== "delete") {
      return {
        ok: false,
        error: `Invalid edit hunk [${i}]: unsupported op '${String(hunk.op)}' (expected 'replace', 'insert_after', or 'delete').`,
        preview: "invalid op"
      }
    }

    if ((hunk.op === "replace" || hunk.op === "insert_after") && typeof hunk.content !== "string") {
      return {
        ok: false,
        error: `Invalid edit hunk [${i}]: 'content' string is required when op is '${hunk.op}'.`,
        preview: "missing content"
      }
    }

    const startRes = resolveHashlineAnchor(lines, hunk.startAnchor, {
      allowZeroForInsertTop: hunk.op === "insert_after",
      searchRadius,
      errorWindowRadius
    })
    if (!startRes.ok) {
      const windowSuffix = startRes.refreshedWindow ? `\n\n${startRes.refreshedWindow}` : ""
      return {
        ok: false,
        error: `Error in edit hunk [${i}]: ${startRes.message}${windowSuffix}`,
        preview: startRes.reason === "invalid_format" ? "invalid anchor" : "stale anchor",
        refreshedWindow: startRes.refreshedWindow,
        windowStartLine: startRes.windowStartLine,
        windowEndLine: startRes.windowEndLine
      }
    }

    if (hunk.op === "insert_after") {
      if (
        hunk.endAnchor !== undefined &&
        hunk.endAnchor.trim().length > 0 &&
        hunk.endAnchor.trim() !== hunk.startAnchor.trim()
      ) {
        return {
          ok: false,
          error: `Invalid edit hunk [${i}]: 'endAnchor' must be omitted when op is 'insert_after'.`,
          preview: "invalid endAnchor"
        }
      }
      resolvedHunks.push({
        inputIndex: i,
        op: "insert_after",
        startLine: startRes.line,
        endLine: startRes.line,
        replacementLines: splitReplacementLines(hunk.content!),
        relocated: startRes.relocated
      })
      continue
    }

    let endLine = startRes.line
    let endRelocated = false
    if (hunk.endAnchor !== undefined && hunk.endAnchor.trim().length > 0) {
      const endRes = resolveHashlineAnchor(lines, hunk.endAnchor, {
        allowZeroForInsertTop: false,
        searchRadius,
        errorWindowRadius
      })
      if (!endRes.ok) {
        const windowSuffix = endRes.refreshedWindow ? `\n\n${endRes.refreshedWindow}` : ""
        return {
          ok: false,
          error: `Error in edit hunk [${i}] endAnchor: ${endRes.message}${windowSuffix}`,
          preview: endRes.reason === "invalid_format" ? "invalid anchor" : "stale anchor",
          refreshedWindow: endRes.refreshedWindow,
          windowStartLine: endRes.windowStartLine,
          windowEndLine: endRes.windowEndLine
        }
      }
      endLine = endRes.line
      endRelocated = endRes.relocated
    }

    if (endLine < startRes.line) {
      const win = buildErrorWindow(lines, startRes.line, errorWindowRadius)
      return {
        ok: false,
        error: `Invalid edit hunk [${i}]: endAnchor resolved to line ${endLine}, which precedes startAnchor line ${startRes.line}.\n\n${win.snippet}`,
        preview: "inverted range",
        refreshedWindow: win.snippet,
        windowStartLine: win.startLine,
        windowEndLine: win.endLine
      }
    }

    resolvedHunks.push({
      inputIndex: i,
      op: hunk.op,
      startLine: startRes.line,
      endLine,
      replacementLines: hunk.op === "delete" ? [] : splitReplacementLines(hunk.content!),
      relocated: startRes.relocated || endRelocated
    })
  }

  // Reject overlapping or interior-conflicting hunk spans
  for (let i = 0; i < resolvedHunks.length; i += 1) {
    const a = resolvedHunks[i]!
    for (let j = i + 1; j < resolvedHunks.length; j += 1) {
      const b = resolvedHunks[j]!
      if (a.op !== "insert_after" && b.op !== "insert_after") {
        if (Math.max(a.startLine, b.startLine) <= Math.min(a.endLine, b.endLine)) {
          return {
            ok: false,
            error: `Overlapping edit hunks [${a.inputIndex}] (lines ${a.startLine}-${a.endLine}) and [${b.inputIndex}] (lines ${b.startLine}-${b.endLine}); merge overlapping edits into a single hunk.`,
            preview: "overlapping hunks"
          }
        }
      } else if (a.op === "insert_after" && b.op !== "insert_after") {
        if (a.startLine >= b.startLine && a.startLine < b.endLine) {
          return {
            ok: false,
            error: `Conflicting edit hunks [${a.inputIndex}] (insert_after line ${a.startLine}) and [${b.inputIndex}] (${b.op} lines ${b.startLine}-${b.endLine}).`,
            preview: "overlapping hunks"
          }
        }
      } else if (b.op === "insert_after" && a.op !== "insert_after") {
        if (b.startLine >= a.startLine && b.startLine < a.endLine) {
          return {
            ok: false,
            error: `Conflicting edit hunks [${a.inputIndex}] (${a.op} lines ${a.startLine}-${a.endLine}) and [${b.inputIndex}] (insert_after line ${b.startLine}).`,
            preview: "overlapping hunks"
          }
        }
      }
    }
  }

  // Sort strictly bottom-up:
  // - `insert_after` at line `L` sorts at `L + 0.5` so it runs before any `[start..L]` replace/delete
  // - Same-line `insert_after` hunks run in reverse input order so final order matches input order
  const sortedBottomUp = [...resolvedHunks].sort((a, b) => {
    const posA = a.op === "insert_after" ? a.startLine + 0.5 : a.startLine
    const posB = b.op === "insert_after" ? b.startLine + 0.5 : b.startLine
    if (posA !== posB) return posB - posA
    return b.inputIndex - a.inputIndex
  })

  const mutated = [...lines]
  let relocatedCount = 0
  let minTouchedLine = Number.POSITIVE_INFINITY
  let maxTouchedLine = 1

  for (const hunk of sortedBottomUp) {
    if (hunk.relocated) relocatedCount += 1
    minTouchedLine = Math.min(minTouchedLine, Math.max(1, hunk.startLine))
    maxTouchedLine = Math.max(maxTouchedLine, Math.max(1, hunk.endLine))
    if (hunk.op === "insert_after") {
      mutated.splice(hunk.startLine, 0, ...hunk.replacementLines)
    } else {
      const removeCount = hunk.endLine - hunk.startLine + 1
      mutated.splice(hunk.startLine - 1, removeCount, ...hunk.replacementLines)
    }
  }

  return {
    ok: true,
    content: mutated.join(newline),
    appliedCount: resolvedHunks.length,
    relocatedCount,
    minTouchedLine: Number.isFinite(minTouchedLine) ? minTouchedLine : 1,
    maxTouchedLine
  }
}
