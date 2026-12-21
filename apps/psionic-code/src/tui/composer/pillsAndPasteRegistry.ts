/**
 * Atomic composer pill spans (`[Pasted text #N]` / `[Image #N]`) and content-addressed `PasteRegistry`.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  PASTE_LARGE_PROMOTION_CHAR_THRESHOLD,
  runTwelveLayerPasteSanitizer,
  sanitizePasteAntiForgery,
  wrapNonceFencedPaste
} from "@openagentsinc/shared/pasteAntiForgery.ts"

export {
  PASTE_LARGE_PROMOTION_CHAR_THRESHOLD,
  runTwelveLayerPasteSanitizer,
  sanitizePasteAntiForgery,
  wrapNonceFencedPaste
}

// ============================================================================
// 0. Atomic Pill Spans (`[Pasted text #N ...]` & `[Image #N]`)
// ============================================================================

export type ComposerPillKind = "paste" | "image"

export interface ComposerPillSpan {
  readonly kind: ComposerPillKind
  readonly id: number
  readonly token: string
  readonly start: number
  readonly end: number
}

const COMBINED_PILL_REGEX =
  /\[(?:Pasted text|\.\.\.Truncated text) #(\d+)(?: \(\d+ lines?\)| \+\d+ lines?(?:\.\.\.)?)?\]|\[Image #(\d+)\]/g

export function findComposerPillSpans(text: string): ReadonlyArray<ComposerPillSpan> {
  if (text.length === 0) return []
  const spans: Array<ComposerPillSpan> = []
  COMBINED_PILL_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMBINED_PILL_REGEX.exec(text)) !== null) {
    const token = match[0]
    const start = match.index
    const end = start + token.length
    if (match[1] !== undefined) {
      spans.push({
        kind: "paste",
        id: Number.parseInt(match[1], 10),
        token,
        start,
        end
      })
    } else if (match[2] !== undefined) {
      spans.push({
        kind: "image",
        id: Number.parseInt(match[2], 10),
        token,
        start,
        end
      })
    }
  }
  return spans
}

/**
 * Computes the next non-colliding attachment ID above the highest `[Image #N]`,
 * `[Pasted text #N ...]`, or `[...Truncated text #N ...]` reference found in `texts`
 * (used on session `--continue` / `--resume`).
 */
export function computeNextAttachmentIdFromTexts(texts: ReadonlyArray<string>): number {
  let maxId = 0
  for (const text of texts) {
    for (const span of findComposerPillSpans(text)) {
      if (span.id > maxId) maxId = span.id
    }
  }
  return maxId + 1
}

/**
 * Formats the composer top-border attachment badge (`1 ATTACHMENT` / `N ATTACHMENTS`)
 * or `undefined` when no attachment pills are active.
 */
export function formatComposerAttachmentBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined
  const n = Math.floor(count)
  return n === 1 ? " 1 ATTACHMENT " : ` ${n} ATTACHMENTS `
}

/**
 * If `offset` lands strictly inside a pill token, snaps it to `pill.start`, `pill.end`,
 * or the nearer boundary so word kills, Up/Down movement, and clicks never leave the
 * cursor inside an atomic pill.
 */
export function snapOffsetOutOfPill(
  text: string,
  offset: number,
  toward: "start" | "end" | "nearest" = "nearest"
): number {
  const clamped = Math.max(0, Math.min(text.length, offset))
  const pill = findPillAtOffset(text, clamped)
  if (!pill) return clamped
  if (toward === "start") return pill.start
  if (toward === "end") return pill.end
  const mid = (pill.start + pill.end) / 2
  return clamped < mid ? pill.start : pill.end
}

export function findPillAtOffset(
  text: string,
  offset: number,
  options: { readonly inclusiveEdges?: boolean | undefined } = {}
): ComposerPillSpan | undefined {
  const spans = findComposerPillSpans(text)
  for (const span of spans) {
    if (options.inclusiveEdges) {
      if (offset >= span.start && offset <= span.end) return span
    } else if (offset > span.start && offset < span.end) {
      return span
    }
  }
  return undefined
}

function snapToSurrogateStart(text: string, offset: number): number {
  if (
    offset > 0 &&
    offset < text.length &&
    text.charCodeAt(offset - 1) >= 0xd800 &&
    text.charCodeAt(offset - 1) <= 0xdbff &&
    text.charCodeAt(offset) >= 0xdc00 &&
    text.charCodeAt(offset) <= 0xdfff
  ) {
    return offset - 1
  }
  return offset
}

/**
 * Keeps cursor movement atomic over UTF-16 surrogate pairs and `[Pasted text #N]` /
 * `[Image #N]` pills: if `offset` lands strictly inside a pill, snaps it to the pill's
 * outer edge in `direction`.
 */
export function snapCursorOutsidePill(
  text: string,
  offset: number,
  direction: "left" | "right" = "left"
): number {
  if (text.length === 0) return 0
  const clamped = snapToSurrogateStart(text, Math.max(0, Math.min(text.length, offset)))
  const pill = findPillAtOffset(text, clamped)
  if (!pill) return clamped
  return direction === "left" ? pill.start : pill.end
}

/**
 * Alias for `snapCursorOutsidePill` preserving atomic surrogate-pair & pill cursor snapping
 * for standard composer navigation.
 */
export function snapCursorOutOfPills(
  text: string,
  cursor: number,
  direction: "left" | "right" = "left"
): number {
  return snapCursorOutsidePill(text, cursor, direction)
}

/**
 * Atomic Backspace over pills:
 * - If `cursor` is at `pill.start` (selected/inverted pill state), deletes the selected
 *   pill forward (and a single trailing space if present) in one keypress.
 * - If `cursor` is immediately after or inside a pill (`start < cursor <= end`), deletes
 *   the entire pill token in one keypress.
 */
export function deletePillBackward(
  text: string,
  cursor: number
): {
  readonly text: string
  readonly cursor: number
  readonly deletedPill?: ComposerPillSpan | undefined
} {
  const clamped = Math.max(0, Math.min(text.length, cursor))
  const spans = findComposerPillSpans(text)
  for (const span of spans) {
    if (clamped === span.start) {
      const end = text[span.end] === " " ? span.end + 1 : span.end
      return {
        text: `${text.slice(0, span.start)}${text.slice(end)}`,
        cursor: span.start,
        deletedPill: span
      }
    }
  }
  if (clamped === 0) return { text, cursor: 0 }
  for (const span of spans) {
    if (clamped > span.start && clamped <= span.end) {
      return {
        text: `${text.slice(0, span.start)}${text.slice(span.end)}`,
        cursor: span.start,
        deletedPill: span
      }
    }
  }
  return {
    text: `${text.slice(0, clamped - 1)}${text.slice(clamped)}`,
    cursor: clamped - 1
  }
}

/**
 * Atomic Delete over pills: if `cursor` is immediately before or inside a pill,
 * deletes the entire pill token in one keypress.
 */
export function deletePillForward(
  text: string,
  cursor: number
): {
  readonly text: string
  readonly cursor: number
  readonly deletedPill?: ComposerPillSpan | undefined
} {
  const clamped = Math.max(0, Math.min(text.length, cursor))
  if (clamped >= text.length) return { text, cursor: clamped }
  const spans = findComposerPillSpans(text)
  for (const span of spans) {
    if (clamped >= span.start && clamped < span.end) {
      return {
        text: `${text.slice(0, span.start)}${text.slice(span.end)}`,
        cursor: span.start,
        deletedPill: span
      }
    }
  }
  return {
    text: `${text.slice(0, clamped)}${text.slice(clamped + 1)}`,
    cursor: clamped
  }
}

// ============================================================================
// 1. Large Paste Collapsing (`PasteRegistry`) & Content-Addressed `paste-cache`
// ============================================================================

export const PASTE_COLLAPSE_CHAR_THRESHOLD = 800
export const PASTE_COLLAPSE_LINE_THRESHOLD = 2

export function normalizePastedText(raw: string): string {
  return sanitizePasteAntiForgery(raw, { stripAnsi: true })
}

export function resolvePasteCacheDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "paste-cache")
}

export function computePasteHash(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex")
}

export function writePasteCache(
  content: string,
  cacheDir: string = resolvePasteCacheDir()
): string {
  const hash = computePasteHash(content)
  try {
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
    const filePath = path.join(cacheDir, `${hash}.txt`)
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 })
    }
  } catch {
    // Best-effort disk cache; never crash composer on I/O failure
  }
  return hash
}

export function readPasteCache(
  hash: string,
  cacheDir: string = resolvePasteCacheDir()
): string | undefined {
  if (!/^[a-f0-9]{64}$/i.test(hash)) return undefined
  try {
    const filePath = path.join(cacheDir, `${hash}.txt`)
    if (!fs.existsSync(filePath)) return undefined
    return fs.readFileSync(filePath, "utf8")
  } catch {
    return undefined
  }
}

export interface StoredPasteEntry {
  readonly id: number
  readonly token: string
  readonly content: string
  readonly lineCount: number
  readonly charCount: number
  readonly hash?: string | undefined
  readonly hadSpoofingOrBreakout?: boolean | undefined
}

export interface PasteExpandOptions {
  readonly nonceFence?: boolean | "auto" | undefined
  readonly idHex4?: string | undefined
  readonly autoFenceCharThreshold?: number | undefined
}

export interface PasteCacheRef {
  readonly id: number
  readonly token: string
  readonly hash: string
  readonly lineCount: number
  readonly charCount: number
}

export interface RegisterPasteResult {
  readonly collapsed: boolean
  readonly textToInsert: string
  readonly entry?: StoredPasteEntry | undefined
}

const PASTE_TOKEN_REGEX =
  /\[(?:Pasted text|\.\.\.Truncated text) #(\d+)(?: \(\d+ lines?\)| \+\d+ lines?(?:\.\.\.)?)?\]/g

export const TRUNCATED_INPUT_CHAR_THRESHOLD = 10_000
export const TRUNCATED_INPUT_PREVIEW_CHARS = 1_000

export function formatTruncatedTextToken(id: number, numLines: number): string {
  const lines = Math.max(1, numLines)
  return `[...Truncated text #${id} +${lines} ${lines === 1 ? "line" : "lines"}...]`
}

export function countPasteLines(text: string): number {
  if (text.length === 0) return 0
  return text.split(/\r?\n/).length
}

export function shouldCollapsePaste(
  text: string,
  options: {
    readonly maxChars?: number | undefined
    readonly maxLines?: number | undefined
  } = {}
): boolean {
  const maxChars = options.maxChars ?? PASTE_COLLAPSE_CHAR_THRESHOLD
  const maxLines = options.maxLines ?? PASTE_COLLAPSE_LINE_THRESHOLD
  if (text.length > maxChars) return true
  return countPasteLines(text) > maxLines
}

export const MAX_DISPLAY_PASTE_LINES = 12
export const MAX_DISPLAY_PASTE_CHARS = 1_200

function truncatePasteForDisplay(
  content: string,
  maxLines: number,
  maxChars: number
): string {
  const lines = content.split("\n")
  if (lines.length <= maxLines && content.length <= maxChars) {
    return content
  }
  const keptLines = lines.slice(0, maxLines)
  let joined = keptLines.join("\n")
  if (joined.length > maxChars) {
    joined = joined.slice(0, Math.max(1, maxChars - 1)).trimEnd()
  }
  const hiddenLines = Math.max(0, lines.length - keptLines.length)
  if (hiddenLines > 0) {
    return `${joined}\n… (+${hiddenLines} more ${hiddenLines === 1 ? "line" : "lines"})`
  }
  const hiddenChars = Math.max(1, content.length - joined.length)
  return `${joined}… (+${hiddenChars} more chars)`
}

export class PasteRegistry {
  private nextId = 1
  private readonly entries = new Map<number, StoredPasteEntry>()
  private readonly maxChars: number
  private readonly maxLines: number
  private readonly cacheDir?: string | undefined
  private readonly defaultNonceFence: boolean | "auto"

  constructor(options?: {
    readonly maxChars?: number | undefined
    readonly maxLines?: number | undefined
    readonly cacheDir?: string | undefined
    readonly persistToDisk?: boolean | undefined
    readonly homeDir?: string | undefined
    readonly nonceFence?: boolean | "auto" | undefined
  }) {
    this.maxChars = options?.maxChars ?? PASTE_COLLAPSE_CHAR_THRESHOLD
    this.maxLines = options?.maxLines ?? PASTE_COLLAPSE_LINE_THRESHOLD
    this.defaultNonceFence = options?.nonceFence ?? "auto"
    if (options?.cacheDir) {
      this.cacheDir = options.cacheDir
    } else if (options?.persistToDisk) {
      this.cacheDir = resolvePasteCacheDir(options.homeDir)
    }
  }

  registerPaste(rawText: string): RegisterPasteResult {
    const report = runTwelveLayerPasteSanitizer(rawText, undefined, { stripAnsi: true })
    const normalized = report.cleanedBody
    if (
      !shouldCollapsePaste(normalized, {
        maxChars: this.maxChars,
        maxLines: this.maxLines
      })
    ) {
      return { collapsed: false, textToInsert: normalized }
    }
    const id = this.nextId
    this.nextId += 1
    const lineCount = countPasteLines(normalized)
    const lineLabel = lineCount === 1 ? "1 line" : `${lineCount} lines`
    const token = `[Pasted text #${id} (${lineLabel})]`
    const hash = this.cacheDir
      ? writePasteCache(normalized, this.cacheDir)
      : computePasteHash(normalized)
    const entry: StoredPasteEntry = {
      id,
      token,
      content: normalized,
      lineCount,
      charCount: normalized.length,
      hash,
      hadSpoofingOrBreakout: report.hadSpoofingOrBreakout
    }
    this.entries.set(id, entry)
    return {
      collapsed: true,
      textToInsert: token,
      entry
    }
  }

  inspect(id: number): StoredPasteEntry | undefined {
    return this.entries.get(id)
  }

  list(): ReadonlyArray<StoredPasteEntry> {
    return [...this.entries.values()]
  }

  hasTokens(text: string): boolean {
    PASTE_TOKEN_REGEX.lastIndex = 0
    return PASTE_TOKEN_REGEX.test(text)
  }

  /**
   * Single-pass offset-spliced expansion (immune to nested `[Pasted text #N]` strings
   * occurring inside already-expanded paste bodies).
   */
  expandText(composerText: string, options?: PasteExpandOptions): string {
    return this.expandTextWithMap(composerText, options).expanded
  }

  expandTextFenced(
    composerText: string,
    options?: { readonly idHex4?: string | undefined }
  ): string {
    return this.expandTextWithMap(composerText, {
      nonceFence: true,
      idHex4: options?.idHex4
    }).expanded
  }

  expandTextWithMap(
    composerText: string,
    options?: PasteExpandOptions
  ): {
    readonly expanded: string
    readonly usedEntries: ReadonlyArray<StoredPasteEntry>
  } {
    if (this.entries.size === 0) {
      return { expanded: composerText, usedEntries: [] }
    }
    const spans = findComposerPillSpans(composerText).filter((s) => s.kind === "paste")
    if (spans.length === 0) {
      return { expanded: composerText, usedEntries: [] }
    }
    const fenceMode = options?.nonceFence ?? this.defaultNonceFence
    const autoThreshold = options?.autoFenceCharThreshold ?? PASTE_LARGE_PROMOTION_CHAR_THRESHOLD
    let out = ""
    let cursor = 0
    const used: Array<StoredPasteEntry> = []
    const seenIds = new Set<number>()
    for (const span of spans) {
      const stored = this.entries.get(span.id)
      out += composerText.slice(cursor, span.start)
      if (stored) {
        const sanitized = runTwelveLayerPasteSanitizer(stored.content, options?.idHex4, {
          source: `paste-${stored.id}`,
          stripAnsi: true
        })
        const shouldWrap =
          fenceMode === true ||
          (fenceMode === "auto" &&
            (sanitized.cleanedBody.length > autoThreshold ||
              stored.hadSpoofingOrBreakout === true ||
              sanitized.hadSpoofingOrBreakout))
        out += shouldWrap ? sanitized.nonceFencedPayload : sanitized.cleanedBody
        if (!seenIds.has(stored.id)) {
          seenIds.add(stored.id)
          used.push(stored)
        }
      } else {
        out += span.token
      }
      cursor = span.end
    }
    out += composerText.slice(cursor)
    return { expanded: out, usedEntries: used }
  }

  /**
   * Expand `[Pasted text #N (...)]` pills for transcript display: short pastes
   * (e.g. 3 lines) expand in full, while very large pastes cap at `maxLines` / `maxChars`.
   */
  expandTextForDisplay(
    composerText: string,
    options?: { readonly maxLines?: number | undefined; readonly maxChars?: number | undefined }
  ): string {
    if (this.entries.size === 0) return composerText
    const spans = findComposerPillSpans(composerText).filter((s) => s.kind === "paste")
    if (spans.length === 0) return composerText
    const maxLines = Math.max(1, Math.floor(options?.maxLines ?? MAX_DISPLAY_PASTE_LINES))
    const maxChars = Math.max(40, Math.floor(options?.maxChars ?? MAX_DISPLAY_PASTE_CHARS))
    let out = ""
    let cursor = 0
    for (const span of spans) {
      const stored = this.entries.get(span.id)
      out += composerText.slice(cursor, span.start)
      out += stored ? truncatePasteForDisplay(stored.content, maxLines, maxChars) : span.token
      cursor = span.end
    }
    out += composerText.slice(cursor)
    return out
  }

  /**
   * Toggle a paste pill at `offset` between its compact `[Pasted text #N (...)]` token
   * and its full inline content (used for left-click expand/collapse in the composer).
   */
  toggleInlinePasteAtOffset(
    composerText: string,
    offset: number
  ): {
    readonly toggled: boolean
    readonly nextText: string
    readonly nextCursor: number
    readonly action?: "expanded" | "collapsed" | undefined
    readonly entryId?: number | undefined
  } {
    if (this.entries.size === 0) {
      return { toggled: false, nextText: composerText, nextCursor: offset }
    }
    const clamped = Math.max(0, Math.min(composerText.length, Math.floor(offset)))
    const spans = findComposerPillSpans(composerText).filter((s) => s.kind === "paste")
    for (const span of spans) {
      if (clamped >= span.start && clamped <= span.end) {
        const stored = this.entries.get(span.id)
        if (!stored) continue
        const nextText =
          composerText.slice(0, span.start) + stored.content + composerText.slice(span.end)
        return {
          toggled: true,
          nextText,
          nextCursor: span.start,
          action: "expanded",
          entryId: stored.id
        }
      }
    }
    for (const stored of this.entries.values()) {
      if (stored.content.length === 0) continue
      let searchFrom = 0
      while (searchFrom <= composerText.length - stored.content.length) {
        const idx = composerText.indexOf(stored.content, searchFrom)
        if (idx === -1) break
        const end = idx + stored.content.length
        if (clamped >= idx && clamped <= end) {
          const nextText =
            composerText.slice(0, idx) + stored.token + composerText.slice(end)
          return {
            toggled: true,
            nextText,
            nextCursor: idx + stored.token.length,
            action: "collapsed",
            entryId: stored.id
          }
        }
        searchFrom = idx + 1
      }
    }
    return { toggled: false, nextText: composerText, nextCursor: offset }
  }

  /**
   * Export compact content-addressed references for entries referenced by `composerText`
   * (persisting each to `paste-cache` on disk) so prompt history stores pills instead of raw blobs.
   */
  extractCacheRefs(
    composerText: string,
    cacheDir: string = this.cacheDir ?? resolvePasteCacheDir()
  ): ReadonlyArray<PasteCacheRef> {
    const spans = findComposerPillSpans(composerText).filter((s) => s.kind === "paste")
    if (spans.length === 0) return []
    const refs: Array<PasteCacheRef> = []
    const seen = new Set<number>()
    for (const span of spans) {
      if (seen.has(span.id)) continue
      const entry = this.entries.get(span.id)
      if (!entry) continue
      seen.add(span.id)
      const hash = writePasteCache(entry.content, cacheDir)
      refs.push({
        id: entry.id,
        token: entry.token,
        hash,
        lineCount: entry.lineCount,
        charCount: entry.charCount
      })
    }
    return refs
  }

  /**
   * Rehydrate paste entries from disk `paste-cache` references (e.g. when recalling a
   * historical prompt via `Up` / `Ctrl+R`).
   */
  restoreFromCacheRefs(
    refs: ReadonlyArray<PasteCacheRef>,
    cacheDir: string = this.cacheDir ?? resolvePasteCacheDir()
  ): number {
    let restored = 0
    for (const ref of refs) {
      const rawContent = readPasteCache(ref.hash, cacheDir)
      if (rawContent === undefined) continue
      const report = runTwelveLayerPasteSanitizer(rawContent, undefined, { stripAnsi: true })
      const content = report.cleanedBody
      this.entries.set(ref.id, {
        id: ref.id,
        token: ref.token,
        content,
        lineCount: countPasteLines(content),
        charCount: content.length,
        hash: ref.hash,
        hadSpoofingOrBreakout: report.hadSpoofingOrBreakout
      })
      if (ref.id >= this.nextId) {
        this.nextId = ref.id + 1
      }
      restored += 1
    }
    return restored
  }

  /** Remove paste entries no longer referenced by any pill token in `composerText`. */
  pruneUnreferenced(composerText: string): number {
    const activeIds = new Set(
      findComposerPillSpans(composerText)
        .filter((s) => s.kind === "paste")
        .map((s) => s.id)
    )
    let pruned = 0
    for (const id of [...this.entries.keys()]) {
      if (!activeIds.has(id)) {
        this.entries.delete(id)
        pruned += 1
      }
    }
    return pruned
  }

  /**
   * Auto-collapses huge programmatic / non-paste composer inputs (`> 10,000` chars)
   * into a 500-char head + `[...Truncated text #N +M lines...]` + 500-char tail while
   * storing the hidden middle so submission expands the complete prompt losslessly.
   */
  maybeTruncateLargeInput(
    text: string,
    options?: {
      readonly threshold?: number | undefined
      readonly previewChars?: number | undefined
    }
  ): {
    readonly truncated: boolean
    readonly text: string
    readonly entry?: StoredPasteEntry | undefined
  } {
    const threshold = options?.threshold ?? TRUNCATED_INPUT_CHAR_THRESHOLD
    const previewChars = options?.previewChars ?? TRUNCATED_INPUT_PREVIEW_CHARS
    if (text.length <= threshold || this.hasTokens(text)) {
      return { truncated: false, text }
    }
    const startLen = Math.floor(previewChars / 2)
    const endLen = Math.floor(previewChars / 2)
    if (startLen + endLen >= text.length) {
      return { truncated: false, text }
    }
    const startText = text.slice(0, startLen)
    const endText = text.slice(-endLen)
    const hiddenBody = text.slice(startLen, -endLen)
    const id = this.nextId
    this.nextId += 1
    const lineCount = countPasteLines(hiddenBody)
    const token = formatTruncatedTextToken(id, lineCount)
    const hash = this.cacheDir
      ? writePasteCache(hiddenBody, this.cacheDir)
      : computePasteHash(hiddenBody)
    const entry: StoredPasteEntry = {
      id,
      token,
      content: hiddenBody,
      lineCount,
      charCount: hiddenBody.length,
      hash
    }
    this.entries.set(id, entry)
    return {
      truncated: true,
      text: `${startText}${token}${endText}`,
      entry
    }
  }

  /** Seed `nextId` above IDs seen in resumed session transcripts to prevent collisions. */
  seedNextId(minNextId: number): void {
    if (Number.isFinite(minNextId) && minNextId > this.nextId) {
      this.nextId = Math.floor(minNextId)
    }
  }

  snapshot(): ReadonlyArray<StoredPasteEntry> {
    return [...this.entries.values()]
  }

  restoreSnapshot(entries: ReadonlyArray<StoredPasteEntry>): void {
    this.entries.clear()
    for (const entry of entries) {
      this.entries.set(entry.id, entry)
      if (entry.id >= this.nextId) {
        this.nextId = entry.id + 1
      }
    }
  }

  clear(): void {
    this.entries.clear()
  }
}
