/**
 * Layer 2 — Append-only JSONL conversation transcript recorder, session browser,
 * resume loader, fork creator, and Markdown exporter.
 *
 * Persists every session under `~/.openagents/psionic-code/sessions/<stamp>-<id>.jsonl`
 * so prompts, thinking traces, exact tool call arguments/results, and final replies can
 * be resumed (`psi resume [ID]` / `/resume`), forked (`/fork`), searched (`/find`),
 * or exported (`/export`).
 */
import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA,
  type PsionicSubagentSidechainSchema
} from "@openagentsinc/shared/psionic-code-wire.ts"
import {
  makeAgentId,
  makeSessionId,
  makeToolCallId,
  type AgentId,
  type SessionId,
  type ToolCallId,
  type TurnId
} from "../contracts/ids.ts"
import { repairToolPairInvariants } from "./compaction.ts"
import {
  ChatToolCall,
  ChatTurnMetrics,
  ChatUsage,
  type ChatEndpoint,
  type ChatHarnessMetrics,
  type ChatMessage,
  type DecoderHarnessProfile
} from "./provider.ts"

const ASYNC_FLUSH_DELAY_MS = 50
export const TRANSCRIPT_SUMMARY_CHUNK_BYTES = 32 * 1024

export const PersistedDiffLineSchema = Schema.Struct({
  kind: Schema.Literals(["context", "add", "del"]),
  content: Schema.String,
  oldLineNumber: Schema.optionalKey(Schema.Number),
  newLineNumber: Schema.optionalKey(Schema.Number)
})
export type PersistedDiffLine = typeof PersistedDiffLineSchema.Type

export const PersistedDiffHunkSchema = Schema.Struct({
  oldStart: Schema.Number,
  oldCount: Schema.Number,
  newStart: Schema.Number,
  newCount: Schema.Number,
  header: Schema.String,
  lines: Schema.Array(PersistedDiffLineSchema)
})
export type PersistedDiffHunk = typeof PersistedDiffHunkSchema.Type

export const PersistedToolDiffMetadataSchema = Schema.Struct({
  filePath: Schema.String,
  toolName: Schema.Literals(["edit", "write"]),
  addedLines: Schema.Number,
  removedLines: Schema.Number,
  summary: Schema.String,
  startLine: Schema.optionalKey(Schema.Number),
  truncated: Schema.optionalKey(Schema.Boolean),
  hunks: Schema.Array(PersistedDiffHunkSchema)
})
export type PersistedToolDiffMetadata = typeof PersistedToolDiffMetadataSchema.Type

export const CompactionTriggerSchema = Schema.Literals(["manual", "auto", "reactive"])
export type CompactionTrigger = typeof CompactionTriggerSchema.Type

export const CompactionBoundaryMarkerSchema = Schema.Struct({
  ts: Schema.optionalKey(Schema.String),
  uuid: Schema.optionalKey(Schema.String),
  afterTurn: Schema.Number,
  beforeMessages: Schema.Number,
  afterMessages: Schema.Number,
  beforeTokens: Schema.Number,
  afterTokens: Schema.Number,
  summary: Schema.String,
  trigger: Schema.optionalKey(CompactionTriggerSchema)
})
export type CompactionBoundaryMarker = typeof CompactionBoundaryMarkerSchema.Type

const COMPACT_DIFF_TOOL_ARGS_SCHEMA = Schema.fromJsonString(
  Schema.Struct({
    filePath: Schema.optionalKey(Schema.String),
    file_path: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    oldString: Schema.optionalKey(Schema.String),
    old_string: Schema.optionalKey(Schema.String),
    newString: Schema.optionalKey(Schema.String),
    new_string: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.String),
    startLine: Schema.optionalKey(Schema.Number),
    start_line: Schema.optionalKey(Schema.Number)
  })
)

const DEFAULT_PERSISTED_DIFF_MAX_LINES = 60
const DEFAULT_PERSISTED_DIFF_MAX_CHARS = 16_000
const DEFAULT_PERSISTED_DIFF_CONTEXT_LINES = 3
const MAX_MYERS_EDITS_PERSIST = 1024

function formatCompactDiffSummary(addedLines: number, removedLines: number): string {
  const addedPart = `Added ${addedLines} ${addedLines === 1 ? "line" : "lines"}`
  const removedPart = `removed ${removedLines} ${removedLines === 1 ? "line" : "lines"}`
  if (addedLines > 0 && removedLines > 0) return `${addedPart}, ${removedPart}`
  if (addedLines > 0) return addedPart
  if (removedLines > 0) return `Removed ${removedLines} ${removedLines === 1 ? "line" : "lines"}`
  return "No changes"
}

interface CompactMyersOp {
  readonly kind: "equal" | "del" | "add"
  readonly value: string
}

function computeCompactMyersLineOps(
  oldLines: ReadonlyArray<string>,
  newLines: ReadonlyArray<string>
): ReadonlyArray<CompactMyersOp> {
  let prefix = 0
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const ops: Array<CompactMyersOp> = []
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: "equal", value: oldLines[i]! })
  }

  const aMid = oldLines.slice(prefix, oldLines.length - suffix)
  const bMid = newLines.slice(prefix, newLines.length - suffix)
  const n = aMid.length
  const m = bMid.length

  if (n === 0 && m > 0) {
    for (const line of bMid) ops.push({ kind: "add", value: line })
  } else if (m === 0 && n > 0) {
    for (const line of aMid) ops.push({ kind: "del", value: line })
  } else if (n > 0 && m > 0) {
    const maxD = Math.min(n + m, MAX_MYERS_EDITS_PERSIST)
    const offset = maxD
    const v = new Int32Array(2 * maxD + 1)
    const trace: Array<Int32Array> = []
    let foundD = -1

    for (let d = 0; d <= maxD; d += 1) {
      for (let k = -d; k <= d; k += 2) {
        const down = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
        let x = down ? v[offset + k + 1]! : v[offset + k - 1]! + 1
        let y = x - k
        while (x < n && y < m && aMid[x] === bMid[y]) {
          x += 1
          y += 1
        }
        v[offset + k] = x
        if (x >= n && y >= m) {
          foundD = d
          break
        }
      }
      if (foundD >= 0) break
      trace.push(v.subarray(offset - d, offset + d + 1).slice())
    }

    if (foundD < 0) {
      for (const line of aMid) ops.push({ kind: "del", value: line })
      for (const line of bMid) ops.push({ kind: "add", value: line })
    } else {
      const midReversed: Array<CompactMyersOp> = []
      let x = n
      let y = m
      for (let step = foundD; step > 0; step -= 1) {
        const prevD = step - 1
        const prevSlice = trace[prevD]!
        const k = x - y
        const down =
          k === -step ||
          (k !== step && prevSlice[k - 1 + prevD]! < prevSlice[k + 1 + prevD]!)
        const prevK = down ? k + 1 : k - 1
        const prevX = prevSlice[prevK + prevD]!
        const prevY = prevX - prevK
        while (x > prevX && y > prevY) {
          x -= 1
          y -= 1
          midReversed.push({ kind: "equal", value: aMid[x]! })
        }
        if (down) {
          y -= 1
          midReversed.push({ kind: "add", value: bMid[y]! })
        } else {
          x -= 1
          midReversed.push({ kind: "del", value: aMid[x]! })
        }
      }
      while (x > 0 && y > 0) {
        x -= 1
        y -= 1
        midReversed.push({ kind: "equal", value: aMid[x]! })
      }
      midReversed.reverse()
      // Normalize contiguous del/add runs so deletes precede adds
      let idx = 0
      while (idx < midReversed.length) {
        if (midReversed[idx]!.kind === "equal") {
          ops.push(midReversed[idx]!)
          idx += 1
          continue
        }
        const dels: Array<CompactMyersOp> = []
        const adds: Array<CompactMyersOp> = []
        while (idx < midReversed.length && midReversed[idx]!.kind !== "equal") {
          const item = midReversed[idx]!
          if (item.kind === "del") dels.push(item)
          else adds.push(item)
          idx += 1
        }
        ops.push(...dels, ...adds)
      }
    }
  }

  for (let i = oldLines.length - suffix; i < oldLines.length; i += 1) {
    ops.push({ kind: "equal", value: oldLines[i]! })
  }
  return ops
}

/**
 * Extract compact Myers unified-hunk diff metadata from `edit` / `write` tool
 * call arguments for JSONL persistence and `/resume` / virtualization replay.
 */
export function extractPersistedToolDiffMetadata(
  toolName: string,
  rawArgs: string,
  options: {
    readonly maxLines?: number | undefined
    readonly maxChars?: number | undefined
    readonly contextLines?: number | undefined
    readonly startLine?: number | undefined
    readonly oldContent?: string | undefined
  } = {}
): PersistedToolDiffMetadata | undefined {
  if (toolName !== "edit" && toolName !== "write") return undefined
  const decoded = Schema.decodeOption(COMPACT_DIFF_TOOL_ARGS_SCHEMA)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined

  const args = decoded.value
  const filePath = (args.filePath ?? args.file_path ?? args.path ?? "").trim()
  const maxLines = Math.max(1, options.maxLines ?? DEFAULT_PERSISTED_DIFF_MAX_LINES)
  const maxChars = Math.max(256, options.maxChars ?? DEFAULT_PERSISTED_DIFF_MAX_CHARS)
  const contextLines = Math.max(0, options.contextLines ?? DEFAULT_PERSISTED_DIFF_CONTEXT_LINES)
  const rawStart = options.startLine ?? args.startLine ?? args.start_line
  const startLine =
    rawStart !== undefined && Number.isInteger(rawStart) && rawStart >= 1 ? rawStart : 1

  const oldRaw = options.oldContent ?? args.oldString ?? args.old_string
  const newRaw =
    toolName === "edit" ? (args.newString ?? args.new_string ?? "") : (args.content ?? "")

  if (toolName === "edit" && oldRaw === undefined && args.newString === undefined && args.new_string === undefined) {
    return undefined
  }
  if (toolName === "write" && args.content === undefined) {
    return undefined
  }

  const oldLines = oldRaw !== undefined && oldRaw.length > 0 ? oldRaw.split("\n") : []
  const newLines = newRaw.length > 0 ? newRaw.split("\n") : []
  if (oldLines.length === 0 && newLines.length === 0) return undefined

  const ops = computeCompactMyersLineOps(oldLines, newLines)

  // Assign 1-based line numbers
  interface NumberedOp {
    readonly kind: "context" | "add" | "del"
    readonly content: string
    readonly oldLineNumber?: number | undefined
    readonly newLineNumber?: number | undefined
  }
  const numbered: Array<NumberedOp> = []
  let oldNum = startLine
  let newNum = startLine
  let addedLines = 0
  let removedLines = 0
  for (const op of ops) {
    if (op.kind === "equal") {
      numbered.push({
        kind: "context",
        content: op.value,
        oldLineNumber: oldNum,
        newLineNumber: newNum
      })
      oldNum += 1
      newNum += 1
    } else if (op.kind === "del") {
      numbered.push({ kind: "del", content: op.value, oldLineNumber: oldNum })
      oldNum += 1
      removedLines += 1
    } else {
      numbered.push({ kind: "add", content: op.value, newLineNumber: newNum })
      newNum += 1
      addedLines += 1
    }
  }

  // Group into unified hunks with `contextLines`
  const ranges: Array<{ start: number; end: number }> = []
  for (let i = 0; i < numbered.length; i += 1) {
    if (numbered[i]!.kind === "context") continue
    const start = Math.max(0, i - contextLines)
    const end = Math.min(numbered.length - 1, i + contextLines)
    const prev = ranges[ranges.length - 1]
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const hunks: Array<PersistedDiffHunk> = []
  let emittedLines = 0
  let emittedChars = 0
  let truncated = false

  for (const range of ranges) {
    if (emittedLines >= maxLines || emittedChars >= maxChars) {
      truncated = true
      break
    }
    const slice = numbered.slice(range.start, range.end + 1)
    let oldCount = 0
    let newCount = 0
    let hunkOldStart: number | undefined
    let hunkNewStart: number | undefined
    for (const item of slice) {
      if (item.kind !== "add") {
        if (hunkOldStart === undefined && item.oldLineNumber !== undefined) {
          hunkOldStart = item.oldLineNumber
        }
        oldCount += 1
      }
      if (item.kind !== "del") {
        if (hunkNewStart === undefined && item.newLineNumber !== undefined) {
          hunkNewStart = item.newLineNumber
        }
        newCount += 1
      }
    }
    const resolvedOldStart = hunkOldStart ?? startLine
    const resolvedNewStart = hunkNewStart ?? startLine
    const hunkLines: Array<PersistedDiffLine> = []
    for (const item of slice) {
      const lineChars = item.content.length + 16
      if (emittedLines >= maxLines || (emittedLines > 0 && emittedChars + lineChars > maxChars)) {
        truncated = true
        break
      }
      hunkLines.push({
        kind: item.kind,
        content: item.content,
        ...(item.oldLineNumber !== undefined ? { oldLineNumber: item.oldLineNumber } : {}),
        ...(item.newLineNumber !== undefined ? { newLineNumber: item.newLineNumber } : {})
      })
      emittedLines += 1
      emittedChars += lineChars
    }
    if (hunkLines.length > 0) {
      hunks.push({
        oldStart: resolvedOldStart,
        oldCount,
        newStart: resolvedNewStart,
        newCount,
        header: `@@ -${resolvedOldStart},${oldCount} +${resolvedNewStart},${newCount} @@`,
        lines: hunkLines
      })
    }
  }

  return {
    filePath,
    toolName,
    addedLines,
    removedLines,
    summary: formatCompactDiffSummary(addedLines, removedLines),
    ...(startLine !== 1 ? { startLine } : {}),
    ...(truncated ? { truncated: true } : {}),
    hunks
  }
}

export interface ExportedMarkdownResult {
  readonly filePath: string
  readonly bytes: number
}

export interface SessionTranscriptWriter {
  readonly sessionId: SessionId
  readonly filePath: string
  readonly recordUserPrompt: (turn: number, prompt: string, turnId?: TurnId) => void
  readonly recordToolCall: (entry: {
    readonly turn: number
    readonly turnId?: TurnId | undefined
    readonly round: number
    readonly id: ToolCallId | string
    readonly name: string
    readonly arguments: string
    readonly summary: string
    readonly deduped: boolean
    readonly ok: boolean
    readonly preview: string
    readonly durationMs: number
    readonly content?: string | undefined
    readonly assistantContent?: string | undefined
    readonly assistantReasoning?: string | undefined
    readonly assistantThoughtSignature?: string | undefined
    readonly assistantThoughtSignatureModelId?: string | undefined
    readonly callThoughtSignature?: string | undefined
    readonly callThoughtSignatureModelId?: string | undefined
    readonly diff?: PersistedToolDiffMetadata | undefined
  }) => void
  readonly recordAssistantTurn: (entry: {
    readonly turn: number
    readonly turnId?: TurnId | undefined
    readonly text: string
    readonly reasoning: string
    readonly rounds: number
    readonly forcedSynthesis: boolean
    readonly toolCalls?: ReadonlyArray<ChatToolCall> | undefined
    readonly thoughtSignature?: string | undefined
    readonly thoughtSignatureModelId?: string | undefined
    readonly usage?: ChatUsage | undefined
    readonly metrics?: ChatTurnMetrics | undefined
    readonly harness?: ChatHarnessMetrics | undefined
  }) => void
  readonly recordCompaction?: (entry: {
    readonly beforeMessages: number
    readonly afterMessages: number
    readonly beforeTokens: number
    readonly afterTokens: number
    readonly summary: string
    readonly trigger?: CompactionTrigger | undefined
    readonly afterTurn?: number | undefined
  }) => void
  readonly recordRewind?: (entry: {
    readonly targetTurn: number
    readonly targetUuid: string | null
    readonly mode: "both" | "code-only" | "conversation-only"
    readonly rewoundTurns: number
    readonly restoredFiles: number
    readonly removedFiles: number
  }) => void
  readonly getLastUuid?: () => string | null
  readonly recordSessionRename?: (name: string | undefined) => void
  readonly recordError: (turn: number, message: string, turnId?: TurnId) => void
  readonly flushSync: () => void
  readonly flush: () => Promise<void>
}

export type SessionTranscript = SessionTranscriptWriter

export interface SavedSessionSummary {
  readonly sessionId: SessionId
  readonly filePath: string
  readonly cwd: string
  readonly provider: string
  readonly model: string
  readonly startedAt: string
  readonly updatedAt: string
  readonly turns: number
  readonly firstPrompt: string
  readonly totalTokens: number
  readonly name?: string | undefined
  readonly sessionName?: string | undefined
}

export interface RestoredToolCall {
  readonly id: ToolCallId
  readonly name: string
  readonly summary: string
  readonly ok: boolean
  readonly preview: string
  readonly durationMs: number
  readonly arguments?: string | undefined
  readonly diff?: PersistedToolDiffMetadata | undefined
}

export interface RestoredSessionTurn {
  readonly turn: number
  readonly prompt: string
  readonly reasoning: string
  readonly tools: ReadonlyArray<RestoredToolCall>
  readonly reply: string
  readonly metrics?: ChatTurnMetrics | undefined
  readonly compactionBefore?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly compactionAfter?: ReadonlyArray<CompactionBoundaryMarker> | undefined
}

export interface LoadedSession {
  readonly summary: SavedSessionSummary
  readonly history: ReadonlyArray<ChatMessage>
  readonly restoredTurns: ReadonlyArray<RestoredSessionTurn>
  readonly compactionBoundaries?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly lastUuid?: string | undefined
  readonly sessionName?: string | undefined
}

function formatFileStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}

export function resolveSessionsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "sessions")
}

export function resolveMarkdownExportsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "exports")
}

interface DagFields {
  readonly uuid?: string | undefined
  readonly parentUuid?: string | null | undefined
}

type TranscriptRecord =
  | (DagFields & {
      readonly type: "session_start"
      readonly ts: string
      readonly sessionId: string
      readonly cwd: string
      readonly provider: string
      readonly model: string
      readonly baseUrl: string
      readonly decoderHarness?: DecoderHarnessProfile | undefined
    })
  | (DagFields & {
      readonly type: "user_prompt"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly prompt: string
    })
  | (DagFields & {
      readonly type: "tool_call"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly round: number
      readonly id: ToolCallId
      readonly name: string
      readonly arguments: string
      readonly summary: string
      readonly deduped: boolean
      readonly ok: boolean
      readonly preview: string
      readonly durationMs: number
      readonly content?: string | undefined
      readonly assistantContent?: string | undefined
      readonly assistantReasoning?: string | undefined
      readonly assistantThoughtSignature?: string | undefined
      readonly assistantThoughtSignatureModelId?: string | undefined
      readonly callThoughtSignature?: string | undefined
      readonly callThoughtSignatureModelId?: string | undefined
      readonly diff?: PersistedToolDiffMetadata | undefined
    })
  | (DagFields & {
      readonly type: "assistant_turn"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly text: string
      readonly reasoning: string
      readonly rounds: number
      readonly forcedSynthesis: boolean
      readonly toolCalls?: ReadonlyArray<ChatToolCall> | undefined
      readonly thoughtSignature?: string | undefined
      readonly thoughtSignatureModelId?: string | undefined
      readonly usage?: ChatUsage | undefined
      readonly metrics?: ChatTurnMetrics | undefined
      readonly harness?: ChatHarnessMetrics | undefined
      readonly cumulativeTokens?: number | undefined
    })
  | (DagFields & {
      readonly type: "compaction"
      readonly ts: string
      readonly beforeMessages: number
      readonly afterMessages: number
      readonly beforeTokens: number
      readonly afterTokens: number
      readonly summary: string
      readonly trigger?: CompactionTrigger | undefined
      readonly afterTurn?: number | undefined
    })
  | (DagFields & {
      readonly type: "rewind"
      readonly ts: string
      readonly targetTurn: number
      readonly targetUuid: string | null
      readonly mode: "both" | "code-only" | "conversation-only"
      readonly rewoundTurns: number
      readonly restoredFiles: number
      readonly removedFiles: number
    })
  | (DagFields & {
      readonly type: "session_rename"
      readonly ts: string
      readonly timestamp: string
      readonly name: string | null
    })
  | (DagFields & {
      readonly type: "turn_error"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly message: string
    })

const pendingWriterFlushes = new Set<() => void>()
let exitHooksRegistered = false

function registerGlobalExitHooks(): void {
  if (exitHooksRegistered) return
  exitHooksRegistered = true
  const flushAll = (): void => {
    for (const flushFn of [...pendingWriterFlushes]) {
      try {
        flushFn()
      } catch {
        // Ignore shutdown flush errors
      }
    }
    pendingWriterFlushes.clear()
  }
  process.on("beforeExit", flushAll)
  process.on("exit", flushAll)
}

interface TranscriptWriterInit {
  readonly pendingStartRecord?: TranscriptRecord | undefined
  readonly materialized: boolean
  readonly initialLastUuid?: string | null | undefined
  readonly initialCumulativeTokens?: number | undefined
  readonly initialLastTurn?: number | undefined
}

function makeTranscriptWriter(
  dir: string,
  filePath: string,
  sessionId: SessionId,
  init: TranscriptWriterInit
): SessionTranscriptWriter {
  let materialized = init.materialized
  let pendingStartRecord = init.pendingStartRecord
  let lastUuid: string | null =
    init.initialLastUuid !== undefined
      ? init.initialLastUuid
      : (init.pendingStartRecord?.uuid ?? null)
  let cumulativeTokens = init.initialCumulativeTokens ?? 0
  let lastRecordedTurn = init.initialLastTurn ?? 0
  let dirCreated = init.materialized
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  let activeFlushPromise: Promise<void> | undefined
  const pendingChunks: Array<string> = []

  const flushSync = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer)
      flushTimer = undefined
    }
    if (pendingChunks.length === 0) {
      pendingWriterFlushes.delete(flushSync)
      return
    }
    const payload = pendingChunks.splice(0, pendingChunks.length).join("")
    pendingWriterFlushes.delete(flushSync)
    try {
      if (!dirCreated) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        dirCreated = true
      }
      fs.appendFileSync(filePath, payload, { mode: 0o600 })
    } catch {
      // Never crash chat on transcript I/O failure
    }
  }

  const scheduleAsyncFlush = (): void => {
    if (flushTimer !== undefined || activeFlushPromise !== undefined) return
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      void drainAsync()
    }, ASYNC_FLUSH_DELAY_MS)
    flushTimer.unref?.()
  }

  const drainAsync = (): Promise<void> => {
    if (activeFlushPromise !== undefined) return activeFlushPromise
    if (pendingChunks.length === 0) {
      pendingWriterFlushes.delete(flushSync)
      return Promise.resolve()
    }
    activeFlushPromise = (async () => {
      try {
        while (pendingChunks.length > 0) {
          const payload = pendingChunks.splice(0, pendingChunks.length).join("")
          if (!dirCreated) {
            await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
            dirCreated = true
          }
          await fs.promises.appendFile(filePath, payload, { mode: 0o600 })
        }
      } catch {
        // Never crash chat on transcript I/O failure
      } finally {
        activeFlushPromise = undefined
        if (pendingChunks.length === 0) {
          pendingWriterFlushes.delete(flushSync)
        } else if (flushTimer === undefined) {
          scheduleAsyncFlush()
        }
      }
    })()
    return activeFlushPromise
  }

  const flush = async (): Promise<void> => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer)
      flushTimer = undefined
    }
    if (activeFlushPromise !== undefined) {
      await activeFlushPromise
    }
    await drainAsync()
  }

  const nextDagFields = (): { readonly uuid: string; readonly parentUuid: string | null } => {
    const uuid = randomUUID()
    const parentUuid = lastUuid
    lastUuid = uuid
    return { uuid, parentUuid }
  }

  const enqueueRecord = (
    record: TranscriptRecord,
    options: { readonly materialize: boolean; readonly syncFlush: boolean }
  ): void => {
    if (!materialized) {
      if (!options.materialize) return
      materialized = true
      if (pendingStartRecord !== undefined) {
        pendingChunks.push(`${JSON.stringify(pendingStartRecord)}\n`)
        pendingStartRecord = undefined
      }
    }
    pendingChunks.push(`${JSON.stringify(record)}\n`)
    pendingWriterFlushes.add(flushSync)
    registerGlobalExitHooks()
    if (options.syncFlush) {
      flushSync()
    } else {
      scheduleAsyncFlush()
    }
  }

  return {
    sessionId: makeSessionId(sessionId.trim().length > 0 ? sessionId : "psionic-session"),
    filePath,
    recordUserPrompt(turn, prompt, turnId) {
      if (turn > lastRecordedTurn) lastRecordedTurn = turn
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "user_prompt",
          ...dag,
          ts: new Date().toISOString(),
          turn,
          ...(turnId !== undefined ? { turnId } : {}),
          prompt
        },
        { materialize: true, syncFlush: false }
      )
    },
    recordToolCall(entry) {
      if (entry.turn > lastRecordedTurn) lastRecordedTurn = entry.turn
      const dag = nextDagFields()
      const brandedId = makeToolCallId(entry.id.trim().length > 0 ? entry.id : `call_${entry.turn}_${entry.round}`)
      const persistedDiff =
        entry.diff ??
        (entry.name === "edit" || entry.name === "write"
          ? extractPersistedToolDiffMetadata(entry.name, entry.arguments)
          : undefined)
      enqueueRecord(
        {
          type: "tool_call",
          ...dag,
          ts: new Date().toISOString(),
          ...entry,
          id: brandedId,
          ...(persistedDiff !== undefined ? { diff: persistedDiff } : {})
        },
        { materialize: true, syncFlush: false }
      )
    },
    recordAssistantTurn(entry) {
      if (entry.turn > lastRecordedTurn) lastRecordedTurn = entry.turn
      const dag = nextDagFields()
      if (entry.usage) {
        cumulativeTokens += entry.usage.inputTokens + entry.usage.outputTokens
      }
      const harness = entry.harness ?? entry.metrics?.harness
      const turnRecord: TranscriptRecord = {
        type: "assistant_turn",
        ...dag,
        ts: new Date().toISOString(),
        ...entry,
        ...(harness !== undefined ? { harness } : {}),
        ...(cumulativeTokens > 0 ? { cumulativeTokens } : {})
      }
      enqueueRecord(turnRecord, { materialize: true, syncFlush: true })
    },
    recordCompaction(entry) {
      const dag = nextDagFields()
      const afterTurn = entry.afterTurn ?? lastRecordedTurn
      enqueueRecord(
        {
          type: "compaction",
          ...dag,
          ts: new Date().toISOString(),
          ...entry,
          afterTurn
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordRewind(entry) {
      if (entry.mode !== "code-only") {
        lastRecordedTurn = Math.min(lastRecordedTurn, entry.targetTurn)
      }
      const uuid = randomUUID()
      const parentUuid = entry.targetUuid ?? lastUuid
      lastUuid = uuid
      enqueueRecord(
        {
          type: "rewind",
          uuid,
          parentUuid,
          ts: new Date().toISOString(),
          ...entry
        },
        { materialize: true, syncFlush: true }
      )
    },
    getLastUuid() {
      return lastUuid
    },
    recordSessionRename(name) {
      const iso = new Date().toISOString()
      const cleaned = name?.trim()
      const normalized = cleaned && cleaned.length > 0 ? cleaned.slice(0, 120) : null
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "session_rename",
          ...dag,
          ts: iso,
          timestamp: iso,
          name: normalized
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordError(turn, message, turnId) {
      if (!materialized) return
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "turn_error",
          ...dag,
          ts: new Date().toISOString(),
          turn,
          ...(turnId !== undefined ? { turnId } : {}),
          message
        },
        { materialize: false, syncFlush: true }
      )
    },
    flushSync,
    flush
  }
}

export function createSessionTranscript(options: {
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly homeDir?: string | undefined
  readonly sessionId?: string | undefined
  readonly enabled?: boolean | undefined
}): SessionTranscriptWriter | undefined {
  if (options.enabled === false) return undefined

  const now = new Date()
  const shortId = randomBytes(4).toString("hex")
  const sanitizedExplicitId = options.sessionId
    ?.trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^\.+/, "")
  const sessionId = makeSessionId(
    sanitizedExplicitId && sanitizedExplicitId.length > 0
      ? sanitizedExplicitId
      : `${formatFileStamp(now)}-${shortId}`
  )
  const dir = resolveSessionsDir(options.homeDir)
  const filePath = path.join(dir, `${sessionId}.jsonl`)

  const startUuid = randomUUID()
  const startRecord: TranscriptRecord =
    options.decoderHarness !== undefined
      ? {
          type: "session_start",
          uuid: startUuid,
          parentUuid: null,
          ts: now.toISOString(),
          sessionId,
          cwd: options.cwd,
          provider: options.endpoint.provider,
          model: options.endpoint.model,
          baseUrl: options.endpoint.baseUrl,
          decoderHarness: options.decoderHarness
        }
      : {
          type: "session_start",
          uuid: startUuid,
          parentUuid: null,
          ts: now.toISOString(),
          sessionId,
          cwd: options.cwd,
          provider: options.endpoint.provider,
          model: options.endpoint.model,
          baseUrl: options.endpoint.baseUrl
        }

  return makeTranscriptWriter(dir, filePath, sessionId, {
    pendingStartRecord: startRecord,
    materialized: false,
    initialLastUuid: startUuid
  })
}

export function openExistingSessionTranscript(
  filePath: string,
  sessionId: SessionId | string
): SessionTranscriptWriter {
  const brandedId = makeSessionId(sessionId)
  const tailMeta = readTailResumeMetadata(filePath)
  return makeTranscriptWriter(path.dirname(filePath), filePath, brandedId, {
    materialized: true,
    initialLastUuid: tailMeta.lastUuid,
    initialCumulativeTokens: tailMeta.cumulativeTokens,
    initialLastTurn: tailMeta.lastTurn
  })
}

export interface SubagentSidechainMeta {
  readonly schema: PsionicSubagentSidechainSchema
  readonly parentSessionId: SessionId
  readonly parentTranscriptPath: string
  readonly subagentId: AgentId
  readonly subagentType: string
  readonly description: string
  readonly cwd: string
  readonly provider: string
  readonly model: string
  readonly baseUrl: string
  readonly reasoningEffort?: string | undefined
  readonly permissionMode?: string | undefined
  readonly forkMode?: string | undefined
  readonly worktreePath?: string | undefined
  readonly worktreeRemoved?: boolean | undefined
  readonly status: "running" | "completed" | "failed" | "stopped"
  readonly startedAt: string
  readonly endedAt?: string | undefined
  readonly durationMs?: number | undefined
  readonly toolCount?: number | undefined
  readonly tokenCount?: number | undefined
  readonly error?: string | undefined
}

export interface SubagentSidechainTranscript {
  readonly writer: SessionTranscriptWriter
  readonly jsonlPath: string
  readonly metaPath: string
  readonly writeMeta: (patch: Partial<Omit<SubagentSidechainMeta, "schema">>) => void
}

function sanitizeSubagentFileId(subagentId: string): string {
  const cleaned = subagentId.trim().replace(/[^a-zA-Z0-9._-]+/g, "-")
  return cleaned.length > 0 ? cleaned : "subagent"
}

export function resolveSubagentSidechainPaths(
  parentTranscriptFilePath: string,
  parentSessionId: string,
  subagentId: string
): {
  readonly dir: string
  readonly jsonlPath: string
  readonly metaPath: string
} {
  const sessionDir = path.dirname(parentTranscriptFilePath)
  const dir = path.join(sessionDir, parentSessionId, "subagents")
  const safeId = sanitizeSubagentFileId(subagentId)
  return {
    dir,
    jsonlPath: path.join(dir, `agent-${safeId}.jsonl`),
    metaPath: path.join(dir, `agent-${safeId}.meta.json`)
  }
}

export function createSubagentSidechainTranscript(options: {
  readonly parentTranscriptFilePath: string
  readonly parentSessionId: SessionId | string
  readonly subagentId: AgentId | string
  readonly subagentType: string
  readonly description: string
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly reasoningEffort?: string | undefined
  readonly permissionMode?: string | undefined
  readonly forkMode?: string | undefined
  readonly worktreePath?: string | undefined
}): SubagentSidechainTranscript {
  const brandedParentSessionId = makeSessionId(options.parentSessionId)
  const brandedSubagentId = makeAgentId(options.subagentId)
  const sidechainSessionId = makeSessionId(brandedSubagentId)
  const { dir, jsonlPath, metaPath } = resolveSubagentSidechainPaths(
    options.parentTranscriptFilePath,
    brandedParentSessionId,
    brandedSubagentId
  )
  const startedAt = new Date().toISOString()

  const startRecord: TranscriptRecord = {
    type: "session_start",
    ts: startedAt,
    sessionId: sidechainSessionId,
    cwd: options.cwd,
    provider: options.endpoint.provider,
    model: options.endpoint.model,
    baseUrl: options.endpoint.baseUrl
  }

  let currentMeta: SubagentSidechainMeta = {
    schema: PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA,
    parentSessionId: brandedParentSessionId,
    parentTranscriptPath: options.parentTranscriptFilePath,
    subagentId: brandedSubagentId,
    subagentType: options.subagentType,
    description: options.description,
    cwd: options.cwd,
    provider: options.endpoint.provider,
    model: options.endpoint.model,
    baseUrl: options.endpoint.baseUrl,
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
    ...(options.forkMode !== undefined ? { forkMode: options.forkMode } : {}),
    ...(options.worktreePath !== undefined ? { worktreePath: options.worktreePath } : {}),
    status: "running",
    startedAt
  }

  const flushMeta = (): void => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(metaPath, `${JSON.stringify(currentMeta, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600
      })
    } catch {
      // Never crash chat on sidechain metadata I/O failure
    }
  }

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.appendFileSync(jsonlPath, `${JSON.stringify(startRecord)}\n`, { mode: 0o600 })
  } catch {
    // Ignore write failure; writer methods remain resilient
  }
  flushMeta()

  return {
    writer: makeTranscriptWriter(dir, jsonlPath, sidechainSessionId, {
      materialized: true,
      initialLastUuid: startRecord.uuid ?? null
    }),
    jsonlPath,
    metaPath,
    writeMeta(patch) {
      currentMeta = {
        ...currentMeta,
        ...patch,
        schema: PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA
      }
      flushMeta()
    }
  }
}

const ParsedTranscriptLineSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("session_start"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      sessionId: Schema.optionalKey(Schema.String),
      cwd: Schema.optionalKey(Schema.String),
      provider: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      baseUrl: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("user_prompt"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      prompt: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("assistant_tool_calls"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      round: Schema.optionalKey(Schema.Number),
      text: Schema.optionalKey(Schema.String),
      reasoning: Schema.optionalKey(Schema.String),
      toolCalls: Schema.Array(ChatToolCall),
      thoughtSignature: Schema.optionalKey(Schema.String),
      thoughtSignatureModelId: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("tool_call"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      round: Schema.optionalKey(Schema.Number),
      id: Schema.String,
      name: Schema.String,
      arguments: Schema.optionalKey(Schema.String),
      summary: Schema.optionalKey(Schema.String),
      deduped: Schema.optionalKey(Schema.Boolean),
      ok: Schema.optionalKey(Schema.Boolean),
      preview: Schema.optionalKey(Schema.String),
      durationMs: Schema.optionalKey(Schema.Number),
      content: Schema.optionalKey(Schema.String),
      assistantContent: Schema.optionalKey(Schema.String),
      assistantReasoning: Schema.optionalKey(Schema.String),
      assistantThoughtSignature: Schema.optionalKey(Schema.String),
      assistantThoughtSignatureModelId: Schema.optionalKey(Schema.String),
      callThoughtSignature: Schema.optionalKey(Schema.String),
      callThoughtSignatureModelId: Schema.optionalKey(Schema.String),
      diff: Schema.optionalKey(PersistedToolDiffMetadataSchema)
    }),
    Schema.Struct({
      type: Schema.Literal("assistant_turn"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      text: Schema.String,
      reasoning: Schema.optionalKey(Schema.String),
      rounds: Schema.optionalKey(Schema.Number),
      forcedSynthesis: Schema.optionalKey(Schema.Boolean),
      toolCalls: Schema.optionalKey(Schema.Array(ChatToolCall)),
      thoughtSignature: Schema.optionalKey(Schema.String),
      thoughtSignatureModelId: Schema.optionalKey(Schema.String),
      usage: Schema.optionalKey(ChatUsage),
      metrics: Schema.optionalKey(ChatTurnMetrics),
      cumulativeTokens: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("compaction"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      beforeMessages: Schema.Number,
      afterMessages: Schema.Number,
      beforeTokens: Schema.Number,
      afterTokens: Schema.Number,
      summary: Schema.String,
      trigger: Schema.optionalKey(CompactionTriggerSchema),
      afterTurn: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("rewind"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      targetTurn: Schema.Number,
      targetUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      mode: Schema.Literals(["both", "code-only", "conversation-only"]),
      rewoundTurns: Schema.optionalKey(Schema.Number),
      restoredFiles: Schema.optionalKey(Schema.Number),
      removedFiles: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("session_rename"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      timestamp: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.NullOr(Schema.String))
    }),
    Schema.Struct({
      type: Schema.Literal("turn_error"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      message: Schema.String
    })
  ])
)
type ParsedTranscriptLine = typeof ParsedTranscriptLineSchema.Type

const SummaryLineSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("session_start"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      sessionId: Schema.optionalKey(Schema.String),
      cwd: Schema.optionalKey(Schema.String),
      provider: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("user_prompt"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      prompt: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("assistant_turn"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      usage: Schema.optionalKey(ChatUsage),
      cumulativeTokens: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("assistant_tool_calls"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("tool_call"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("compaction"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("rewind"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      targetTurn: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("session_rename"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      timestamp: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.NullOr(Schema.String))
    }),
    Schema.Struct({
      type: Schema.Literal("turn_error"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.optionalKey(Schema.Number)
    })
  ])
)

function readFdChunk(fd: number, offset: number, length: number): string {
  if (length <= 0) return ""
  const buf = Buffer.allocUnsafe(length)
  let totalRead = 0
  while (totalRead < length) {
    const n = fs.readSync(fd, buf, totalRead, length - totalRead, offset + totalRead)
    if (n <= 0) break
    totalRead += n
  }
  return buf.toString("utf8", 0, totalRead)
}

function sliceAfterFirstNewline(text: string): string {
  const nl = text.indexOf("\n")
  return nl >= 0 ? text.slice(nl + 1) : ""
}

function readTailResumeMetadata(filePath: string): {
  readonly lastUuid: string | null
  readonly cumulativeTokens: number
  readonly lastTurn: number
} {
  let fd: number | undefined
  try {
    const stat = fs.statSync(filePath)
    if (stat.size <= 0) return { lastUuid: null, cumulativeTokens: 0, lastTurn: 0 }
    fd = fs.openSync(filePath, "r")
    const readLen = Math.min(stat.size, TRANSCRIPT_SUMMARY_CHUNK_BYTES)
    const offset = stat.size - readLen
    const chunk = readFdChunk(fd, offset, readLen)
    const text = offset > 0 ? sliceAfterFirstNewline(chunk) : chunk
    let lastUuid: string | null = null
    let cumulativeTokens = 0
    let lastTurn = 0
    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const decoded = Schema.decodeOption(SummaryLineSchema)(line)
      if (Option.isNone(decoded)) continue
      const rec = decoded.value
      if (rec.uuid) lastUuid = rec.uuid
      if (rec.type === "user_prompt" || rec.type === "assistant_turn") {
        if (rec.turn > lastTurn) lastTurn = rec.turn
      } else if (
        (rec.type === "tool_call" ||
          rec.type === "assistant_tool_calls" ||
          rec.type === "turn_error") &&
        rec.turn !== undefined &&
        rec.turn > lastTurn
      ) {
        lastTurn = rec.turn
      }
      if (rec.type === "assistant_turn") {
        if (rec.cumulativeTokens !== undefined) {
          cumulativeTokens = rec.cumulativeTokens
        } else if (rec.usage) {
          cumulativeTokens += rec.usage.inputTokens + rec.usage.outputTokens
        }
      }
    }
    return { lastUuid, cumulativeTokens, lastTurn }
  } catch {
    return { lastUuid: null, cumulativeTokens: 0, lastTurn: 0 }
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

function normalizePromptPreview(prompt: string): string {
  return prompt.replace(/\s+/g, " ").trim().slice(0, 80)
}

function extractTruncatedUserPromptFallback(fragment: string): {
  readonly prompt?: string | undefined
  readonly turn?: number | undefined
} {
  if (!fragment.includes('"user_prompt"')) return {}
  let turn: number | undefined
  const turnMatch = /"turn"\s*:\s*(\d+)/.exec(fragment)
  if (turnMatch && turnMatch[1]) {
    const parsed = Number.parseInt(turnMatch[1], 10)
    if (Number.isInteger(parsed) && parsed >= 1) turn = parsed
  }
  const promptKeyIdx = fragment.indexOf('"prompt"')
  if (promptKeyIdx < 0) return { turn }
  const colonIdx = fragment.indexOf(":", promptKeyIdx + 8)
  if (colonIdx < 0) return { turn }
  const quoteIdx = fragment.indexOf('"', colonIdx + 1)
  if (quoteIdx < 0) return { turn }
  let raw = ""
  for (let i = quoteIdx + 1; i < fragment.length && raw.length < 240; i += 1) {
    const ch = fragment[i]!
    if (ch === "\\" && i + 1 < fragment.length) {
      const next = fragment[i + 1]!
      if (next === "n" || next === "r" || next === "t") {
        raw += " "
      } else {
        raw += next
      }
      i += 1
      continue
    }
    if (ch === '"') break
    raw += ch
  }
  const normalized = normalizePromptPreview(raw)
  return {
    ...(normalized.length > 0 ? { prompt: normalized } : {}),
    ...(turn !== undefined ? { turn } : {})
  }
}

function readSessionSummaryFast(
  filePath: string,
  stat: fs.Stats,
  cwdFilter?: string
): SavedSessionSummary | undefined {
  if (stat.size <= 0) return undefined

  const fallbackId = path.basename(filePath, ".jsonl")
  let sessionId = fallbackId
  let cwd = ""
  let provider = "unknown"
  let model = "unknown"
  let startedAt = ""
  let updatedAt = ""
  let firstPrompt = ""
  let sessionName: string | undefined
  let sawSessionStart = false
  let validRecords = 0
  let headTokens = 0
  let tailTokens = 0
  let latestCumulativeTokens: number | undefined
  let maxTurn = 0
  const turnSet = new Set<number>()

  const applySummaryLine = (line: string, source: "head" | "tail"): boolean => {
    const trimmed = line.trim()
    if (trimmed.length === 0) return false
    const decoded = Schema.decodeOption(SummaryLineSchema)(trimmed)
    if (Option.isNone(decoded)) return false
    const rec = decoded.value
    validRecords += 1
    const recTs = rec.type === "session_rename" ? (rec.ts ?? rec.timestamp) : rec.ts
    if (recTs) updatedAt = recTs
    if (rec.type === "session_rename") {
      const cleaned = rec.name?.trim()
      sessionName = cleaned && cleaned.length > 0 ? cleaned : undefined
      return true
    }
    if (rec.type === "session_start") {
      sawSessionStart = true
      sessionId = rec.sessionId || fallbackId
      cwd = rec.cwd || ""
      provider = rec.provider || provider
      model = rec.model || model
      startedAt = rec.ts || startedAt
      return true
    }
    if (rec.type === "user_prompt") {
      if (firstPrompt.length === 0) {
        firstPrompt = normalizePromptPreview(rec.prompt)
      }
      turnSet.add(rec.turn)
      if (rec.turn > maxTurn) maxTurn = rec.turn
      return true
    }
    if (rec.type === "assistant_turn") {
      if (rec.turn > maxTurn) maxTurn = rec.turn
      if (rec.cumulativeTokens !== undefined) {
        latestCumulativeTokens = rec.cumulativeTokens
      }
      if (rec.usage) {
        const delta = rec.usage.inputTokens + rec.usage.outputTokens
        if (source === "head") headTokens += delta
        else tailTokens += delta
      }
      return true
    }
    if (
      (rec.type === "tool_call" ||
        rec.type === "assistant_tool_calls" ||
        rec.type === "turn_error") &&
      rec.turn !== undefined &&
      rec.turn > maxTurn
    ) {
      maxTurn = rec.turn
    }
    return true
  }

  let fd: number | undefined
  const isLargeFile = stat.size > TRANSCRIPT_SUMMARY_CHUNK_BYTES * 2
  let sawTailTimestamp = false

  try {
    fd = fs.openSync(filePath, "r")
    if (!isLargeFile) {
      const content = readFdChunk(fd, 0, stat.size)
      for (const rawLine of content.split("\n")) {
        applySummaryLine(rawLine, "head")
      }
    } else {
      const headChunk = readFdChunk(fd, 0, TRANSCRIPT_SUMMARY_CHUNK_BYTES)
      const headLines = headChunk.split("\n")
      const truncatedTail = headLines.pop() ?? ""
      for (const rawLine of headLines) {
        applySummaryLine(rawLine, "head")
      }
      if (cwdFilter !== undefined && sawSessionStart && cwd !== cwdFilter) {
        return undefined
      }
      if (firstPrompt.length === 0 && truncatedTail.length > 0) {
        const fallback = extractTruncatedUserPromptFallback(truncatedTail)
        if (fallback.prompt) firstPrompt = fallback.prompt
        if (fallback.turn !== undefined) {
          turnSet.add(fallback.turn)
          if (fallback.turn > maxTurn) maxTurn = fallback.turn
        }
      }

      const tailOffset = stat.size - TRANSCRIPT_SUMMARY_CHUNK_BYTES
      const tailChunk = readFdChunk(fd, tailOffset, TRANSCRIPT_SUMMARY_CHUNK_BYTES)
      const tailBody = sliceAfterFirstNewline(tailChunk)
      const beforeTailUpdatedAt = updatedAt
      for (const rawLine of tailBody.split("\n")) {
        applySummaryLine(rawLine, "tail")
      }
      sawTailTimestamp = updatedAt !== beforeTailUpdatedAt
    }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }

  if (validRecords === 0) return undefined

  const mtimeIso = new Date(stat.mtimeMs).toISOString()
  const turns = isLargeFile ? Math.max(turnSet.size, maxTurn) : turnSet.size
  const totalTokens =
    latestCumulativeTokens !== undefined ? latestCumulativeTokens : headTokens + tailTokens
  const finalStartedAt = startedAt || updatedAt || mtimeIso
  const finalUpdatedAt =
    isLargeFile && !sawTailTimestamp ? mtimeIso : updatedAt || finalStartedAt || mtimeIso

  return {
    sessionId: makeSessionId(sessionId.trim().length > 0 ? sessionId : "psionic-session"),
    filePath,
    cwd,
    provider,
    model,
    startedAt: finalStartedAt,
    updatedAt: finalUpdatedAt,
    turns,
    firstPrompt: sessionName ?? firstPrompt,
    totalTokens,
    ...(sessionName !== undefined ? { name: sessionName, sessionName } : {})
  }
}

function parseJsonlRecords(filePath: string): ReadonlyArray<ParsedTranscriptLine> {
  try {
    const content = fs.readFileSync(filePath, "utf8")
    const records: Array<ParsedTranscriptLine> = []
    for (const rawLine of content.split("\n")) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const decoded = Schema.decodeOption(ParsedTranscriptLineSchema)(line)
      if (Option.isSome(decoded)) {
        records.push(decoded.value)
      }
    }
    return records
  } catch {
    return []
  }
}

interface PendingToolRoundBuffer {
  readonly turn: number
  readonly round: number
  assistantContent: string
  assistantReasoning: string
  assistantThoughtSignature?: string | undefined
  assistantThoughtSignatureModelId?: string | undefined
  readonly calls: Array<{
    readonly call: ChatToolCall
    readonly content: string
  }>
}

export function parseSessionFile(filePath: string): LoadedSession | undefined {
  const records = parseJsonlRecords(filePath)
  if (records.length === 0) return undefined

  const fallbackId = path.basename(filePath, ".jsonl")
  let sessionId = fallbackId
  let cwd = ""
  let provider = "unknown"
  let model = "unknown"
  let startedAt = ""
  let updatedAt = ""
  let firstPrompt = ""
  let sessionName: string | undefined
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let lastUuid: string | undefined

  const history: Array<ChatMessage> = []
  const historyEndByTurn = new Map<number, number>([[0, 0]])
  const compactionBoundaries: Array<CompactionBoundaryMarker> = []
  let lastSeenTurn = 0
  const turnMap = new Map<
    number,
    {
      prompt: string
      reasoning: string
      tools: Array<RestoredToolCall>
      reply: string
      metrics?: ChatTurnMetrics | undefined
    }
  >()

  let pendingToolRound: PendingToolRoundBuffer | undefined
  const activeAssistantToolCallIds = new Set<string>()

  const flushPendingToolRound = (): void => {
    if (!pendingToolRound || pendingToolRound.calls.length === 0) {
      pendingToolRound = undefined
      return
    }
    const assistantMsg: ChatMessage = {
      role: "assistant",
      content: pendingToolRound.assistantContent,
      toolCalls: pendingToolRound.calls.map((c) => c.call),
      ...(pendingToolRound.assistantReasoning.length > 0
        ? { reasoningContent: pendingToolRound.assistantReasoning }
        : {}),
      ...(pendingToolRound.assistantThoughtSignature
        ? { thoughtSignature: pendingToolRound.assistantThoughtSignature }
        : {}),
      ...(pendingToolRound.assistantThoughtSignatureModelId
        ? { thoughtSignatureModelId: pendingToolRound.assistantThoughtSignatureModelId }
        : {})
    }
    history.push(assistantMsg)
    for (const item of pendingToolRound.calls) {
      history.push({
        role: "tool",
        content: item.content,
        toolCallId: item.call.id,
        toolName: item.call.name
      })
    }
    pendingToolRound = undefined
  }

  for (const rec of records) {
    const recTs = rec.type === "session_rename" ? (rec.ts ?? rec.timestamp) : rec.ts
    if (recTs) updatedAt = recTs
    if (rec.uuid) lastUuid = rec.uuid

    if (rec.type === "session_rename") {
      const cleaned = rec.name?.trim()
      sessionName = cleaned && cleaned.length > 0 ? cleaned : undefined
      continue
    }

    if (rec.type === "session_start") {
      sessionId = rec.sessionId || fallbackId
      cwd = rec.cwd || ""
      provider = rec.provider || provider
      model = rec.model || model
      startedAt = rec.ts || startedAt
      continue
    }

    if (rec.type === "user_prompt") {
      flushPendingToolRound()
      activeAssistantToolCallIds.clear()
      if (rec.turn > 1 && !historyEndByTurn.has(rec.turn - 1)) {
        historyEndByTurn.set(rec.turn - 1, history.length)
      }
      if (firstPrompt.length === 0) {
        firstPrompt = normalizePromptPreview(rec.prompt)
      }
      const prevTail = history[history.length - 1]
      const supersedesUncommittedPrompt =
        rec.turn >= 1 &&
        rec.turn === lastSeenTurn &&
        prevTail !== undefined &&
        prevTail.role === "user" &&
        !prevTail.content.startsWith("<bash-input>") &&
        !rec.prompt.startsWith("<bash-input>")
      if (rec.turn > lastSeenTurn) lastSeenTurn = rec.turn
      if (supersedesUncommittedPrompt) {
        history[history.length - 1] = { role: "user", content: rec.prompt }
      } else {
        history.push({ role: "user", content: rec.prompt })
      }
      turnMap.set(rec.turn, {
        prompt: rec.prompt,
        reasoning: "",
        tools: [],
        reply: ""
      })
      continue
    }

    if (rec.type === "assistant_tool_calls") {
      flushPendingToolRound()
      activeAssistantToolCallIds.clear()
      if (rec.toolCalls.length > 0) {
        const assistantMsg: ChatMessage = {
          role: "assistant",
          content: rec.text ?? "",
          toolCalls: rec.toolCalls,
          ...(rec.reasoning && rec.reasoning.length > 0 ? { reasoningContent: rec.reasoning } : {}),
          ...(rec.thoughtSignature ? { thoughtSignature: rec.thoughtSignature } : {}),
          ...(rec.thoughtSignatureModelId
            ? { thoughtSignatureModelId: rec.thoughtSignatureModelId }
            : {})
        }
        history.push(assistantMsg)
        for (const call of rec.toolCalls) {
          activeAssistantToolCallIds.add(call.id)
        }
      }
      const bucket = turnMap.get(rec.turn)
      if (bucket && rec.reasoning && rec.reasoning.length > 0 && bucket.reasoning.length === 0) {
        bucket.reasoning = rec.reasoning
      }
      continue
    }

    if (rec.type === "tool_call") {
      if (rec.turn > lastSeenTurn) lastSeenTurn = rec.turn
      const bucket = turnMap.get(rec.turn)
      if (bucket) {
        const restoredDiff =
          rec.diff ??
          (rec.arguments !== undefined && (rec.name === "edit" || rec.name === "write")
            ? extractPersistedToolDiffMetadata(rec.name, rec.arguments)
            : undefined)
        bucket.tools.push({
          id: makeToolCallId(rec.id.trim().length > 0 ? rec.id : `call_${rec.turn}_${bucket.tools.length + 1}`),
          name: rec.name,
          summary: rec.summary ?? "",
          ok: rec.ok ?? true,
          preview: rec.preview ?? "",
          durationMs: rec.durationMs ?? 0,
          ...(rec.arguments !== undefined ? { arguments: rec.arguments } : {}),
          ...(restoredDiff !== undefined ? { diff: restoredDiff } : {})
        })
      }
      if (rec.content !== undefined) {
        if (activeAssistantToolCallIds.has(rec.id)) {
          flushPendingToolRound()
          history.push({
            role: "tool",
            content: rec.content,
            toolCallId: rec.id,
            toolName: rec.name
          })
        } else {
          activeAssistantToolCallIds.clear()
          const roundNum = rec.round ?? 1
          if (
            pendingToolRound &&
            (pendingToolRound.turn !== rec.turn || pendingToolRound.round !== roundNum)
          ) {
            flushPendingToolRound()
          }
          if (!pendingToolRound) {
            pendingToolRound = {
              turn: rec.turn,
              round: roundNum,
              assistantContent: rec.assistantContent ?? "",
              assistantReasoning: rec.assistantReasoning ?? "",
              assistantThoughtSignature: rec.assistantThoughtSignature,
              assistantThoughtSignatureModelId: rec.assistantThoughtSignatureModelId,
              calls: []
            }
          } else {
            if (pendingToolRound.assistantContent.length === 0 && rec.assistantContent) {
              pendingToolRound.assistantContent = rec.assistantContent
            }
            if (pendingToolRound.assistantReasoning.length === 0 && rec.assistantReasoning) {
              pendingToolRound.assistantReasoning = rec.assistantReasoning
            }
            if (!pendingToolRound.assistantThoughtSignature && rec.assistantThoughtSignature) {
              pendingToolRound.assistantThoughtSignature = rec.assistantThoughtSignature
            }
            if (
              !pendingToolRound.assistantThoughtSignatureModelId &&
              rec.assistantThoughtSignatureModelId
            ) {
              pendingToolRound.assistantThoughtSignatureModelId =
                rec.assistantThoughtSignatureModelId
            }
          }
          const call: ChatToolCall = {
            id: rec.id,
            name: rec.name,
            arguments: rec.arguments ?? "{}",
            ...(rec.callThoughtSignature ? { thoughtSignature: rec.callThoughtSignature } : {}),
            ...(rec.callThoughtSignatureModelId
              ? { thoughtSignatureModelId: rec.callThoughtSignatureModelId }
              : {})
          }
          pendingToolRound.calls.push({ call, content: rec.content })
        }
      }
      continue
    }

    if (rec.type === "assistant_turn") {
      flushPendingToolRound()
      activeAssistantToolCallIds.clear()
      const hasToolCalls = rec.toolCalls !== undefined && rec.toolCalls.length > 0
      const reasoning = rec.reasoning ?? ""
      const assistantMsg: ChatMessage = {
        role: "assistant",
        content: rec.text,
        ...(reasoning.length > 0 ? { reasoningContent: reasoning } : {}),
        ...(rec.thoughtSignature ? { thoughtSignature: rec.thoughtSignature } : {}),
        ...(rec.thoughtSignatureModelId
          ? { thoughtSignatureModelId: rec.thoughtSignatureModelId }
          : {}),
        ...(hasToolCalls && rec.toolCalls ? { toolCalls: rec.toolCalls } : {})
      }
      history.push(assistantMsg)
      if (hasToolCalls && rec.toolCalls) {
        for (const call of rec.toolCalls) {
          activeAssistantToolCallIds.add(call.id)
        }
      }
      if (rec.usage) {
        totalInputTokens += rec.usage.inputTokens
        totalOutputTokens += rec.usage.outputTokens
      }
      const bucket = turnMap.get(rec.turn)
      if (bucket) {
        if (!hasToolCalls) {
          bucket.reasoning = reasoning.length > 0 ? reasoning : bucket.reasoning
          bucket.reply = rec.text
          bucket.metrics = rec.metrics
          historyEndByTurn.set(rec.turn, history.length)
        } else if (reasoning.length > 0 && bucket.reasoning.length === 0) {
          bucket.reasoning = reasoning
        }
      }
      continue
    }

    if (rec.type === "rewind") {
      flushPendingToolRound()
      activeAssistantToolCallIds.clear()
      if (rec.mode !== "code-only") {
        let cutLen = 0
        if (rec.targetTurn > 0) {
          const exact = historyEndByTurn.get(rec.targetTurn)
          if (exact !== undefined) {
            cutLen = exact
          } else {
            let bestTurn = 0
            for (const [turnKey, endLen] of historyEndByTurn) {
              if (turnKey <= rec.targetTurn && turnKey >= bestTurn) {
                bestTurn = turnKey
                cutLen = endLen
              }
            }
          }
        }
        history.length = Math.min(history.length, cutLen)
        for (const turnKey of [...turnMap.keys()]) {
          if (turnKey > rec.targetTurn) {
            turnMap.delete(turnKey)
          }
        }
        for (const turnKey of [...historyEndByTurn.keys()]) {
          if (turnKey > rec.targetTurn) {
            historyEndByTurn.delete(turnKey)
          }
        }
        for (let i = compactionBoundaries.length - 1; i >= 0; i -= 1) {
          if (compactionBoundaries[i]!.afterTurn > rec.targetTurn) {
            compactionBoundaries.splice(i, 1)
          }
        }
        lastSeenTurn = rec.targetTurn
        if (turnMap.size === 0) {
          firstPrompt = ""
        }
      }
      continue
    }

    if (rec.type === "compaction") {
      flushPendingToolRound()
      activeAssistantToolCallIds.clear()
      const afterTurn = rec.afterTurn ?? lastSeenTurn
      compactionBoundaries.push({
        ...(rec.ts !== undefined ? { ts: rec.ts } : {}),
        ...(rec.uuid !== undefined ? { uuid: rec.uuid } : {}),
        afterTurn,
        beforeMessages: rec.beforeMessages,
        afterMessages: rec.afterMessages,
        beforeTokens: rec.beforeTokens,
        afterTokens: rec.afterTokens,
        summary: rec.summary,
        ...(rec.trigger !== undefined ? { trigger: rec.trigger } : {})
      })
      history.length = 0
      history.push(
        { role: "user", content: `<compacted_context>\n${rec.summary}\n</compacted_context>` },
        {
          role: "assistant",
          content: "Context compacted. Continuing with the preserved state above."
        }
      )
      continue
    }

    if (rec.type === "turn_error") {
      flushPendingToolRound()
      activeAssistantToolCallIds.clear()
    }
  }

  flushPendingToolRound()
  const repairedHistory = repairToolPairInvariants(history)

  const sortedTurns = [...turnMap.entries()].sort((a, b) => a[0] - b[0])
  const compactionsByAfterTurn = new Map<number, Array<CompactionBoundaryMarker>>()
  const preFirstTurnCompactions: Array<CompactionBoundaryMarker> = []
  const firstTurnNumber = sortedTurns[0]?.[0]

  for (const marker of compactionBoundaries) {
    if (firstTurnNumber !== undefined && marker.afterTurn < firstTurnNumber) {
      preFirstTurnCompactions.push(marker)
      continue
    }
    // Attach to the exact turn if present, otherwise to the closest preceding turn
    let targetTurn: number | undefined
    if (turnMap.has(marker.afterTurn)) {
      targetTurn = marker.afterTurn
    } else {
      for (const [turnKey] of sortedTurns) {
        if (turnKey <= marker.afterTurn) {
          targetTurn = turnKey
        } else {
          break
        }
      }
    }
    if (targetTurn !== undefined) {
      const list = compactionsByAfterTurn.get(targetTurn) ?? []
      list.push(marker)
      compactionsByAfterTurn.set(targetTurn, list)
    }
  }

  const restoredTurns: Array<RestoredSessionTurn> = sortedTurns.map(([turn, data], index) => {
    const before = index === 0 && preFirstTurnCompactions.length > 0 ? preFirstTurnCompactions : undefined
    const after = compactionsByAfterTurn.get(turn)
    return {
      turn,
      prompt: data.prompt,
      reasoning: data.reasoning,
      tools: data.tools,
      reply: data.reply,
      metrics: data.metrics,
      ...(before !== undefined ? { compactionBefore: before } : {}),
      ...(after !== undefined && after.length > 0 ? { compactionAfter: after } : {})
    }
  })

  return {
    summary: {
      sessionId: makeSessionId(sessionId.trim().length > 0 ? sessionId : "psionic-session"),
      filePath,
      cwd,
      provider,
      model,
      startedAt: startedAt || updatedAt,
      updatedAt: updatedAt || startedAt,
      turns: restoredTurns.length,
      firstPrompt: sessionName ?? firstPrompt,
      totalTokens: totalInputTokens + totalOutputTokens,
      ...(sessionName !== undefined ? { name: sessionName, sessionName } : {})
    },
    history: repairedHistory,
    restoredTurns,
    ...(compactionBoundaries.length > 0 ? { compactionBoundaries } : {}),
    totalInputTokens,
    totalOutputTokens,
    ...(lastUuid !== undefined ? { lastUuid } : {}),
    ...(sessionName !== undefined ? { sessionName } : {})
  }
}

export function listSavedSessions(
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly limit?: number | undefined
    readonly includeEmpty?: boolean | undefined
  } = {}
): ReadonlyArray<SavedSessionSummary> {
  const dir = resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) return []

  let names: Array<string>
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"))
  } catch {
    return []
  }

  const candidates: Array<{
    readonly name: string
    readonly filePath: string
    readonly stat: fs.Stats
  }> = []

  for (const name of names) {
    const filePath = path.join(dir, name)
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile() || stat.size <= 0) continue
      candidates.push({ name, filePath, stat })
    } catch {
      // Skip vanished or unreadable files
    }
  }

  candidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.name.localeCompare(a.name))

  const results: Array<SavedSessionSummary> = []
  const maxItems = options.limit ?? 20

  for (const candidate of candidates) {
    const summary = readSessionSummaryFast(candidate.filePath, candidate.stat, options.cwd)
    if (!summary) continue
    if (options.includeEmpty !== true && summary.turns === 0 && !summary.sessionName) continue
    if (options.cwd && summary.cwd !== options.cwd) continue
    results.push(summary)
    if (results.length >= maxItems) break
  }

  return results
}

export function loadSavedSession(
  selector: string | undefined,
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
  } = {}
): LoadedSession | undefined {
  const trimmed = selector?.trim() ?? ""
  const cwdSessions = listSavedSessions({
    cwd: options.cwd,
    homeDir: options.homeDir,
    limit: 50
  })

  if (trimmed.length === 0 || trimmed === "latest") {
    const newest = cwdSessions[0]
    return newest ? parseSessionFile(newest.filePath) : undefined
  }

  const numeric = Number.parseInt(trimmed, 10)
  if (Number.isInteger(numeric) && String(numeric) === trimmed && numeric >= 1) {
    const byIndex = cwdSessions[numeric - 1]
    if (byIndex) return parseSessionFile(byIndex.filePath)
  }

  const allSessions = [
    ...cwdSessions,
    ...listSavedSessions({ homeDir: options.homeDir, limit: 80 })
  ]
  const seen = new Set<string>()
  const lower = trimmed.toLowerCase()
  for (const item of allSessions) {
    if (seen.has(item.sessionId)) continue
    seen.add(item.sessionId)
    const idLower = item.sessionId.toLowerCase()
    const titleLower = item.sessionName?.toLowerCase()
    if (
      idLower === lower ||
      idLower.endsWith(lower) ||
      idLower.includes(lower) ||
      (titleLower !== undefined && (titleLower === lower || titleLower.includes(lower)))
    ) {
      return parseSessionFile(item.filePath)
    }
  }
  return undefined
}

export const loadSessionTranscript = loadSavedSession

export interface MarkdownToolCallMetadata {
  readonly id: string
  readonly ok?: boolean | undefined
  readonly durationMs?: number | undefined
  readonly preview?: string | undefined
  readonly summary?: string | undefined
}

export interface MarkdownSubagentSummary {
  readonly id: string
  readonly subagentType: string
  readonly description: string
  readonly status: string
  readonly model: string
  readonly toolCount: number
  readonly tokenCount: number
  readonly startTime: number
  readonly endTime?: number | undefined
  readonly sidechainTranscriptPath?: string | undefined
  readonly worktreePath?: string | undefined
}

export interface ExportConversationMarkdownOptions {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly exportedAt?: string | Date | undefined
  readonly startedAt?: string | undefined
  readonly state?: "ended" | "interrupted" | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly totalCachedTokens?: number | undefined
  readonly includeToolCalls?: boolean | undefined
  readonly toolCallMetadata?:
    | ReadonlyMap<string, MarkdownToolCallMetadata>
    | ReadonlyArray<MarkdownToolCallMetadata>
    | undefined
  readonly subagents?: ReadonlyArray<MarkdownSubagentSummary> | undefined
}

interface ParsedMarkdownSubagentResult {
  readonly id?: string | undefined
  readonly type?: string | undefined
  readonly description?: string | undefined
  readonly model?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly permissionMode?: string | undefined
  readonly forkMode?: string | undefined
  readonly worktreePath?: string | undefined
  readonly tools?: number | undefined
  readonly tokens?: number | undefined
  readonly durationMs?: number | undefined
  readonly body: string
}

const MARKDOWN_UNKNOWN_JSON_SCHEMA = Schema.fromJsonString(Schema.Unknown)
const decodeMarkdownJsonUnknown = Schema.decodeUnknownOption(MARKDOWN_UNKNOWN_JSON_SCHEMA)
const MAX_MARKDOWN_REASONING_CHARS = 4_000
const MAX_MARKDOWN_RESULT_PREVIEW_CHARS = 160

function collapseInlineWhitespace(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim()
}

function truncateInlineText(raw: string, maxChars: number): string {
  const collapsed = collapseInlineWhitespace(raw)
  if (collapsed.length <= maxChars) return collapsed
  const cut = Math.max(1, maxChars - 1)
  return `${collapsed.slice(0, cut).trimEnd()}…`
}

function wrapMarkdownCodeSpan(text: string): string {
  let maxTicks = 0
  let current = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`") {
      current += 1
      if (current > maxTicks) maxTicks = current
    } else {
      current = 0
    }
  }
  const fence = "`".repeat(maxTicks + 1)
  const needsPadding =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.length > 0 && text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0)
  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}

function formatMarkdownDuration(durationMs: number): string {
  const clamped = Math.max(0, durationMs)
  if (clamped < 1_000) return `${Math.round(clamped)}ms`
  if (clamped < 60_000) return `${(clamped / 1_000).toFixed(1)}s`
  const mins = Math.floor(clamped / 60_000)
  const secs = (clamped % 60_000) / 1_000
  return `${mins}m ${secs.toFixed(1)}s`
}

function quoteMarkdownArgString(raw: string, maxChars: number): string {
  const truncated = truncateInlineText(raw, maxChars)
  const escaped = truncated.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
  return `"${escaped}"`
}

function formatMarkdownArgValue(value: unknown, maxChars: number): string {
  if (typeof value === "string") {
    return quoteMarkdownArgString(value, maxChars)
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null ||
    value === undefined
  ) {
    return String(value)
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    const allPrimitives = value.every(
      (item) =>
        typeof item === "string" ||
        typeof item === "number" ||
        typeof item === "boolean" ||
        item === null
    )
    if (allPrimitives && value.length <= 4) {
      const rendered = `[${value.map((item) => formatMarkdownArgValue(item, 24)).join(", ")}]`
      if (rendered.length <= maxChars) return rendered
    }
    return `[${value.length} ${value.length === 1 ? "item" : "items"}]`
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>)
    if (keys.length === 0) return "{}"
    if (keys.length <= 3) {
      const rendered = `{${keys.join(", ")}}`
      if (rendered.length <= maxChars) return rendered
    }
    return `{${keys.slice(0, 2).join(", ")}, +${keys.length - 2}}`
  }
  return quoteMarkdownArgString(String(value), maxChars)
}

export function formatMarkdownToolArguments(rawArgs: string, maxTotalChars = 220): string {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return ""

  const decoded = decodeMarkdownJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const entries = Object.entries(val as Record<string, unknown>)
      if (entries.length === 0) return ""
      const parts: Array<string> = []
      let currentLen = 0
      for (let idx = 0; idx < entries.length; idx += 1) {
        const [key, entryValue] = entries[idx]!
        const remainingKeys = entries.length - idx
        const remainingBudget = maxTotalChars - currentLen - (parts.length > 0 ? 2 : 0)
        if (parts.length > 0 && remainingBudget < 24) {
          parts.push(`+${remainingKeys} more`)
          break
        }
        const valueCap = Math.min(96, Math.max(24, remainingBudget - key.length - 4))
        const formatted = `${key}=${formatMarkdownArgValue(entryValue, valueCap)}`
        if (parts.length > 0 && currentLen + 2 + formatted.length > maxTotalChars) {
          parts.push(`+${remainingKeys} more`)
          break
        }
        parts.push(formatted)
        currentLen += (parts.length > 1 ? 2 : 0) + formatted.length
      }
      return parts.join(", ")
    }
    return formatMarkdownArgValue(val, maxTotalChars)
  }

  return `raw=${quoteMarkdownArgString(trimmed, Math.min(maxTotalChars, 140))}`
}

function parseOptionalNonNegInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function parseMarkdownSubagentResult(rawContent: string): ParsedMarkdownSubagentResult | undefined {
  const match = /^<subagent_result\b([^>]*)>\r?\n?([\s\S]*?)\r?\n?<\/subagent_result>\s*$/.exec(
    rawContent.trim()
  )
  if (!match) return undefined

  const attrStr = match[1] ?? ""
  const attrs = new Map<string, string>()
  const attrPattern = /([a-zA-Z0-9_-]+)="([^"]*)"/g
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = attrPattern.exec(attrStr)) !== null) {
    if (attrMatch[1]) {
      attrs.set(attrMatch[1], attrMatch[2] ?? "")
    }
  }

  const rawBody = (match[2] ?? "")
    .replace(/<worktree_changes\b[^>]*>[\s\S]*?<\/worktree_changes>/g, "")
    .replace(/<worktree_cleanup\b[^>]*\/>/g, "")
    .replace(/<worktree_setup_gate>[\s\S]*?<\/worktree_setup_gate>/g, "")
    .trim()

  return {
    id: attrs.get("id") || undefined,
    type: attrs.get("type") || undefined,
    description: attrs.get("description") || undefined,
    model: attrs.get("model") || undefined,
    reasoningEffort: attrs.get("reasoning_effort") || undefined,
    permissionMode: attrs.get("permission_mode") || undefined,
    forkMode: attrs.get("fork_mode") || undefined,
    worktreePath: attrs.get("worktree_path") || undefined,
    tools: parseOptionalNonNegInt(attrs.get("tools")),
    tokens: parseOptionalNonNegInt(attrs.get("tokens")),
    durationMs: parseOptionalNonNegInt(attrs.get("duration_ms")),
    body: rawBody
  }
}

function isMarkdownToolError(content: string): boolean {
  const trimmed = content.trim()
  if (trimmed.length === 0) return false
  if (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("error:") ||
    trimmed.startsWith("Tool error:") ||
    trimmed.startsWith("Permission denied")
  ) {
    return true
  }
  const decoded = decodeMarkdownJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>
      if (rec["ok"] === false || rec["is_error"] === true || typeof rec["error"] === "string") {
        return true
      }
    }
  }
  return false
}

function extractDurationMsFromToolContent(content: string): number | undefined {
  const trimmed = content.trim()
  if (!trimmed.startsWith("{")) return undefined
  const decoded = decodeMarkdownJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>
      const raw = rec["durationMs"] ?? rec["duration_ms"]
      if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
        return raw
      }
    }
  }
  return undefined
}

function extractToolPreview(
  content: string,
  subagentResult?: ParsedMarkdownSubagentResult
): string | undefined {
  const source = subagentResult ? subagentResult.body : content
  const collapsed = collapseInlineWhitespace(source)
  if (collapsed.length === 0) return undefined
  return truncateInlineText(collapsed, MAX_MARKDOWN_RESULT_PREVIEW_CHARS)
}

interface NormalizedSubagentEntry {
  readonly id: string
  readonly subagentType: string
  readonly description: string
  readonly status: string
  readonly model?: string | undefined
  readonly toolCount?: number | undefined
  readonly tokenCount?: number | undefined
  readonly durationMs?: number | undefined
  readonly sidechainTranscriptPath?: string | undefined
  readonly worktreePath?: string | undefined
}

function collectSubagentEntries(
  history: ReadonlyArray<ChatMessage>,
  explicitSubagents: ReadonlyArray<MarkdownSubagentSummary> | undefined
): ReadonlyArray<NormalizedSubagentEntry> {
  const byId = new Map<string, NormalizedSubagentEntry>()

  if (explicitSubagents) {
    for (const sub of explicitSubagents) {
      const durationMs =
        sub.endTime !== undefined && sub.endTime >= sub.startTime
          ? sub.endTime - sub.startTime
          : undefined
      byId.set(sub.id, {
        id: sub.id,
        subagentType: sub.subagentType,
        description: sub.description,
        status: sub.status,
        model: sub.model,
        toolCount: sub.toolCount,
        tokenCount: sub.tokenCount,
        durationMs,
        sidechainTranscriptPath: sub.sidechainTranscriptPath,
        worktreePath: sub.worktreePath
      })
    }
  }

  for (const msg of history) {
    if (msg.role !== "tool") continue
    const parsed = parseMarkdownSubagentResult(msg.content)
    if (!parsed?.id) continue
    const existing = byId.get(parsed.id)
    byId.set(parsed.id, {
      id: parsed.id,
      subagentType: existing?.subagentType ?? parsed.type ?? "subagent",
      description: existing?.description ?? parsed.description ?? "",
      status: existing?.status ?? "completed",
      model: existing?.model ?? parsed.model,
      toolCount: existing?.toolCount ?? parsed.tools,
      tokenCount: existing?.tokenCount ?? parsed.tokens,
      durationMs: existing?.durationMs ?? parsed.durationMs,
      sidechainTranscriptPath: existing?.sidechainTranscriptPath,
      worktreePath: existing?.worktreePath ?? parsed.worktreePath
    })
  }

  return [...byId.values()]
}

function formatSubagentInlineMetadata(
  parsed: ParsedMarkdownSubagentResult | undefined,
  matched: NormalizedSubagentEntry | undefined
): string | undefined {
  const id = parsed?.id ?? matched?.id
  if (!id) return undefined

  const details: Array<string> = []
  const subType = parsed?.type ?? matched?.subagentType
  if (subType) details.push(subType)
  const model = parsed?.model ?? matched?.model
  if (model) details.push(`model=${wrapMarkdownCodeSpan(model)}`)
  const tools = parsed?.tools ?? matched?.toolCount
  if (tools !== undefined) {
    details.push(`${tools} ${tools === 1 ? "tool" : "tools"}`)
  }
  const tokens = parsed?.tokens ?? matched?.tokenCount
  if (tokens !== undefined && tokens > 0) {
    details.push(`${tokens.toLocaleString("en-US")} tok`)
  }
  if (matched?.sidechainTranscriptPath) {
    details.push(`sidechain: ${wrapMarkdownCodeSpan(matched.sidechainTranscriptPath)}`)
  }
  const worktree = parsed?.worktreePath ?? matched?.worktreePath
  if (worktree) {
    details.push(`worktree: ${wrapMarkdownCodeSpan(worktree)}`)
  }

  return details.length > 0
    ? `subagent ${wrapMarkdownCodeSpan(id)} (${details.join(", ")})`
    : `subagent ${wrapMarkdownCodeSpan(id)}`
}

function buildToolCallMetadataLookup(
  input: ExportConversationMarkdownOptions["toolCallMetadata"]
): ReadonlyMap<string, MarkdownToolCallMetadata> {
  if (!input) return new Map()
  if (input instanceof Map) return input
  const map = new Map<string, MarkdownToolCallMetadata>()
  for (const item of input as ReadonlyArray<MarkdownToolCallMetadata>) {
    map.set(item.id, item)
  }
  return map
}

function matchSubagentForMarkdownToolCall(
  rawArgs: string,
  parsedResult: ParsedMarkdownSubagentResult | undefined,
  subagents: ReadonlyArray<NormalizedSubagentEntry>,
  matchedIds: Set<string>
): NormalizedSubagentEntry | undefined {
  if (parsedResult?.id) {
    const byId = subagents.find((s) => s.id === parsedResult.id)
    if (byId) {
      matchedIds.add(byId.id)
      return byId
    }
  }
  const decoded = decodeMarkdownJsonUnknown(rawArgs.trim())
  const description =
    Option.isSome(decoded) &&
    typeof decoded.value === "object" &&
    decoded.value !== null &&
    !Array.isArray(decoded.value) &&
    typeof (decoded.value as Record<string, unknown>)["description"] === "string"
      ? ((decoded.value as Record<string, unknown>)["description"] as string).trim()
      : ""
  if (description.length > 0) {
    const byDesc = subagents.find((s) => !matchedIds.has(s.id) && s.description === description)
    if (byDesc) {
      matchedIds.add(byDesc.id)
      return byDesc
    }
  }
  return undefined
}

export function formatConversationMarkdown(
  options: Omit<ExportConversationMarkdownOptions, "outputPath" | "homeDir">
): string {
  const exportedAtIso =
    options.exportedAt instanceof Date
      ? options.exportedAt.toISOString()
      : options.exportedAt ?? new Date().toISOString()
  const includeToolCalls = options.includeToolCalls !== false
  const metaLookup = buildToolCallMetadataLookup(options.toolCallMetadata)
  const subagents = collectSubagentEntries(options.history, options.subagents)
  const matchedSubagentIds = new Set<string>()

  const lines: Array<string> = [
    `# Psionic Code Session — ${options.sessionId}`,
    "",
    `- **Workspace:** ${wrapMarkdownCodeSpan(options.cwd)}`,
    `- **Model:** ${wrapMarkdownCodeSpan(options.model)} (${options.provider})`
  ]

  if (options.startedAt) {
    lines.push(`- **Started:** ${options.startedAt}`)
  }
  lines.push(`- **Exported:** ${exportedAtIso}`)
  if (options.state) {
    lines.push(`- **State:** ${options.state}`)
  }
  if (options.totalInputTokens !== undefined || options.totalOutputTokens !== undefined) {
    const inputTok = Math.max(0, Math.floor(options.totalInputTokens ?? 0))
    const outputTok = Math.max(0, Math.floor(options.totalOutputTokens ?? 0))
    const totalTok = inputTok + outputTok
    const cachedPart =
      options.totalCachedTokens !== undefined && options.totalCachedTokens > 0
        ? `; ${Math.floor(options.totalCachedTokens).toLocaleString("en-US")} cached`
        : ""
    lines.push(
      `- **Tokens:** ${inputTok.toLocaleString("en-US")} in / ${outputTok.toLocaleString("en-US")} out (${totalTok.toLocaleString("en-US")} total${cachedPart})`
    )
  }
  if (subagents.length > 0) {
    const completedCount = subagents.filter((s) => s.status === "completed").length
    lines.push(`- **Subagents:** ${subagents.length} (${completedCount} completed)`)
  }

  lines.push("", "---", "")

  let turn = 0
  const history = options.history
  for (let i = 0; i < history.length; i += 1) {
    const msg = history[i]!
    if (msg.role === "user") {
      turn += 1
      lines.push(`## Turn ${turn} — User`, "", msg.content, "")
      continue
    }

    if (msg.role === "assistant") {
      lines.push(`### Assistant`, "")
      const reasoning = msg.reasoningContent?.trim()
      if (reasoning && reasoning.length > 0) {
        const boundedReasoning =
          reasoning.length > MAX_MARKDOWN_REASONING_CHARS
            ? `${reasoning.slice(0, MAX_MARKDOWN_REASONING_CHARS).trimEnd()}… [truncated]`
            : reasoning
        lines.push(
          "<details>",
          `<summary>Reasoning (${reasoning.length.toLocaleString("en-US")} chars)</summary>`,
          "",
          boundedReasoning,
          "",
          "</details>",
          ""
        )
      }
      if (msg.content.trim().length > 0) {
        lines.push(msg.content, "")
      }

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        const expectedCallIds = new Set(msg.toolCalls.map((call) => call.id))
        const resultsByCallId = new Map<string, ChatMessage>()
        const positionalResults: Array<ChatMessage> = []

        while (i + 1 < history.length && history[i + 1]!.role === "tool") {
          const toolMsg = history[i + 1]!
          const callId = toolMsg.toolCallId ?? ""
          if (callId.length > 0 && !expectedCallIds.has(callId)) {
            break
          }
          i += 1
          if (callId.length > 0) {
            resultsByCallId.set(callId, toolMsg)
          } else {
            positionalResults.push(toolMsg)
          }
        }

        if (includeToolCalls) {
          lines.push("**Tool calls:**", "")
          let positionalIndex = 0
          for (const call of msg.toolCalls) {
            const toolMsg =
              resultsByCallId.get(call.id) ??
              (positionalIndex < positionalResults.length
                ? positionalResults[positionalIndex++]
                : undefined)
            const meta = metaLookup.get(call.id)
            const formattedArgs = formatMarkdownToolArguments(call.arguments)
            const callCode = wrapMarkdownCodeSpan(`${call.name}(${formattedArgs})`)

            const parsedSubagent = toolMsg
              ? parseMarkdownSubagentResult(toolMsg.content)
              : undefined
            const matchedSubagent =
              call.name === "agent" || parsedSubagent !== undefined
                ? matchSubagentForMarkdownToolCall(
                    call.arguments,
                    parsedSubagent,
                    subagents,
                    matchedSubagentIds
                  )
                : undefined

            const suffixes: Array<string> = []
            if (meta?.ok !== undefined) {
              suffixes.push(meta.ok ? "**ok**" : "**error**")
            } else if (toolMsg !== undefined) {
              suffixes.push(isMarkdownToolError(toolMsg.content) ? "**error**" : "**ok**")
            }

            const durationMs =
              meta?.durationMs ??
              parsedSubagent?.durationMs ??
              matchedSubagent?.durationMs ??
              (toolMsg ? extractDurationMsFromToolContent(toolMsg.content) : undefined)
            if (durationMs !== undefined) {
              suffixes.push(formatMarkdownDuration(durationMs))
            }

            const subagentInfo = formatSubagentInlineMetadata(parsedSubagent, matchedSubagent)
            if (subagentInfo) {
              suffixes.push(subagentInfo)
            }

            const preview =
              (meta?.preview && meta.preview.trim().length > 0
                ? truncateInlineText(meta.preview, MAX_MARKDOWN_RESULT_PREVIEW_CHARS)
                : undefined) ??
              (toolMsg ? extractToolPreview(toolMsg.content, parsedSubagent) : undefined)
            if (preview) {
              suffixes.push(wrapMarkdownCodeSpan(preview))
            }

            lines.push(
              suffixes.length > 0 ? `- ${callCode} — ${suffixes.join(" · ")}` : `- ${callCode}`
            )
          }
          lines.push("")
        }
      }
      continue
    }

    if (msg.role === "tool" && includeToolCalls) {
      const parsedSubagent = parseMarkdownSubagentResult(msg.content)
      const matchedSubagent = parsedSubagent?.id
        ? subagents.find((s) => s.id === parsedSubagent.id)
        : undefined
      const label = msg.toolName ?? msg.toolCallId ?? "tool"
      const status = isMarkdownToolError(msg.content) ? "**error**" : "**ok**"
      const suffixes: Array<string> = [status]
      const durationMs =
        parsedSubagent?.durationMs ??
        matchedSubagent?.durationMs ??
        extractDurationMsFromToolContent(msg.content)
      if (durationMs !== undefined) {
        suffixes.push(formatMarkdownDuration(durationMs))
      }
      const subagentInfo = formatSubagentInlineMetadata(parsedSubagent, matchedSubagent)
      if (subagentInfo) {
        suffixes.push(subagentInfo)
      }
      const preview = extractToolPreview(msg.content, parsedSubagent)
      if (preview) {
        suffixes.push(wrapMarkdownCodeSpan(preview))
      }
      lines.push(`- Tool result ${wrapMarkdownCodeSpan(label)} — ${suffixes.join(" · ")}`, "")
    }
  }

  if (subagents.length > 0) {
    lines.push("## Subagents", "")
    for (const sub of subagents) {
      const details: Array<string> = []
      if (sub.model) details.push(`model=${wrapMarkdownCodeSpan(sub.model)}`)
      if (sub.toolCount !== undefined) {
        details.push(`${sub.toolCount} ${sub.toolCount === 1 ? "tool" : "tools"}`)
      }
      if (sub.tokenCount !== undefined && sub.tokenCount > 0) {
        details.push(`${sub.tokenCount.toLocaleString("en-US")} tok`)
      }
      if (sub.durationMs !== undefined) {
        details.push(formatMarkdownDuration(sub.durationMs))
      }
      if (sub.sidechainTranscriptPath) {
        details.push(`sidechain: ${wrapMarkdownCodeSpan(sub.sidechainTranscriptPath)}`)
      }
      if (sub.worktreePath) {
        details.push(`worktree: ${wrapMarkdownCodeSpan(sub.worktreePath)}`)
      }
      const descPart = sub.description.trim().length > 0 ? ` — ${sub.description.trim()}` : ""
      const detailPart = details.length > 0 ? ` · ${details.join(" · ")}` : ""
      lines.push(
        `- ${wrapMarkdownCodeSpan(sub.id)} (${sub.subagentType}, ${sub.status})${descPart}${detailPart}`
      )
    }
    lines.push("")
  }

  return `${lines.join("\n")}\n`
}

export function exportConversationMarkdown(
  options: ExportConversationMarkdownOptions
): ExportedMarkdownResult {
  const homeDir = options.homeDir ?? os.homedir()
  const content = formatConversationMarkdown(options)

  const rawTarget = options.outputPath?.trim()
  let filePath: string
  if (rawTarget && rawTarget.length > 0) {
    const expanded =
      rawTarget === "~"
        ? homeDir
        : rawTarget.startsWith("~/")
          ? path.join(homeDir, rawTarget.slice(2))
          : rawTarget
    filePath = path.isAbsolute(expanded) ? expanded : path.resolve(options.cwd, expanded)
  } else {
    const safeId = options.sessionId.replace(/[^a-zA-Z0-9_-]/g, "_") || "session"
    filePath = path.join(resolveMarkdownExportsDir(homeDir), `psionic-session-${safeId}.md`)
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
  return { filePath, bytes: Buffer.byteLength(content, "utf8") }
}
