/**
 * Layer 2/3 — Contiguous concurrency-safe tool batching and `<persisted-output>`
 * disk spilling with KV-cache-stable `ContentReplacementState` (#14756).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EXECUTE_BATCH_SPILL_BUDGET, EXECUTE_BATCH_TOOL_NAME } from "../../tools/executeBatch.ts"
import { byteBoundary, graphemeTailStart } from "../../tools/workspaceTools.ts"
import {
  formatShapedInlineToolOutput,
  MAX_SHAPED_HEADER_CHARS,
  MAX_TSC_SHAPED_DIAGNOSTICS,
  shapeToolOutput,
  type ShapedRunnerKind,
  type ShapedToolOutputResult,
  type ShapeToolOutputInput
} from "./toolOutputShaper.ts"

export {
  byteBoundary,
  formatShapedInlineToolOutput,
  graphemeTailStart,
  MAX_SHAPED_HEADER_CHARS,
  MAX_TSC_SHAPED_DIAGNOSTICS,
  shapeToolOutput,
  type ShapedRunnerKind,
  type ShapedToolOutputResult,
  type ShapeToolOutputInput
}

export const MAX_TOOL_CONCURRENCY = 10

export const DEFAULT_INLINE_TOOL_OUTPUT_CHARS = 4_500
export const DEFAULT_BASH_INLINE_OUTPUT_CHARS = 6_000
export const DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS = 24_000
export const DEFAULT_SPILL_PREVIEW_HEAD_CHARS = 1_200
export const DEFAULT_SPILL_PREVIEW_TAIL_CHARS = 800
export const SPILL_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000 // 7 days
const SPILL_SWEEP_THROTTLE_MS = 60 * 60 * 1_000 // 1 hour
const SPILL_DIR_PREFIX = "psionic-code-spill-"
const MIN_SPILLABLE_CHARS = 512

export interface ToolCallBatch<TCall> {
  readonly mode: "parallel" | "serial"
  readonly concurrency: number
  readonly calls: ReadonlyArray<TCall>
}

/**
 * Partition an ordered list of tool calls into contiguous parallel batches for
 * concurrency-safe calls (each capped at `maxConcurrency`, default `MAX_TOOL_CONCURRENCY = 10`)
 * and single-item serial batches for non-concurrency-safe/mutating calls.
 *
 * Example: `[read, read, grep, edit, read, read]` -> `[parallel(3), serial(1), parallel(2)]`.
 * Preserves the exact original order when flattened back after batch execution.
 */
export function partitionToolCalls<TCall>(
  calls: ReadonlyArray<TCall>,
  isConcurrencySafe: (call: TCall) => boolean,
  maxConcurrency: number = MAX_TOOL_CONCURRENCY
): ReadonlyArray<ToolCallBatch<TCall>> {
  const cap = Math.max(1, Math.floor(maxConcurrency))
  const batches: Array<{
    readonly mode: "parallel" | "serial"
    concurrency: number
    readonly calls: Array<TCall>
  }> = []

  for (const call of calls) {
    if (isConcurrencySafe(call)) {
      const prev = batches[batches.length - 1]
      if (prev && prev.mode === "parallel") {
        prev.calls.push(call)
        prev.concurrency = Math.min(prev.calls.length, cap)
      } else {
        batches.push({
          mode: "parallel",
          concurrency: 1,
          calls: [call]
        })
      }
    } else {
      batches.push({
        mode: "serial",
        concurrency: 1,
        calls: [call]
      })
    }
  }

  return batches
}

export interface ContentReplacementRecord {
  readonly toolCallId: string
  readonly toolName: string
  readonly path: string
  readonly bytes: number
  readonly chars: number
  readonly envelope: string
}

/**
 * Tracks `toolCallId -> { path, bytes, chars, envelope }` so previously spilled
 * tool results remain byte-identical across turns and replays (preserving KV
 * prompt-cache prefixes) and can be cloned independently into child subagents.
 */
export class ContentReplacementState {
  private readonly records = new Map<string, ContentReplacementRecord>()
  private readonly seenIds = new Set<string>()

  constructor(
    initial?: ReadonlyMap<string, ContentReplacementRecord>,
    initialSeenIds?: ReadonlySet<string>
  ) {
    if (initial) {
      for (const [key, value] of initial) {
        this.records.set(key, value)
        this.seenIds.add(key)
      }
    }
    if (initialSeenIds) {
      for (const id of initialSeenIds) {
        this.seenIds.add(id)
      }
    }
  }

  get(toolCallId: string): ContentReplacementRecord | undefined {
    return this.records.get(toolCallId)
  }

  has(toolCallId: string): boolean {
    return this.records.has(toolCallId)
  }

  set(record: ContentReplacementRecord): void {
    this.records.set(record.toolCallId, record)
    this.seenIds.add(record.toolCallId)
  }

  markSeenToolCallId(toolCallId: string): void {
    if (toolCallId.length > 0) {
      this.seenIds.add(toolCallId)
    }
  }

  hasSeenToolCallId(toolCallId: string): boolean {
    return this.seenIds.has(toolCallId)
  }

  seenToolCallIds(): ReadonlyArray<string> {
    return [...this.seenIds]
  }

  size(): number {
    return this.records.size
  }

  entries(): ReadonlyArray<ContentReplacementRecord> {
    return [...this.records.values()]
  }

  /**
   * Return an independent clone for child subagent sessions so they inherit
   * parent replacement records and seen tool call IDs without mutating the parent.
   */
  clone(): ContentReplacementState {
    return new ContentReplacementState(this.records, this.seenIds)
  }

  clear(): void {
    this.records.clear()
    this.seenIds.clear()
  }
}

function sanitizeToken(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : fallback
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

export function resolveSpillDirectory(sessionId: string, baseTmpDir: string = os.tmpdir()): string {
  const safeSession = sanitizeToken(sessionId, "session")
  return path.join(baseTmpDir, `psionic-code-spill-${safeSession}`)
}

export function resolveInlineBudgetChars(toolName: string, override?: number): number {
  if (override !== undefined && Number.isFinite(override)) {
    return Math.max(128, Math.floor(override))
  }
  if (toolName === EXECUTE_BATCH_TOOL_NAME) {
    return EXECUTE_BATCH_SPILL_BUDGET.thresholdChars
  }
  if (toolName === "bash") {
    return DEFAULT_BASH_INLINE_OUTPUT_CHARS
  }
  return DEFAULT_INLINE_TOOL_OUTPUT_CHARS
}

/**
 * Produce a compact line-snapped, grapheme-safe head/tail preview for an oversized tool output.
 */
export function buildLineSnappedHeadTailPreview(
  text: string,
  headChars: number = DEFAULT_SPILL_PREVIEW_HEAD_CHARS,
  tailChars: number = DEFAULT_SPILL_PREVIEW_TAIL_CHARS
): string {
  const totalBytes = Buffer.byteLength(text, "utf8")
  if (text.length <= headChars + tailChars + 64 && totalBytes <= headChars + tailChars + 64) {
    return text
  }

  let headEnd = Math.min(byteBoundary(text, headChars), Math.min(headChars, text.length))
  headEnd = byteBoundary(
    text.slice(0, Math.min(text.length, headEnd + 16)),
    Buffer.byteLength(text.slice(0, headEnd), "utf8")
  )
  const lastNewlineInHead = text.lastIndexOf("\n", headEnd)
  if (lastNewlineInHead >= Math.floor(headEnd * 0.5) && lastNewlineInHead > 0) {
    headEnd = lastNewlineInHead
  }

  let tailStart = graphemeTailStart(text, Math.max(headEnd, text.length - tailChars))
  const firstNewlineInTail = text.indexOf("\n", tailStart)
  if (
    firstNewlineInTail >= 0 &&
    firstNewlineInTail < text.length - 1 &&
    text.length - firstNewlineInTail >= Math.floor(tailChars * 0.5)
  ) {
    tailStart = firstNewlineInTail + 1
  }

  if (tailStart <= headEnd) {
    return text.slice(0, byteBoundary(text, headChars + tailChars))
  }

  const head = text.slice(0, headEnd).trimEnd()
  const tail = text.slice(tailStart).trimStart()
  const omittedChars = Math.max(0, tailStart - headEnd)
  const middleSlice = text.slice(headEnd, tailStart)
  const omittedLines = middleSlice.length > 0 ? middleSlice.split("\n").length - 1 : 0
  const omittedNote =
    omittedLines > 0
      ? `... [${omittedLines} lines / ${omittedChars} chars omitted; full output persisted on disk] ...`
      : `... [${omittedChars} chars omitted; full output persisted on disk] ...`

  return `${head}\n${omittedNote}\n${tail}`
}

export interface SweepStaleSpillOptions {
  readonly baseTmpDir?: string | undefined
  readonly spillDir?: string | undefined
  readonly retentionMs?: number | undefined
  readonly nowMs?: number | undefined
}

export interface SweepStaleSpillResult {
  readonly deletedFiles: number
  readonly deletedDirs: number
}

const lastSweepByBaseDir = new Map<string, number>()
const activeSweepsByBaseDir = new Set<string>()

async function sweepSingleSpillDir(
  dirPath: string,
  cutoffMs: number
): Promise<{ readonly deletedFiles: number; readonly removedDir: boolean }> {
  let entries: Array<fs.Dirent>
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
  } catch {
    return { deletedFiles: 0, removedDir: false }
  }

  let deletedFiles = 0
  let remainingEntries = 0
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name)
    try {
      const st = await fs.promises.lstat(entryPath)
      if (!st.isFile() || st.isSymbolicLink() || !entry.name.endsWith(".txt")) {
        remainingEntries += 1
        continue
      }
      if (st.mtimeMs < cutoffMs) {
        await fs.promises.unlink(entryPath)
        deletedFiles += 1
      } else {
        remainingEntries += 1
      }
    } catch {
      // Concurrent deletion or permission error — ignore
    }
  }

  let removedDir = false
  if (remainingEntries === 0 && path.basename(dirPath).startsWith(SPILL_DIR_PREFIX)) {
    try {
      const dirStat = await fs.promises.lstat(dirPath)
      if (
        dirStat.isDirectory() &&
        !dirStat.isSymbolicLink() &&
        (deletedFiles > 0 || dirStat.mtimeMs < cutoffMs)
      ) {
        await fs.promises.rmdir(dirPath)
        removedDir = true
      }
    } catch {
      // Directory became non-empty concurrently — leave intact
    }
  }

  return { deletedFiles, removedDir }
}

/**
 * Asynchronous 7-day retention sweeper removing stale `.txt` spill files (and empty
 * `psionic-code-spill-*` session spill directories) older than `retentionMs` (default 7 days).
 */
export async function sweepStaleSpillFiles(
  options: SweepStaleSpillOptions = {}
): Promise<SweepStaleSpillResult> {
  const retentionMs =
    options.retentionMs !== undefined && Number.isFinite(options.retentionMs)
      ? Math.max(0, options.retentionMs)
      : SPILL_RETENTION_MS
  const nowMs = options.nowMs ?? Date.now()
  const cutoffMs = nowMs - retentionMs

  if (options.spillDir) {
    const single = await sweepSingleSpillDir(options.spillDir, cutoffMs)
    return {
      deletedFiles: single.deletedFiles,
      deletedDirs: single.removedDir ? 1 : 0
    }
  }

  const baseDir = options.baseTmpDir ?? os.tmpdir()
  let entries: Array<fs.Dirent>
  try {
    entries = await fs.promises.readdir(baseDir, { withFileTypes: true })
  } catch {
    return { deletedFiles: 0, deletedDirs: 0 }
  }

  let deletedFiles = 0
  let deletedDirs = 0
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      !entry.name.startsWith(SPILL_DIR_PREFIX)
    ) {
      continue
    }
    const res = await sweepSingleSpillDir(path.join(baseDir, entry.name), cutoffMs)
    deletedFiles += res.deletedFiles
    if (res.removedDir) deletedDirs += 1
  }

  return { deletedFiles, deletedDirs }
}

function scheduleBackgroundSpillSweep(baseTmpDir: string): void {
  const now = Date.now()
  const prev = lastSweepByBaseDir.get(baseTmpDir)
  if (
    (prev !== undefined && now - prev < SPILL_SWEEP_THROTTLE_MS) ||
    activeSweepsByBaseDir.has(baseTmpDir)
  ) {
    return
  }
  lastSweepByBaseDir.set(baseTmpDir, now)
  activeSweepsByBaseDir.add(baseTmpDir)
  queueMicrotask(() => {
    void sweepStaleSpillFiles({ baseTmpDir })
      .catch(() => {
        // Never surface background GC errors to active turns
      })
      .finally(() => {
        activeSweepsByBaseDir.delete(baseTmpDir)
      })
  })
}

function writeSpillFileAtomically(
  spillDir: string,
  toolCallId: string,
  toolName: string,
  content: string
): { readonly path: string; readonly bytes: number } {
  fs.mkdirSync(spillDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(spillDir, 0o700)
  } catch {
    // Best effort on platforms/filesystems that ignore chmod
  }

  const safeTool = sanitizeToken(toolName, "tool")
  const safeId = sanitizeToken(toolCallId, "call")
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
  const payload = Buffer.from(content, "utf8")

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const suffix = attempt === 0 ? "" : `-${crypto.randomBytes(4).toString("hex")}`
    const filePath = path.join(spillDir, `${safeTool}-${safeId}${suffix}.txt`)
    try {
      const fd = fs.openSync(filePath, flags, 0o600)
      try {
        fs.writeFileSync(fd, payload)
      } finally {
        fs.closeSync(fd)
      }
      try {
        fs.chmodSync(filePath, 0o600)
      } catch {
        // Best effort
      }
      return { path: filePath, bytes: payload.byteLength }
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as { readonly code?: unknown }).code)
          : ""
      if (code === "EEXIST") continue
      throw error
    }
  }

  throw new Error(`Failed to allocate unique spill file in ${spillDir}`)
}

export interface SpillToolOutputInput {
  readonly toolCallId: string
  readonly toolName: string
  readonly content: string
  readonly sessionId: string
  readonly command?: string | undefined
  readonly cwd?: string | undefined
  readonly state?: ContentReplacementState | undefined
  /**
   * Whether a previously cached envelope for `toolCallId` may be replayed verbatim.
   * Fresh live tool executions MUST pass `false` so colliding provider-minted IDs
   * (such as local PQ4A/llama.cpp emitting `call_0`, `call_1` on every round) can
   * never overwrite a brand-new tool output with a stale spilled envelope.
   * Defaults to `true` for deterministic history/prefix replay callers.
   */
  readonly allowReplay?: boolean | undefined
  readonly inlineBudgetChars?: number | undefined
  readonly roundRemainingChars?: number | undefined
  readonly spillDir?: string | undefined
  readonly baseTmpDir?: string | undefined
  readonly previewHeadChars?: number | undefined
  readonly previewTailChars?: number | undefined
}

export interface SpillToolOutputResult {
  readonly spilled: boolean
  readonly content: string
  readonly record?: ContentReplacementRecord | undefined
}

/**
 * Spill oversized non-`read` tool output atomically (`O_WRONLY | O_CREAT | O_EXCL`, `0o600`)
 * to a session-scoped temp directory and return a compact `<persisted-output>` envelope.
 *
 * Previously spilled `toolCallId`s return their exact cached envelope from
 * `ContentReplacementState` when `allowReplay !== false` and `toolName` matches so
 * prompt prefixes stay byte-identical across turns.
 */
export function spillToolOutputIfNeeded(input: SpillToolOutputInput): SpillToolOutputResult {
  const existing = input.state?.get(input.toolCallId)
  if (existing && input.allowReplay !== false && existing.toolName === input.toolName) {
    return {
      spilled: true,
      content: existing.envelope,
      record: existing
    }
  }

  if (input.toolName === "read") {
    return {
      spilled: false,
      content: input.content
    }
  }

  const shaped = shapeToolOutput({
    toolName: input.toolName,
    content: input.content,
    command: input.command,
    cwd: input.cwd
  })
  const cleanedFullOutput = shaped.cleanedContent
  const inlineCandidate = formatShapedInlineToolOutput(shaped)

  const baseBudget = resolveInlineBudgetChars(input.toolName, input.inlineBudgetChars)
  const contentBytes = Buffer.byteLength(cleanedFullOutput, "utf8")
  const inlineCandidateBytes = Buffer.byteLength(inlineCandidate, "utf8")
  const exceedsPerToolBudget =
    cleanedFullOutput.length > baseBudget ||
    contentBytes > baseBudget ||
    inlineCandidate.length > baseBudget ||
    inlineCandidateBytes > baseBudget
  const exceedsBatchLineBudget =
    input.toolName === EXECUTE_BATCH_TOOL_NAME &&
    cleanedFullOutput.split("\n").length > EXECUTE_BATCH_SPILL_BUDGET.thresholdLines
  const roundBudgetFloor =
    input.roundRemainingChars !== undefined
      ? Math.max(0, Math.floor(input.roundRemainingChars))
      : undefined
  const exceedsRoundBudget =
    roundBudgetFloor !== undefined &&
    (inlineCandidate.length > roundBudgetFloor || inlineCandidateBytes > roundBudgetFloor) &&
    (cleanedFullOutput.length > MIN_SPILLABLE_CHARS || contentBytes > MIN_SPILLABLE_CHARS)

  if (!exceedsPerToolBudget && !exceedsBatchLineBudget && !exceedsRoundBudget) {
    return {
      spilled: false,
      content: inlineCandidate
    }
  }

  const effectiveBaseTmpDir = input.baseTmpDir ?? os.tmpdir()
  const spillDir = input.spillDir ?? resolveSpillDirectory(input.sessionId, effectiveBaseTmpDir)
  const written = writeSpillFileAtomically(
    spillDir,
    input.toolCallId,
    input.toolName,
    cleanedFullOutput
  )
  scheduleBackgroundSpillSweep(effectiveBaseTmpDir)

  let preview: string
  if (shaped.header) {
    const headerPrefix = shaped.leadingStatusLine
      ? `${shaped.leadingStatusLine}\n${shaped.header}`
      : shaped.header
    const defaultHead = input.previewHeadChars ?? DEFAULT_SPILL_PREVIEW_HEAD_CHARS
    const defaultTail = input.previewTailChars ?? DEFAULT_SPILL_PREVIEW_TAIL_CHARS
    const remainingBodyBudget = Math.max(400, baseBudget - headerPrefix.length - 180)
    const bodyHeadBudget = Math.max(
      200,
      Math.min(defaultHead, Math.floor(remainingBodyBudget * 0.45))
    )
    const bodyTailBudget = Math.max(
      200,
      Math.min(defaultTail, Math.floor(remainingBodyBudget * 0.45))
    )
    const trimmedFilteredBody = shaped.filteredBody.trim()
    if (trimmedFilteredBody.length === 0) {
      preview = headerPrefix
    } else {
      const bodyExcerpt = buildLineSnappedHeadTailPreview(
        trimmedFilteredBody,
        bodyHeadBudget,
        bodyTailBudget
      )
      preview = `${headerPrefix}\n\n${bodyExcerpt}`
    }
  } else {
    preview = buildLineSnappedHeadTailPreview(
      cleanedFullOutput,
      input.previewHeadChars ?? DEFAULT_SPILL_PREVIEW_HEAD_CHARS,
      input.previewTailChars ?? DEFAULT_SPILL_PREVIEW_TAIL_CHARS
    )
  }

  const envelope = [
    `<persisted-output path="${escapeXmlAttr(written.path)}" bytes="${written.bytes}">`,
    preview,
    `</persisted-output>`
  ].join("\n")

  const record: ContentReplacementRecord = {
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    path: written.path,
    bytes: written.bytes,
    chars: cleanedFullOutput.length,
    envelope
  }
  if (!existing) {
    input.state?.set(record)
  }

  return {
    spilled: true,
    content: envelope,
    record
  }
}
