/**
 * Layer 7 — Composer ergonomics helpers for Psionic Code:
 * - Atomic `[Pasted text #N (L lines)]` / `[Image #N]` pill spans & cursor/delete helpers
 * - Large multi-line paste collapsing (`PasteRegistry`) with ANSI stripping & content-addressed `paste-cache`
 * - Multi-format clipboard image attachments (`ImageAttachmentRegistry`) with PNG/JPEG/GIF/WebP/BMP
 *   detection, dimension parsing, `<5MB / <=2000px` downsampling, Windows PowerShell clipboard,
 *   empty `Cmd+V` handling, and drag-and-drop path unescaping/auto-attach
 * - External `$EDITOR` handoff (`openInExternalEditor`) with GUI `-w`/`--wait` detection & paste round-trip
 * - 10-slot Emacs kill-ring (`ComposerKillRing` for `Ctrl+K/U/W`, `Ctrl+Y`, `Alt+Y`)
 * - Auto-restoring draft stash (`PromptStash` for `Ctrl+S`) preserving cursor, pastes & images
 * - Debounced composer undo/redo stack (`ComposerUndoStack` for `Ctrl+_`) snapshotting pills
 * - Incremental `Ctrl+R` reverse history search (`ReverseHistorySearch`)
 */
import { execFile, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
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
import type { ChatImageAttachment } from "../chat/provider.ts"

const execFileAsync = promisify(execFile)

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

// ============================================================================
// 2. Multi-Format Clipboard Image Attachments, Downsampling & Drag-and-Drop
// ============================================================================

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MiB
export const MAX_IMAGE_DIMENSION = 2_000 // 2000px max edge

export interface ImageDimensions {
  readonly width: number
  readonly height: number
}

export interface RawClipboardImage {
  readonly mediaType: string
  readonly data: Uint8Array
  readonly source?: string | undefined
  readonly sourcePath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly downsampled?: boolean | undefined
}

export type ClipboardImageReader = () => Promise<RawClipboardImage | undefined>

export type ImageResizer = (
  input: RawClipboardImage,
  limits: { readonly maxBytes: number; readonly maxDimension: number }
) => Promise<RawClipboardImage | undefined>

export interface ComposerImageAttachment {
  readonly id: number
  readonly token: string
  readonly mediaType: string
  readonly dataBase64: string
  readonly byteLength: number
  readonly source: string
  readonly sourcePath?: string | undefined
  readonly cachedPath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly downsampled?: boolean | undefined
}

const IMAGE_CACHE_DIR_NAME = "image-cache"
const MAX_STORED_IMAGE_PATHS = 200

function sanitizeSessionCacheSegment(sessionId: string): string {
  const cleaned = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96)
  return cleaned.length > 0 ? cleaned : "default"
}

export function resolveImageCacheRootDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", IMAGE_CACHE_DIR_NAME)
}

export function resolveImageCacheDir(
  sessionId: string,
  homeDir: string = os.homedir()
): string {
  return path.join(resolveImageCacheRootDir(homeDir), sanitizeSessionCacheSegment(sessionId))
}

function imageMediaTypeToExt(mediaType: string): string {
  const lower = mediaType.toLowerCase()
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg"
  if (lower.includes("gif")) return "gif"
  if (lower.includes("webp")) return "webp"
  if (lower.includes("bmp")) return "bmp"
  return "png"
}

/**
 * Persists an image attachment under `~/.openagents/psionic-code/image-cache/<sessionId>/<id>.<ext>`
 * with `0o600` permissions so both OSC-8 hyperlinks and model CLI tools can access it on disk.
 */
export function persistImageToSessionCache(
  id: number,
  bytes: Uint8Array,
  mediaType: string,
  sessionId: string,
  options?: { readonly homeDir?: string | undefined; readonly cacheDir?: string | undefined }
): string | undefined {
  const dir = options?.cacheDir ?? resolveImageCacheDir(sessionId, options?.homeDir)
  const filePath = path.join(dir, `${id}.${imageMediaTypeToExt(mediaType)}`)
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(filePath, bytes, { mode: 0o600 })
    return filePath
  } catch {
    return undefined
  }
}

/**
 * Best-effort cleanup of old session directories under `image-cache/`, keeping only
 * `currentSessionId`.
 */
export async function cleanupOldImageCaches(
  currentSessionId: string,
  homeDir: string = os.homedir()
): Promise<number> {
  const rootDir = resolveImageCacheRootDir(homeDir)
  const keepName = sanitizeSessionCacheSegment(currentSessionId)
  let removed = 0
  try {
    const entries = await fs.promises.readdir(rootDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === keepName) continue
      try {
        await fs.promises.rm(path.join(rootDir, entry.name), { recursive: true, force: true })
        removed += 1
      } catch {
        // ignore per-directory cleanup errors
      }
    }
  } catch {
    // rootDir does not exist yet
  }
  return removed
}

export type PasteImageResult =
  | { readonly ok: true; readonly attachment: ComposerImageAttachment }
  | { readonly ok: false; readonly reason: string }

const IMAGE_TOKEN_REGEX = /\[Image #(\d+)\]/g

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"])

/**
 * Inspects leading magic bytes to identify PNG, JPEG, GIF, WebP, or BMP images.
 */
export function detectImageMediaType(bytes: Uint8Array): string | undefined {
  if (bytes.length < 4) return undefined
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png"
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }
  // BMP: "BM"
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp"
  }
  return undefined
}

/**
 * Pure-JS header parser extracting pixel dimensions for PNG, JPEG, GIF, WebP, and BMP
 * without native dependencies.
 */
export function getImageDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  const mediaType = detectImageMediaType(bytes)
  if (!mediaType) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (mediaType === "image/png") {
    if (bytes.length < 24) return undefined
    // IHDR chunk starts at byte 12 ("IHDR")
    if (
      bytes[12] !== 0x49 ||
      bytes[13] !== 0x48 ||
      bytes[14] !== 0x44 ||
      bytes[15] !== 0x52
    ) {
      return undefined
    }
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    return width > 0 && height > 0 ? { width, height } : undefined
  }

  if (mediaType === "image/gif") {
    if (bytes.length < 10) return undefined
    const width = view.getUint16(6, true)
    const height = view.getUint16(8, true)
    return width > 0 && height > 0 ? { width, height } : undefined
  }

  if (mediaType === "image/bmp") {
    if (bytes.length < 26) return undefined
    const width = Math.abs(view.getInt32(18, true))
    const height = Math.abs(view.getInt32(22, true))
    return width > 0 && height > 0 ? { width, height } : undefined
  }

  if (mediaType === "image/jpeg") {
    let offset = 2
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes[offset + 1]!
      if (marker === 0xd9 || marker === 0xda) break // EOI / SOS
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
        offset += 2
        continue
      }
      if (offset + 4 > bytes.length) break
      const segLen = view.getUint16(offset + 2, false)
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && offset + 9 <= bytes.length) {
        const height = view.getUint16(offset + 5, false)
        const width = view.getUint16(offset + 7, false)
        return width > 0 && height > 0 ? { width, height } : undefined
      }
      if (segLen < 2) break
      offset += 2 + segLen
    }
    return undefined
  }

  if (mediaType === "image/webp") {
    if (bytes.length < 30) return undefined
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    if (chunk === "VP8 " && bytes.length >= 30) {
      const width = view.getUint16(26, true) & 0x3fff
      const height = view.getUint16(28, true) & 0x3fff
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      const bits = view.getUint32(21, true)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    return undefined
  }

  return undefined
}

async function defaultPlatformImageResizer(
  input: RawClipboardImage,
  limits: { readonly maxBytes: number; readonly maxDimension: number }
): Promise<RawClipboardImage | undefined> {
  const ext =
    input.mediaType === "image/jpeg"
      ? ".jpg"
      : input.mediaType === "image/gif"
        ? ".gif"
        : input.mediaType === "image/webp"
          ? ".webp"
          : input.mediaType === "image/bmp"
            ? ".bmp"
            : ".png"
  const token = crypto.randomBytes(6).toString("hex")
  const inFile = path.join(os.tmpdir(), `psionic-img-in-${token}${ext}`)
  const outFile = path.join(os.tmpdir(), `psionic-img-out-${token}.jpg`)
  try {
    await fs.promises.writeFile(inFile, input.data)
    if (process.platform === "darwin") {
      await execFileAsync(
        "sips",
        [
          "-Z",
          String(limits.maxDimension),
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          "82",
          inFile,
          "--out",
          outFile
        ],
        { timeout: 8_000 }
      )
    } else {
      let converted = false
      for (const [cmd, args] of [
        [
          "magick",
          [inFile, "-resize", `${limits.maxDimension}x${limits.maxDimension}>`, "-quality", "82", outFile]
        ],
        [
          "convert",
          [inFile, "-resize", `${limits.maxDimension}x${limits.maxDimension}>`, "-quality", "82", outFile]
        ]
      ] as const) {
        try {
          await execFileAsync(cmd, [...args], { timeout: 8_000 })
          converted = true
          break
        } catch {
          // try next image tool
        }
      }
      if (!converted) return undefined
    }
    if (!fs.existsSync(outFile)) return undefined
    const buf = await fs.promises.readFile(outFile)
    if (buf.length === 0) return undefined
    const outBytes = new Uint8Array(buf)
    const dims = getImageDimensions(outBytes)
    return {
      mediaType: "image/jpeg",
      data: outBytes,
      source: input.source,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      downsampled: true
    }
  } catch {
    return undefined
  } finally {
    for (const f of [inFile, outFile]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f)
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

/**
 * Downsamples images exceeding `maxBytes` (default 5 MiB) or `maxDimension`
 * (default 2000px) and converts BMP into PNG/JPEG for multimodal model compatibility.
 */
export async function downsampleImageIfNeeded(
  raw: RawClipboardImage,
  options: {
    readonly maxBytes?: number | undefined
    readonly maxDimension?: number | undefined
    readonly resizer?: ImageResizer | undefined
  } = {}
): Promise<RawClipboardImage> {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES
  const maxDimension = options.maxDimension ?? MAX_IMAGE_DIMENSION
  const detectedType = detectImageMediaType(raw.data) ?? raw.mediaType ?? "image/png"
  const dims =
    raw.width !== undefined && raw.height !== undefined
      ? { width: raw.width, height: raw.height }
      : getImageDimensions(raw.data)

  const exceedsBytes = raw.data.byteLength > maxBytes
  const exceedsDims =
    dims !== undefined && (dims.width > maxDimension || dims.height > maxDimension)
  const needsFormatConvert = detectedType === "image/bmp"

  if (!exceedsBytes && !exceedsDims && !needsFormatConvert) {
    return {
      ...raw,
      mediaType: detectedType,
      ...(dims ? { width: dims.width, height: dims.height } : {})
    }
  }

  const resizer = options.resizer ?? defaultPlatformImageResizer
  const resized = await resizer(
    {
      ...raw,
      mediaType: detectedType,
      ...(dims ? { width: dims.width, height: dims.height } : {})
    },
    { maxBytes, maxDimension }
  )
  if (resized && resized.data.byteLength > 0) {
    const outDims =
      resized.width !== undefined && resized.height !== undefined
        ? { width: resized.width, height: resized.height }
        : getImageDimensions(resized.data)
    return {
      ...resized,
      mediaType: detectImageMediaType(resized.data) ?? resized.mediaType,
      ...(outDims ? { width: outDims.width, height: outDims.height } : {}),
      downsampled: true
    }
  }

  return {
    ...raw,
    mediaType: detectedType,
    ...(dims ? { width: dims.width, height: dims.height } : {})
  }
}

export async function readSystemClipboardImage(
  platform: NodeJS.Platform = process.platform
): Promise<RawClipboardImage | undefined> {
  if (platform === "darwin") {
    // 1. Prefer `pngpaste -` if installed
    try {
      const res = await execFileAsync("pngpaste", ["-"], {
        encoding: "buffer",
        maxBuffer: 25 * 1024 * 1024,
        timeout: 4_000
      })
      const buf = res.stdout as unknown as Buffer
      const detected = buf && buf.length > 0 ? detectImageMediaType(buf) : undefined
      if (detected) {
        return { mediaType: detected, data: new Uint8Array(buf), source: "pngpaste" }
      }
    } catch {
      // Fall back to AppleScript `osascript`
    }

    // 2. macOS built-in AppleScript clipboard extraction (PNGf, JPEG, GIFf)
    const macClasses: ReadonlyArray<{
      readonly osClass: string
      readonly ext: string
      readonly fallbackMime: string
    }> = [
      { osClass: "«class PNGf»", ext: ".png", fallbackMime: "image/png" },
      { osClass: "JPEG picture", ext: ".jpg", fallbackMime: "image/jpeg" },
      { osClass: "GIF picture", ext: ".gif", fallbackMime: "image/gif" }
    ]
    for (const candidate of macClasses) {
      const tmpFile = path.join(
        os.tmpdir(),
        `psionic-clip-${crypto.randomBytes(6).toString("hex")}${candidate.ext}`
      )
      try {
        const script = [
          `set imgData to the clipboard as ${candidate.osClass}`,
          `set fileRef to open for access POSIX file "${tmpFile}" with write permission`,
          `set eof fileRef to 0`,
          `write imgData to fileRef`,
          `close access fileRef`
        ].join("\n")
        await execFileAsync("osascript", ["-e", script], { timeout: 4_000 })
        if (fs.existsSync(tmpFile)) {
          const buf = await fs.promises.readFile(tmpFile)
          const detected = buf.length > 0 ? detectImageMediaType(buf) : undefined
          if (detected) {
            return {
              mediaType: detected ?? candidate.fallbackMime,
              data: new Uint8Array(buf),
              source: "osascript"
            }
          }
        }
      } catch {
        // try next clipboard representation
      } finally {
        try {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
        } catch {
          // ignore temp cleanup failure
        }
      }
    }
    return undefined
  }

  if (platform === "linux") {
    const mimeCandidates = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const
    const tools: ReadonlyArray<{
      readonly cmd: string
      readonly buildArgs: (mime: string) => ReadonlyArray<string>
      readonly source: string
    }> = [
      {
        cmd: "wl-paste",
        buildArgs: (mime) => ["--no-newline", "--type", mime],
        source: "wl-paste"
      },
      {
        cmd: "xclip",
        buildArgs: (mime) => ["-selection", "clipboard", "-t", mime, "-o"],
        source: "xclip"
      }
    ]
    for (const tool of tools) {
      for (const mime of mimeCandidates) {
        try {
          const res = await execFileAsync(tool.cmd, [...tool.buildArgs(mime)], {
            encoding: "buffer",
            maxBuffer: 25 * 1024 * 1024,
            timeout: 4_000
          })
          const buf = res.stdout as unknown as Buffer
          const detected = buf && buf.length > 0 ? detectImageMediaType(buf) : undefined
          if (detected) {
            return { mediaType: detected, data: new Uint8Array(buf), source: tool.source }
          }
        } catch {
          // try next mime/tool
        }
      }
    }
    return undefined
  }

  if (platform === "win32") {
    const tmpFile = path.join(
      os.tmpdir(),
      `psionic-clip-${crypto.randomBytes(6).toString("hex")}.png`
    )
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "Add-Type -AssemblyName System.Drawing;",
      "$img = [System.Windows.Forms.Clipboard]::GetImage();",
      `if ($null -ne $img) { $img.Save('${tmpFile.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png); exit 0 }`,
      "exit 1"
    ].join(" ")
    try {
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Sta", "-Command", psScript],
        { timeout: 6_000 }
      )
      if (fs.existsSync(tmpFile)) {
        const buf = await fs.promises.readFile(tmpFile)
        const detected = buf.length > 0 ? detectImageMediaType(buf) : undefined
        if (detected) {
          return { mediaType: detected, data: new Uint8Array(buf), source: "powershell" }
        }
      }
    } catch {
      return undefined
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
      } catch {
        // ignore temp cleanup failure
      }
    }
  }

  return undefined
}

export class ImageAttachmentRegistry {
  private nextId = 1
  private readonly attachments = new Map<number, ComposerImageAttachment>()
  private readonly storedPaths = new Map<number, string>()
  private readonly reader: ClipboardImageReader
  private readonly resizer?: ImageResizer | undefined
  private readonly persistToDisk: boolean
  private readonly homeDir?: string | undefined
  private readonly cacheDirOverride?: string | undefined
  private sessionId: string

  constructor(options?: {
    readonly reader?: ClipboardImageReader | undefined
    readonly resizer?: ImageResizer | undefined
    readonly persistToDisk?: boolean | undefined
    readonly homeDir?: string | undefined
    readonly cacheDir?: string | undefined
    readonly sessionId?: string | undefined
  }) {
    this.reader = options?.reader ?? (() => readSystemClipboardImage())
    this.resizer = options?.resizer
    this.persistToDisk = Boolean(options?.persistToDisk || options?.cacheDir)
    this.homeDir = options?.homeDir
    this.cacheDirOverride = options?.cacheDir
    this.sessionId = options?.sessionId ?? `session-${process.pid}`
  }

  private rememberStoredPath(id: number, filePath: string): void {
    if (this.storedPaths.has(id)) {
      this.storedPaths.delete(id)
    } else if (this.storedPaths.size >= MAX_STORED_IMAGE_PATHS) {
      const oldest = this.storedPaths.keys().next().value
      if (oldest !== undefined) this.storedPaths.delete(oldest)
    }
    this.storedPaths.set(id, filePath)
  }

  setSessionId(sessionId: string): void {
    if (sessionId.trim().length > 0) {
      this.sessionId = sessionId.trim()
    }
  }

  seedNextId(minNextId: number): void {
    if (Number.isFinite(minNextId) && minNextId > this.nextId) {
      this.nextId = Math.floor(minNextId)
    }
  }

  getStoredImagePath(id: number): string | undefined {
    const active = this.attachments.get(id)
    if (active?.cachedPath) return active.cachedPath
    if (active?.sourcePath) return active.sourcePath
    return this.storedPaths.get(id)
  }

  registerImage(raw: RawClipboardImage): ComposerImageAttachment {
    const id = this.nextId
    this.nextId += 1
    const token = `[Image #${id}]`
    const mediaType = detectImageMediaType(raw.data) ?? raw.mediaType ?? "image/png"
    const dims =
      raw.width !== undefined && raw.height !== undefined
        ? { width: raw.width, height: raw.height }
        : getImageDimensions(raw.data)
    const cachedPath = this.persistToDisk
      ? persistImageToSessionCache(id, raw.data, mediaType, this.sessionId, {
          homeDir: this.homeDir,
          cacheDir: this.cacheDirOverride
        })
      : undefined
    const effectivePath = raw.sourcePath ?? cachedPath
    if (effectivePath) {
      this.rememberStoredPath(id, effectivePath)
    }
    const attachment: ComposerImageAttachment = {
      id,
      token,
      mediaType,
      dataBase64: Buffer.from(raw.data).toString("base64"),
      byteLength: raw.data.byteLength,
      source: raw.source ?? "clipboard",
      ...(raw.sourcePath ? { sourcePath: raw.sourcePath } : {}),
      ...(cachedPath ? { cachedPath } : {}),
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      ...(raw.downsampled ? { downsampled: true } : {})
    }
    this.attachments.set(id, attachment)
    return attachment
  }

  async pasteFromClipboard(
    overrideReader?: ClipboardImageReader,
    options?: {
      readonly maxBytes?: number | undefined
      readonly maxDimension?: number | undefined
      readonly downsample?: boolean | undefined
    }
  ): Promise<PasteImageResult> {
    try {
      const raw = await (overrideReader ?? this.reader)()
      if (!raw || raw.data.byteLength === 0) {
        return { ok: false, reason: "No image found in clipboard." }
      }
      const prepared =
        options?.downsample === false
          ? raw
          : await downsampleImageIfNeeded(raw, {
              maxBytes: options?.maxBytes,
              maxDimension: options?.maxDimension,
              resizer: this.resizer
            })
      const attachment = this.registerImage(prepared)
      return { ok: true, attachment }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, reason: `Clipboard image read failed: ${detail}` }
    }
  }

  async attachImageFile(
    filePath: string,
    options?: {
      readonly maxBytes?: number | undefined
      readonly maxDimension?: number | undefined
      readonly downsample?: boolean | undefined
    }
  ): Promise<PasteImageResult> {
    try {
      const buf = await fs.promises.readFile(filePath)
      const bytes = new Uint8Array(buf)
      const mediaType = detectImageMediaType(bytes)
      if (!mediaType) {
        return { ok: false, reason: `File '${filePath}' is not a supported image format.` }
      }
      const raw: RawClipboardImage = {
        mediaType,
        data: bytes,
        source: `file:${path.basename(filePath)}`,
        sourcePath: path.resolve(filePath)
      }
      const prepared =
        options?.downsample === false
          ? raw
          : await downsampleImageIfNeeded(raw, {
              maxBytes: options?.maxBytes,
              maxDimension: options?.maxDimension,
              resizer: this.resizer
            })
      const attachment = this.registerImage(prepared)
      return { ok: true, attachment }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, reason: `Failed to read image '${filePath}': ${detail}` }
    }
  }

  get(id: number): ComposerImageAttachment | undefined {
    return this.attachments.get(id)
  }

  list(): ReadonlyArray<ComposerImageAttachment> {
    return [...this.attachments.values()]
  }

  extractReferencedAttachments(composerText: string): ReadonlyArray<ChatImageAttachment> {
    if (this.attachments.size === 0) return []
    const seen = new Set<number>()
    const result: Array<ChatImageAttachment> = []
    IMAGE_TOKEN_REGEX.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = IMAGE_TOKEN_REGEX.exec(composerText)) !== null) {
      const id = Number.parseInt(match[1] ?? "", 10)
      if (seen.has(id)) continue
      const att = this.attachments.get(id)
      if (att) {
        seen.add(id)
        const diskPath = att.sourcePath ?? att.cachedPath
        result.push({
          mediaType: att.mediaType,
          dataBase64: att.dataBase64,
          label: att.token,
          ...(diskPath ? { sourcePath: diskPath } : {}),
          ...(att.width !== undefined ? { width: att.width } : {}),
          ...(att.height !== undefined ? { height: att.height } : {})
        })
      }
    }
    return result
  }

  /** Remove image attachments whose `[Image #N]` tokens were deleted from `composerText`. */
  pruneUnreferenced(composerText: string): number {
    const activeIds = new Set(
      findComposerPillSpans(composerText)
        .filter((s) => s.kind === "image")
        .map((s) => s.id)
    )
    let pruned = 0
    for (const id of [...this.attachments.keys()]) {
      if (!activeIds.has(id)) {
        this.attachments.delete(id)
        pruned += 1
      }
    }
    return pruned
  }

  snapshot(): ReadonlyArray<ComposerImageAttachment> {
    return [...this.attachments.values()]
  }

  restoreSnapshot(entries: ReadonlyArray<ComposerImageAttachment>): void {
    this.attachments.clear()
    for (const entry of entries) {
      this.attachments.set(entry.id, entry)
      const storedPath = entry.sourcePath ?? entry.cachedPath
      if (storedPath) {
        this.rememberStoredPath(entry.id, storedPath)
      }
      if (entry.id >= this.nextId) {
        this.nextId = entry.id + 1
      }
    }
  }

  clear(): void {
    this.attachments.clear()
  }
}

// ============================================================================
// 2b. Drag-and-Drop Path Unescaping & Unified Paste Handler (incl. Empty Cmd+V)
// ============================================================================

export interface DraggedFileEntry {
  readonly rawToken: string
  readonly resolvedPath: string
  readonly displayPath: string
  readonly isImage: boolean
}

export function isImageFilePath(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}

/**
 * Unescapes a single dragged file path pasted by macOS Terminal, iTerm2, Ghostty,
 * Kitty, VS Code, or Linux/Windows terminals (handles single/double quotes, `file://`
 * URIs, and POSIX backslash escapes like `my\ file\ \(1\).png`).
 */
export function unescapeDraggedPath(raw: string): string {
  let s = raw.trim()
  if (s.length === 0) return ""

  // Strip matching outer quotes
  if (
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2) ||
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2)
  ) {
    const quote = s[0]
    s = s.slice(1, -1)
    if (quote === '"') {
      s = s.replace(/\\(["\\$`])/g, "$1")
    }
    return s
  }

  // Decode file:// URI
  if (s.startsWith("file://")) {
    try {
      const url = new URL(s)
      s = decodeURIComponent(url.pathname)
      if (process.platform === "win32" && /^\/[A-Za-z]:/.test(s)) {
        s = s.slice(1)
      }
      return s
    } catch {
      // fall through
    }
  }

  // Unescape POSIX shell backslash escapes (`\ `, `\(`, `\)`, `\&`, `\'`, etc.)
  // while preserving Windows drive paths like `C:\Users\name\file.png`
  if (/^[A-Za-z]:\\/.test(s)) {
    return s
  }
  return s.replace(/\\(.)/g, "$1")
}

/**
 * Splits a multi-file terminal drag-and-drop payload into individual path tokens
 * while keeping quoted segments and backslash-escaped spaces intact.
 */
export function splitDraggedPathTokens(rawPaste: string): ReadonlyArray<string> {
  const trimmed = rawPaste.trim()
  if (trimmed.length === 0) return []
  const tokens: Array<string> = []
  let current = ""
  let inQuote: "'" | '"' | null = null
  let escaped = false

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (escaped) {
      current += `\\${ch}`
      escaped = false
      continue
    }
    if (inQuote) {
      current += ch
      if (ch === "\\" && inQuote === '"') {
        escaped = true
      } else if (ch === inQuote) {
        inQuote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      inQuote = ch
      current += ch
      continue
    }
    if (ch === "\\" && !/^[A-Za-z]:\\/.test(current)) {
      escaped = true
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (escaped) current += "\\"
  if (current.length > 0) tokens.push(current)
  return tokens
}

function resolveWithMacOsScreenshotFallback(
  candidatePath: string,
  existsFn: (p: string) => boolean
): string | undefined {
  if (existsFn(candidatePath)) return candidatePath
  // macOS Sequoia/Sonoma screenshots use U+202F (narrow no-break space) before AM/PM
  const withNnbsp = candidatePath.replace(/ (AM|PM)(\.[A-Za-z0-9]+)$/i, "\u202f$1$2")
  if (withNnbsp !== candidatePath && existsFn(withNnbsp)) return withNnbsp
  const withoutNnbsp = candidatePath.replace(/\u202f/g, " ")
  if (withoutNnbsp !== candidatePath && existsFn(withoutNnbsp)) return withoutNnbsp
  return undefined
}

/**
 * Detects whether `rawPaste` consists strictly of one or more existing file paths
 * dragged onto the terminal. Returns `[]` if any token is not a real path.
 */
export function extractDraggedFilePaths(
  rawPaste: string,
  options: {
    readonly cwd?: string | undefined
    readonly existsSync?: ((p: string) => boolean) | undefined
    readonly isFileSync?: ((p: string) => boolean) | undefined
  } = {}
): ReadonlyArray<DraggedFileEntry> {
  const tokens = splitDraggedPathTokens(rawPaste)
  if (tokens.length === 0) return []
  const cwd = options.cwd ?? process.cwd()
  const existsFn =
    options.existsSync ??
    ((p: string) => {
      try {
        return fs.existsSync(p)
      } catch {
        return false
      }
    })
  const isFileFn =
    options.isFileSync ??
    ((p: string) => {
      try {
        return fs.statSync(p).isFile()
      } catch {
        return false
      }
    })

  const results: Array<DraggedFileEntry> = []
  for (const rawToken of tokens) {
    const unescaped = unescapeDraggedPath(rawToken)
    if (unescaped.length === 0) return []
    const looksLikePath =
      unescaped.startsWith("/") ||
      unescaped.startsWith("~/") ||
      unescaped.startsWith("./") ||
      unescaped.startsWith("../") ||
      /^[A-Za-z]:\\/.test(unescaped) ||
      unescaped.includes("/")
    if (!looksLikePath) return []

    const expanded = unescaped.startsWith("~/")
      ? path.join(os.homedir(), unescaped.slice(2))
      : path.isAbsolute(unescaped)
        ? unescaped
        : path.resolve(cwd, unescaped)

    const existing = resolveWithMacOsScreenshotFallback(expanded, existsFn)
    if (!existing || !isFileFn(existing)) return []

    const rel = path.relative(cwd, existing)
    const insideCwd = rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
    results.push({
      rawToken,
      resolvedPath: existing,
      displayPath: insideCwd ? rel : existing,
      isImage: isImageFilePath(existing)
    })
  }
  return results
}

export type HandleComposerPasteResult =
  | {
      readonly kind: "image"
      readonly textToInsert: string
      readonly attachments: ReadonlyArray<ComposerImageAttachment>
    }
  | {
      readonly kind: "files"
      readonly textToInsert: string
      readonly files: ReadonlyArray<DraggedFileEntry>
      readonly attachments: ReadonlyArray<ComposerImageAttachment>
    }
  | {
      readonly kind: "text"
      readonly collapsed: boolean
      readonly textToInsert: string
      readonly entry?: StoredPasteEntry | undefined
    }
  | {
      readonly kind: "noop"
      readonly textToInsert: ""
      readonly reason?: string | undefined
    }

/**
 * Unified paste pipeline handling:
 * 1. Empty bracketed paste (`Cmd+V` with image on clipboard) -> auto-attaches `[Image #N]`
 * 2. Dragged file/image paths -> unescapes paths & auto-attaches image files as `[Image #N]`
 * 3. Normal or large text paste -> normalizes & collapses via `PasteRegistry`
 */
export async function handleComposerPaste(
  rawPastedText: string,
  options: {
    readonly pasteRegistry: PasteRegistry
    readonly imageRegistry: ImageAttachmentRegistry
    readonly cwd?: string | undefined
    readonly existsSync?: ((p: string) => boolean) | undefined
    readonly isFileSync?: ((p: string) => boolean) | undefined
  }
): Promise<HandleComposerPasteResult> {
  // 1. Empty Cmd+V bracketed paste -> attempt clipboard image read
  if (rawPastedText.length === 0) {
    const clip = await options.imageRegistry.pasteFromClipboard()
    if (clip.ok) {
      return {
        kind: "image",
        textToInsert: `${clip.attachment.token} `,
        attachments: [clip.attachment]
      }
    }
    return { kind: "noop", textToInsert: "", reason: clip.reason }
  }

  // 2. Drag-and-drop file/image paths
  const dragged = extractDraggedFilePaths(rawPastedText, {
    cwd: options.cwd,
    existsSync: options.existsSync,
    isFileSync: options.isFileSync
  })
  if (dragged.length > 0) {
    const parts: Array<string> = []
    const attachments: Array<ComposerImageAttachment> = []
    for (const entry of dragged) {
      if (entry.isImage) {
        const res = await options.imageRegistry.attachImageFile(entry.resolvedPath)
        if (res.ok) {
          attachments.push(res.attachment)
          parts.push(res.attachment.token)
          continue
        }
      }
      const needsQuotes = /\s/.test(entry.displayPath)
      parts.push(needsQuotes ? `@"${entry.displayPath}"` : `@${entry.displayPath}`)
    }
    return {
      kind: "files",
      textToInsert: `${parts.join(" ")} `,
      files: dragged,
      attachments
    }
  }

  // 2b. macOS vanished temporary screenshot path fallback -> read image from clipboard
  if (
    process.platform === "darwin" &&
    /\/TemporaryItems\/.*screencaptureui.*\/Screenshot/i.test(rawPastedText)
  ) {
    const clip = await options.imageRegistry.pasteFromClipboard()
    if (clip.ok) {
      return {
        kind: "image",
        textToInsert: `${clip.attachment.token} `,
        attachments: [clip.attachment]
      }
    }
  }

  // 2c. Mixed paste containing existing image file path(s) alongside non-image text
  const mixedTokens = splitDraggedPathTokens(rawPastedText)
  if (mixedTokens.length > 1) {
    const cwd = options.cwd ?? process.cwd()
    const existsFn =
      options.existsSync ??
      ((p: string) => {
        try {
          return fs.existsSync(p)
        } catch {
          return false
        }
      })
    const isFileFn =
      options.isFileSync ??
      ((p: string) => {
        try {
          return fs.statSync(p).isFile()
        } catch {
          return false
        }
      })
    const mixedFiles: Array<DraggedFileEntry> = []
    const mixedAttachments: Array<ComposerImageAttachment> = []
    const nonImageTokens: Array<string> = []
    const imageTokens: Array<string> = []
    for (const rawToken of mixedTokens) {
      const unescaped = unescapeDraggedPath(rawToken)
      const looksLikePath =
        unescaped.startsWith("/") ||
        unescaped.startsWith("~/") ||
        unescaped.startsWith("./") ||
        unescaped.startsWith("../") ||
        /^[A-Za-z]:\\/.test(unescaped)
      if (looksLikePath && isImageFilePath(unescaped)) {
        const expanded = unescaped.startsWith("~/")
          ? path.join(os.homedir(), unescaped.slice(2))
          : path.isAbsolute(unescaped)
            ? unescaped
            : path.resolve(cwd, unescaped)
        const existing = resolveWithMacOsScreenshotFallback(expanded, existsFn)
        if (existing && isFileFn(existing)) {
          const attached = await options.imageRegistry.attachImageFile(existing)
          if (attached.ok) {
            const rel = path.relative(cwd, existing)
            const insideCwd = rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
            mixedFiles.push({
              rawToken,
              resolvedPath: existing,
              displayPath: insideCwd ? rel : existing,
              isImage: true
            })
            mixedAttachments.push(attached.attachment)
            imageTokens.push(attached.attachment.token)
            continue
          }
        }
      }
      nonImageTokens.push(rawToken)
    }
    if (mixedAttachments.length > 0) {
      const remainder = nonImageTokens.join(" ").trim()
      const textToInsert =
        remainder.length > 0
          ? `${imageTokens.join(" ")} ${remainder}`
          : `${imageTokens.join(" ")} `
      return {
        kind: "files",
        textToInsert,
        files: mixedFiles,
        attachments: mixedAttachments
      }
    }
  }

  // 3. Regular / large text paste
  const registered = options.pasteRegistry.registerPaste(rawPastedText)
  return {
    kind: "text",
    collapsed: registered.collapsed,
    textToInsert: registered.textToInsert,
    ...(registered.entry ? { entry: registered.entry } : {})
  }
}

// ============================================================================
// 3. External `$EDITOR` Handoff (`Ctrl+G`) with GUI `-w`/`--wait` & Pill Round-Trip
// ============================================================================

export type ExternalEditorRunner = (
  editorCmd: string,
  filePath: string
) => { readonly exitCode: number; readonly error?: string | undefined }

export interface ExternalEditorResult {
  readonly ok: boolean
  readonly text: string
  readonly changed: boolean
  readonly editor: string
  readonly error?: string | undefined
}

const GUI_EDITOR_WAIT_FLAGS: Readonly<Record<string, "-w" | "--wait">> = {
  code: "-w",
  "code-insiders": "-w",
  cursor: "-w",
  codium: "-w",
  vscodium: "-w",
  windsurf: "-w",
  mate: "-w",
  bbedit: "-w",
  subl: "--wait",
  sublime_text: "--wait",
  zed: "--wait",
  atom: "--wait",
  fleet: "--wait",
  nova: "--wait"
}

function splitEditorCommand(editorCmd: string): Array<string> {
  const parts: Array<string> = []
  let current = ""
  let quote: "'" | '"' | null = null
  for (let i = 0; i < editorCmd.length; i += 1) {
    const ch = editorCmd[i]!
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        parts.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) parts.push(current)
  return parts
}

/**
 * Automatically injects `-w` or `--wait` for known GUI editors (VS Code, Cursor,
 * Sublime, Zed, Windsurf, Atom, etc.) unless a wait flag is already specified.
 * Leaves terminal editors (`vi`, `vim`, `nvim`, `nano`, `emacs`, `hx`, etc.) unchanged.
 */
export function normalizeExternalEditorCommand(editorCmd: string): string {
  const trimmed = editorCmd.trim()
  if (trimmed.length === 0) return trimmed
  const parts = splitEditorCommand(trimmed)
  const bin = parts[0]
  if (!bin) return trimmed
  const baseName = path
    .basename(bin)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|sh)$/i, "")
  const waitFlag = GUI_EDITOR_WAIT_FLAGS[baseName]
  if (!waitFlag) return trimmed
  const args = parts.slice(1)
  if (args.includes("-w") || args.includes("--wait")) {
    return trimmed
  }
  return `${trimmed} ${waitFlag}`
}

export function resolveExternalEditorCommand(
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const raw = (env.VISUAL ?? env.EDITOR ?? "").trim()
  if (raw.length > 0) return normalizeExternalEditorCommand(raw)
  return process.platform === "win32" ? "notepad" : "vi"
}

function defaultExternalEditorRunner(
  editorCmd: string,
  filePath: string
): { readonly exitCode: number; readonly error?: string | undefined } {
  const parts = splitEditorCommand(editorCmd)
  const bin = parts[0] ?? "vi"
  const args = [...parts.slice(1), filePath]
  const res = spawnSync(bin, args, { stdio: "inherit" })
  if (res.error) {
    return { exitCode: 1, error: res.error.message }
  }
  return { exitCode: res.status ?? 0 }
}

function recollapseUnchangedPastes(
  editedText: string,
  usedEntries: ReadonlyArray<StoredPasteEntry>
): string {
  if (usedEntries.length === 0) return editedText
  // Replace longest paste bodies first to avoid partial substring collisions
  const sorted = [...usedEntries].sort((a, b) => b.content.length - a.content.length)
  let result = editedText
  for (const entry of sorted) {
    if (entry.content.length === 0) continue
    if (result.includes(entry.content)) {
      result = result.split(entry.content).join(entry.token)
    }
  }
  return result
}

export function openInExternalEditor(
  initialText: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly tmpDir?: string | undefined
    readonly runner?: ExternalEditorRunner | undefined
    readonly pasteRegistry?: PasteRegistry | undefined
    readonly onBeforeSpawn?: (() => void) | undefined
    readonly onAfterSpawn?: (() => void) | undefined
  } = {}
): ExternalEditorResult {
  const editor = resolveExternalEditorCommand(options.env)
  const tmpRoot = options.tmpDir ?? os.tmpdir()
  const tmpFile = path.join(
    tmpRoot,
    `psionic-draft-${crypto.randomBytes(6).toString("hex")}.md`
  )
  const expandedPayload = options.pasteRegistry
    ? options.pasteRegistry.expandTextWithMap(initialText, { nonceFence: false })
    : { expanded: initialText, usedEntries: [] }
  const textWritten = expandedPayload.expanded

  try {
    fs.writeFileSync(tmpFile, textWritten, { encoding: "utf8", mode: 0o600 })
    const run = options.runner ?? defaultExternalEditorRunner
    options.onBeforeSpawn?.()
    let outcome: { readonly exitCode: number; readonly error?: string | undefined }
    try {
      outcome = run(editor, tmpFile)
    } finally {
      options.onAfterSpawn?.()
    }
    if (outcome.exitCode !== 0 || outcome.error) {
      return {
        ok: false,
        text: initialText,
        changed: false,
        editor,
        error: outcome.error ?? `Editor '${editor}' exited with status ${outcome.exitCode}.`
      }
    }
    const edited = fs.existsSync(tmpFile) ? fs.readFileSync(tmpFile, "utf8") : textWritten
    const trimmedTrailingNewline =
      edited.endsWith("\n") && !textWritten.endsWith("\n") ? edited.slice(0, -1) : edited
    const finalText = options.pasteRegistry
      ? recollapseUnchangedPastes(trimmedTrailingNewline, expandedPayload.usedEntries)
      : trimmedTrailingNewline
    return {
      ok: true,
      text: finalText,
      changed: finalText !== initialText,
      editor
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      text: initialText,
      changed: false,
      editor,
      error: `Failed to open external editor '${editor}': ${detail}`
    }
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
    } catch {
      // ignore temp cleanup failure
    }
  }
}

// ============================================================================
// 4. 10-Slot Emacs Kill-Ring (`ComposerKillRing`: `Ctrl+Y` Yank / `Alt+Y` Yank-Pop)
// ============================================================================

export const MAX_KILL_RING_SLOTS = 10

export interface KillRingEditResult {
  readonly text: string
  readonly cursor: number
  readonly killedOrYanked: string
}

export class ComposerKillRing {
  private readonly slots: Array<string> = []
  private readonly maxSlots: number
  private lastActionWasKill = false
  private lastYankSpan?:
    | { readonly start: number; readonly end: number; readonly slotIndex: number }
    | undefined

  constructor(maxSlots: number = MAX_KILL_RING_SLOTS) {
    this.maxSlots = Math.max(1, maxSlots)
  }

  get size(): number {
    return this.slots.length
  }

  list(): ReadonlyArray<string> {
    return [...this.slots]
  }

  peek(index: number = 0): string | undefined {
    return this.slots[index]
  }

  /**
   * Call on any non-kill/non-yank composer keystroke so subsequent kills start
   * a fresh ring slot and `Alt+Y` yank-pop is no longer active.
   */
  breakAccumulation(): void {
    this.lastActionWasKill = false
    this.lastYankSpan = undefined
  }

  kill(
    killedText: string,
    direction: "append" | "prepend" = "append",
    options?: { readonly accumulate?: boolean | undefined }
  ): void {
    if (killedText.length === 0) return
    this.lastYankSpan = undefined
    const shouldAccumulate = options?.accumulate ?? this.lastActionWasKill
    if (shouldAccumulate && this.slots.length > 0) {
      const current = this.slots[0]!
      this.slots[0] = direction === "prepend" ? `${killedText}${current}` : `${current}${killedText}`
    } else {
      this.slots.unshift(killedText)
      if (this.slots.length > this.maxSlots) {
        this.slots.length = this.maxSlots
      }
    }
    this.lastActionWasKill = true
  }

  /** `Ctrl+K`: kill from cursor to end of current logical line (or the `\n` if already at EOL). */
  killToEol(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos >= bufferText.length) {
      return { text: bufferText, cursor: pos, killedOrYanked: "" }
    }
    const nl = bufferText.indexOf("\n", pos)
    const end = nl === -1 ? bufferText.length : nl === pos ? pos + 1 : nl
    const killed = bufferText.slice(pos, end)
    this.kill(killed, "append")
    return {
      text: `${bufferText.slice(0, pos)}${bufferText.slice(end)}`,
      cursor: pos,
      killedOrYanked: killed
    }
  }

  /** `Ctrl+U`: kill from start of current logical line back to cursor. */
  killToBol(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos <= 0) {
      return { text: bufferText, cursor: 0, killedOrYanked: "" }
    }
    const prevNl = bufferText.lastIndexOf("\n", pos - 1)
    const start = prevNl === -1 ? 0 : prevNl + 1 === pos ? prevNl : prevNl + 1
    const killed = bufferText.slice(start, pos)
    this.kill(killed, "prepend")
    return {
      text: `${bufferText.slice(0, start)}${bufferText.slice(pos)}`,
      cursor: start,
      killedOrYanked: killed
    }
  }

  /** `Ctrl+W` / `Alt+Backspace`: kill previous word backwards from cursor (atomic over pills). */
  killWordBackward(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos <= 0) return { text: bufferText, cursor: 0, killedOrYanked: "" }
    let start = pos
    while (start > 0 && /\s/.test(bufferText[start - 1]!)) start -= 1
    while (start > 0 && !/\s/.test(bufferText[start - 1]!)) start -= 1
    start = snapOffsetOutOfPill(bufferText, start, "start")
    const killed = bufferText.slice(start, pos)
    this.kill(killed, "prepend")
    return {
      text: `${bufferText.slice(0, start)}${bufferText.slice(pos)}`,
      cursor: start,
      killedOrYanked: killed
    }
  }

  /** `Alt+D`: kill next word forward from cursor (atomic over pills). */
  killWordForward(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos >= bufferText.length) return { text: bufferText, cursor: pos, killedOrYanked: "" }
    let end = pos
    while (end < bufferText.length && /\s/.test(bufferText[end]!)) end += 1
    while (end < bufferText.length && !/\s/.test(bufferText[end]!)) end += 1
    end = snapOffsetOutOfPill(bufferText, end, "end")
    const killed = bufferText.slice(pos, end)
    this.kill(killed, "append")
    return {
      text: `${bufferText.slice(0, pos)}${bufferText.slice(end)}`,
      cursor: pos,
      killedOrYanked: killed
    }
  }

  /** `Ctrl+Y`: yank most recently killed text at `cursor`. */
  yank(bufferText: string, cursor: number): KillRingEditResult | undefined {
    if (this.slots.length === 0) return undefined
    const yanked = this.slots[0]!
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    const nextText = `${bufferText.slice(0, pos)}${yanked}${bufferText.slice(pos)}`
    const nextCursor = pos + yanked.length
    this.lastActionWasKill = false
    this.lastYankSpan = { start: pos, end: nextCursor, slotIndex: 0 }
    return { text: nextText, cursor: nextCursor, killedOrYanked: yanked }
  }

  /**
   * `Alt+Y` (`Meta+Y`): immediately following `yank()` or `yankPop()`, replaces
   * the just-yanked span in-place with the next older kill-ring entry (wrapping).
   */
  yankPop(bufferText: string, cursor: number): KillRingEditResult | undefined {
    if (!this.lastYankSpan || this.slots.length === 0) return undefined
    const { start, end, slotIndex } = this.lastYankSpan
    if (cursor !== end || start < 0 || end > bufferText.length) {
      this.lastYankSpan = undefined
      return undefined
    }
    const nextSlotIdx = (slotIndex + 1) % this.slots.length
    const replacement = this.slots[nextSlotIdx]!
    const nextText = `${bufferText.slice(0, start)}${replacement}${bufferText.slice(end)}`
    const nextCursor = start + replacement.length
    this.lastActionWasKill = false
    this.lastYankSpan = { start, end: nextCursor, slotIndex: nextSlotIdx }
    return { text: nextText, cursor: nextCursor, killedOrYanked: replacement }
  }

  clear(): void {
    this.slots.length = 0
    this.lastActionWasKill = false
    this.lastYankSpan = undefined
  }
}

// ============================================================================
// 5. Auto-Restoring Draft Stash (`PromptStash`, `Ctrl+S`)
// ============================================================================

export interface StashedDraftSnapshot {
  readonly text: string
  readonly cursorOffset?: number | undefined
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
  readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
  readonly autoRestoreAfterSubmit?: boolean | undefined
}

export type PromptStashToggleResult =
  | { readonly action: "empty"; readonly text: string }
  | { readonly action: "stashed"; readonly text: string; readonly stashed: string }
  | { readonly action: "restored"; readonly text: string; readonly snapshot?: StashedDraftSnapshot | undefined }
  | {
      readonly action: "swapped"
      readonly text: string
      readonly stashed: string
      readonly snapshot?: StashedDraftSnapshot | undefined
    }

export class PromptStash {
  private stashedDraft: string | undefined
  private stashedSnapshot: StashedDraftSnapshot | undefined

  hasStash(): boolean {
    return this.stashedDraft !== undefined && this.stashedDraft.length > 0
  }

  peek(): string | undefined {
    return this.stashedDraft
  }

  peekSnapshot(): StashedDraftSnapshot | undefined {
    return this.stashedSnapshot
  }

  formatStashNotice(): string {
    if (!this.hasStash()) return ""
    return "› Stashed (auto-restores after submit)"
  }

  stash(draft: string): boolean {
    if (draft.trim().length === 0) return false
    this.stashedDraft = draft
    this.stashedSnapshot = { text: draft, autoRestoreAfterSubmit: true }
    return true
  }

  stashSnapshot(snapshot: StashedDraftSnapshot): boolean {
    const hasContent =
      snapshot.text.trim().length > 0 || (snapshot.images !== undefined && snapshot.images.length > 0)
    if (!hasContent) return false
    this.stashedDraft = snapshot.text
    this.stashedSnapshot = {
      ...snapshot,
      autoRestoreAfterSubmit: snapshot.autoRestoreAfterSubmit ?? true
    }
    return true
  }

  pop(): string | undefined {
    const value = this.stashedDraft
    this.stashedDraft = undefined
    this.stashedSnapshot = undefined
    return value
  }

  popSnapshot(): StashedDraftSnapshot | undefined {
    const snap = this.stashedSnapshot
    this.stashedDraft = undefined
    this.stashedSnapshot = undefined
    return snap
  }

  /**
   * Called after submitting the next prompt/command: if a stashed draft has
   * `autoRestoreAfterSubmit !== false`, pops and returns it for immediate restore
   * into the composer (including cursor offset, paste pills, and image attachments).
   */
  consumeAutoRestore(): StashedDraftSnapshot | undefined {
    if (!this.stashedSnapshot) return undefined
    if (this.stashedSnapshot.autoRestoreAfterSubmit === false) return undefined
    return this.popSnapshot()
  }

  toggle(currentDraft: string, currentMetadata?: Omit<StashedDraftSnapshot, "text">): PromptStashToggleResult {
    const hasCurrent =
      currentDraft.trim().length > 0 ||
      (currentMetadata?.images !== undefined && currentMetadata.images.length > 0)
    const existing = this.stashedDraft
    const existingSnap = this.stashedSnapshot
    const hasRichMetadata = currentMetadata !== undefined

    if (!hasCurrent && existing !== undefined) {
      this.stashedDraft = undefined
      this.stashedSnapshot = undefined
      return hasRichMetadata && existingSnap
        ? { action: "restored", text: existing, snapshot: existingSnap }
        : { action: "restored", text: existing }
    }
    if (hasCurrent && existing === undefined) {
      this.stashedDraft = currentDraft
      this.stashedSnapshot = {
        text: currentDraft,
        ...(currentMetadata ?? {}),
        autoRestoreAfterSubmit: currentMetadata?.autoRestoreAfterSubmit ?? true
      }
      return { action: "stashed", text: "", stashed: currentDraft }
    }
    if (hasCurrent && existing !== undefined) {
      this.stashedDraft = currentDraft
      this.stashedSnapshot = {
        text: currentDraft,
        ...(currentMetadata ?? {}),
        autoRestoreAfterSubmit: currentMetadata?.autoRestoreAfterSubmit ?? true
      }
      return hasRichMetadata && existingSnap
        ? { action: "swapped", text: existing, stashed: currentDraft, snapshot: existingSnap }
        : { action: "swapped", text: existing, stashed: currentDraft }
    }
    return { action: "empty", text: currentDraft }
  }

  clear(): void {
    this.stashedDraft = undefined
    this.stashedSnapshot = undefined
  }
}

// ============================================================================
// 6. Debounced Composer Undo / Redo Stack (`ComposerUndoStack`, `Ctrl+_`)
// ============================================================================

export const DEFAULT_UNDO_DEBOUNCE_MS = 500

export interface ComposerSnapshot {
  readonly text: string
  readonly cursor: number
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
  readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
  readonly timestamp?: number | undefined
}

export interface ComposerUndoStackOptions {
  readonly maxEntries?: number | undefined
  readonly debounceMs?: number | undefined
  readonly now?: (() => number) | undefined
}

export interface RecordUndoOptions {
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
  readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
  readonly force?: boolean | undefined
  readonly debounceMs?: number | undefined
  readonly nowMs?: number | undefined
}

export class ComposerUndoStack {
  private readonly undoEntries: Array<ComposerSnapshot> = []
  private readonly redoEntries: Array<ComposerSnapshot> = []
  private readonly maxEntries: number
  private readonly debounceMs: number
  private readonly now: () => number
  private lastRecordedAt = 0

  constructor(maxEntriesOrOptions: number | ComposerUndoStackOptions = 100) {
    if (typeof maxEntriesOrOptions === "number") {
      this.maxEntries = Math.max(1, maxEntriesOrOptions)
      this.debounceMs = 0
      this.now = Date.now
    } else {
      this.maxEntries = Math.max(1, maxEntriesOrOptions.maxEntries ?? 100)
      this.debounceMs = Math.max(0, maxEntriesOrOptions.debounceMs ?? 0)
      this.now = maxEntriesOrOptions.now ?? Date.now
    }
  }

  record(text: string, cursor: number = text.length, options?: RecordUndoOptions): void {
    const top = this.undoEntries[this.undoEntries.length - 1]
    const hasPills =
      (options?.pastes !== undefined && options.pastes.length > 0) ||
      (options?.images !== undefined && options.images.length > 0)
    const effectiveDebounce = options?.debounceMs ?? this.debounceMs
    const timestamp = options?.nowMs ?? this.now()

    if (
      top &&
      top.text === text &&
      (options?.pastes === undefined || top.pastes?.length === options.pastes.length) &&
      (options?.images === undefined || top.images?.length === options.images.length)
    ) {
      return
    }

    const snapshot: ComposerSnapshot =
      options?.pastes !== undefined || options?.images !== undefined
        ? {
            text,
            cursor,
            ...(options.pastes !== undefined ? { pastes: [...options.pastes] } : {}),
            ...(options.images !== undefined ? { images: [...options.images] } : {}),
            timestamp
          }
        : effectiveDebounce > 0
          ? { text, cursor, timestamp }
          : { text, cursor }

    // Coalesce rapid character-by-character typing within the debounce window
    if (
      !options?.force &&
      !hasPills &&
      effectiveDebounce > 0 &&
      this.undoEntries.length > 0 &&
      this.lastRecordedAt > 0 &&
      timestamp - this.lastRecordedAt < effectiveDebounce
    ) {
      this.undoEntries[this.undoEntries.length - 1] = snapshot
      this.lastRecordedAt = timestamp
      this.redoEntries.length = 0
      return
    }

    this.undoEntries.push(snapshot)
    if (this.undoEntries.length > this.maxEntries) {
      this.undoEntries.shift()
    }
    this.lastRecordedAt = timestamp
    this.redoEntries.length = 0
  }

  /**
   * Convenience method that defaults to `DEFAULT_UNDO_DEBOUNCE_MS` (500ms) and
   * automatically captures `PasteRegistry` / `ImageAttachmentRegistry` pill state.
   */
  recordDebounced(
    text: string,
    cursor: number,
    options?: {
      readonly pasteRegistry?: PasteRegistry | undefined
      readonly imageRegistry?: ImageAttachmentRegistry | undefined
      readonly force?: boolean | undefined
      readonly debounceMs?: number | undefined
      readonly nowMs?: number | undefined
    }
  ): void {
    this.record(text, cursor, {
      debounceMs: options?.debounceMs ?? (this.debounceMs > 0 ? this.debounceMs : DEFAULT_UNDO_DEBOUNCE_MS),
      force: options?.force,
      nowMs: options?.nowMs,
      ...(options?.pasteRegistry ? { pastes: options.pasteRegistry.snapshot() } : {}),
      ...(options?.imageRegistry ? { images: options.imageRegistry.snapshot() } : {})
    })
  }

  canUndo(): boolean {
    return this.undoEntries.length > 0
  }

  canRedo(): boolean {
    return this.redoEntries.length > 0
  }

  undo(
    currentText: string,
    currentCursor: number = currentText.length,
    currentState?: {
      readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
      readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
    }
  ): ComposerSnapshot | undefined {
    while (this.undoEntries.length > 0) {
      const prev = this.undoEntries.pop()!
      if (prev.text === currentText && prev.pastes === undefined && prev.images === undefined) {
        continue
      }
      this.redoEntries.push(
        currentState?.pastes !== undefined || currentState?.images !== undefined
          ? {
              text: currentText,
              cursor: currentCursor,
              ...(currentState.pastes !== undefined ? { pastes: [...currentState.pastes] } : {}),
              ...(currentState.images !== undefined ? { images: [...currentState.images] } : {})
            }
          : { text: currentText, cursor: currentCursor }
      )
      this.lastRecordedAt = 0
      return prev
    }
    return undefined
  }

  redo(
    currentText: string,
    currentCursor: number = currentText.length,
    currentState?: {
      readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
      readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
    }
  ): ComposerSnapshot | undefined {
    const next = this.redoEntries.pop()
    if (!next) return undefined
    this.undoEntries.push(
      currentState?.pastes !== undefined || currentState?.images !== undefined
        ? {
            text: currentText,
            cursor: currentCursor,
            ...(currentState.pastes !== undefined ? { pastes: [...currentState.pastes] } : {}),
            ...(currentState.images !== undefined ? { images: [...currentState.images] } : {})
          }
        : { text: currentText, cursor: currentCursor }
    )
    this.lastRecordedAt = 0
    return next
  }

  clear(): void {
    this.undoEntries.length = 0
    this.redoEntries.length = 0
    this.lastRecordedAt = 0
  }
}

// ============================================================================
// 7. Incremental `Ctrl+R` Reverse History Search (`ReverseHistorySearch`)
// ============================================================================

export interface ReverseHistorySearchState {
  readonly active: boolean
  readonly query: string
  readonly originalDraft: string
  readonly matchIndex: number
  readonly matches: ReadonlyArray<string>
  readonly currentMatch: string | undefined
  readonly matchOffset: number
}

export class ReverseHistorySearch {
  private active = false
  private query = ""
  private originalDraft = ""
  private history: ReadonlyArray<string> = []
  private matches: ReadonlyArray<string> = []
  private matchIndex = 0

  isActive(): boolean {
    return this.active
  }

  start(historyEntries: ReadonlyArray<string>, currentDraft: string): ReverseHistorySearchState {
    this.active = true
    this.query = ""
    this.originalDraft = currentDraft
    // Store newest-first for intuitive Ctrl+R reverse traversal
    this.history = [...historyEntries].reverse()
    this.recomputeMatches()
    return this.getState()
  }

  setQuery(query: string): ReverseHistorySearchState {
    this.query = query
    this.matchIndex = 0
    this.recomputeMatches()
    return this.getState()
  }

  appendChar(ch: string): ReverseHistorySearchState {
    return this.setQuery(this.query + ch)
  }

  backspace(): ReverseHistorySearchState {
    if (this.query.length === 0) return this.getState()
    return this.setQuery(this.query.slice(0, -1))
  }

  /** Cycle backwards to the next older matching prompt (repeated `Ctrl+R`). */
  nextMatch(): ReverseHistorySearchState {
    if (this.matches.length === 0) return this.getState()
    this.matchIndex = (this.matchIndex + 1) % this.matches.length
    return this.getState()
  }

  /** Cycle forwards to a newer matching prompt (`Ctrl+S` / down). */
  prevMatch(): ReverseHistorySearchState {
    if (this.matches.length === 0) return this.getState()
    this.matchIndex = (this.matchIndex - 1 + this.matches.length) % this.matches.length
    return this.getState()
  }

  accept(): string {
    const chosen = this.matches[this.matchIndex] ?? this.originalDraft
    this.reset()
    return chosen
  }

  /** Accept the current match for editing and return both text and cursor offset at the match. */
  acceptForEdit(): { readonly text: string; readonly cursorOffset: number } {
    const current = this.matches[this.matchIndex]
    const offset = this.computeMatchOffset(current)
    const text = current ?? this.originalDraft
    this.reset()
    return { text, cursorOffset: current ? offset : text.length }
  }

  cancel(): string {
    const draft = this.originalDraft
    this.reset()
    return draft
  }

  getState(): ReverseHistorySearchState {
    const currentMatch = this.matches[this.matchIndex]
    return {
      active: this.active,
      query: this.query,
      originalDraft: this.originalDraft,
      matchIndex: this.matchIndex,
      matches: this.matches,
      currentMatch,
      matchOffset: this.computeMatchOffset(currentMatch)
    }
  }

  formatPromptBar(): string {
    if (!this.active) return ""
    const current = this.matches[this.matchIndex]
    const countLabel =
      this.matches.length > 0 ? ` [${this.matchIndex + 1}/${this.matches.length}]` : " [no match]"
    const preview = current
      ? current.replace(/\s+/g, " ").trim().slice(0, 72)
      : "(no matching history entry)"
    return `(reverse-i-search)${countLabel} '${this.query}': ${preview}`
  }

  private computeMatchOffset(entry: string | undefined): number {
    if (!entry) return 0
    const needle = this.query.trim().toLowerCase()
    if (needle.length === 0) return entry.length
    const firstToken = needle.split(/\s+/)[0] ?? ""
    if (firstToken.length === 0) return entry.length
    const idx = entry.toLowerCase().indexOf(firstToken)
    return idx >= 0 ? idx : entry.length
  }

  private recomputeMatches(): void {
    const needle = this.query.trim().toLowerCase()
    if (needle.length === 0) {
      this.matches = this.history
      this.matchIndex = 0
      return
    }
    const tokens = needle.split(/\s+/).filter((t) => t.length > 0)
    this.matches = this.history.filter((entry) => {
      const lower = entry.toLowerCase()
      return tokens.every((tok) => lower.includes(tok))
    })
    this.matchIndex = 0
  }

  private reset(): void {
    this.active = false
    this.query = ""
    this.originalDraft = ""
    this.history = []
    this.matches = []
    this.matchIndex = 0
  }
}
