/**
 * Layer 2/3 — Contiguous concurrency-safe tool batching and `<persisted-output>`
 * disk spilling with KV-cache-stable `ContentReplacementState` (#14756).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  EXECUTE_BATCH_SPILL_BUDGET,
  EXECUTE_BATCH_TOOL_NAME
} from "@openagentsinc/agent/tools/executeBatch.ts"

export const MAX_TOOL_CONCURRENCY = 10

export const DEFAULT_INLINE_TOOL_OUTPUT_CHARS = 4_500
export const DEFAULT_BASH_INLINE_OUTPUT_CHARS = 6_000
export const DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS = 24_000
export const DEFAULT_SPILL_PREVIEW_HEAD_CHARS = 1_200
export const DEFAULT_SPILL_PREVIEW_TAIL_CHARS = 800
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

  constructor(initial?: ReadonlyMap<string, ContentReplacementRecord>) {
    if (initial) {
      for (const [key, value] of initial) {
        this.records.set(key, value)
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
  }

  size(): number {
    return this.records.size
  }

  entries(): ReadonlyArray<ContentReplacementRecord> {
    return [...this.records.values()]
  }

  /**
   * Return an independent clone for child subagent sessions so they inherit
   * parent replacement records without mutating the parent map.
   */
  clone(): ContentReplacementState {
    return new ContentReplacementState(this.records)
  }

  clear(): void {
    this.records.clear()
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

export function resolveSpillDirectory(
  sessionId: string,
  baseTmpDir: string = os.tmpdir()
): string {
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
 * Produce a compact line-snapped head/tail preview for an oversized tool output.
 */
export function buildLineSnappedHeadTailPreview(
  text: string,
  headChars: number = DEFAULT_SPILL_PREVIEW_HEAD_CHARS,
  tailChars: number = DEFAULT_SPILL_PREVIEW_TAIL_CHARS
): string {
  if (text.length <= headChars + tailChars + 64) {
    return text
  }

  let headEnd = Math.min(headChars, text.length)
  const lastNewlineInHead = text.lastIndexOf("\n", headEnd)
  if (lastNewlineInHead >= Math.floor(headChars * 0.5)) {
    headEnd = lastNewlineInHead
  }

  let tailStart = Math.max(headEnd, text.length - tailChars)
  const firstNewlineInTail = text.indexOf("\n", tailStart)
  if (
    firstNewlineInTail >= 0 &&
    firstNewlineInTail < text.length - 1 &&
    text.length - firstNewlineInTail >= Math.floor(tailChars * 0.5)
  ) {
    tailStart = firstNewlineInTail + 1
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
  readonly state?: ContentReplacementState | undefined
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
 * `ContentReplacementState` so prompt prefixes stay byte-identical across turns.
 */
export function spillToolOutputIfNeeded(input: SpillToolOutputInput): SpillToolOutputResult {
  const existing = input.state?.get(input.toolCallId)
  if (existing) {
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

  const baseBudget = resolveInlineBudgetChars(input.toolName, input.inlineBudgetChars)
  const exceedsPerToolBudget = input.content.length > baseBudget
  const exceedsBatchLineBudget =
    input.toolName === EXECUTE_BATCH_TOOL_NAME &&
    input.content.split("\n").length > EXECUTE_BATCH_SPILL_BUDGET.thresholdLines
  const exceedsRoundBudget =
    input.roundRemainingChars !== undefined &&
    input.content.length > Math.max(0, Math.floor(input.roundRemainingChars)) &&
    input.content.length > MIN_SPILLABLE_CHARS

  if (!exceedsPerToolBudget && !exceedsBatchLineBudget && !exceedsRoundBudget) {
    return {
      spilled: false,
      content: input.content
    }
  }

  const spillDir = input.spillDir ?? resolveSpillDirectory(input.sessionId, input.baseTmpDir)
  const written = writeSpillFileAtomically(spillDir, input.toolCallId, input.toolName, input.content)
  const preview = buildLineSnappedHeadTailPreview(
    input.content,
    input.previewHeadChars ?? DEFAULT_SPILL_PREVIEW_HEAD_CHARS,
    input.previewTailChars ?? DEFAULT_SPILL_PREVIEW_TAIL_CHARS
  )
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
    chars: input.content.length,
    envelope
  }
  input.state?.set(record)

  return {
    spilled: true,
    content: envelope,
    record
  }
}
