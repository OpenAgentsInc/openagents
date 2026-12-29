import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { resolveSharedQwen4Paths } from "../../sidecars/qwen4LocalPaths.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { SESSION_CATALOG_FILENAME } from "../sqlite/index.ts"
import { type PsionicSubagentSidechainSchema } from "@openagentsinc/shared/psionic-code-wire.ts"
import {
  CapabilityProvenanceItemSchema,
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import { type AgentId, type SessionId, type ToolCallId, type TurnId } from "../contracts.ts"
import type { ZeratulTelemetryFrame } from "../zeratul/telemetry.ts"
import {
  ChatToolCall,
  ChatTurnMetrics,
  ChatUsage,
  type ChatHarnessMetrics,
  type ChatMessage
} from "../providers/index.ts"
export {
  CapabilityProvenanceItemSchema,
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
}
export const ASYNC_FLUSH_DELAY_MS = 50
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
export const PersistedTodoItemSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  content: Schema.NonEmptyString,
  status: Schema.Literals(["pending", "in_progress", "completed", "cancelled"]),
  priority: Schema.optional(Schema.Literals(["high", "medium", "low"]))
})
export type PersistedTodoItem = typeof PersistedTodoItemSchema.Type
export const PersistedTodoListSchema = Schema.Array(PersistedTodoItemSchema)
export const PersistedTodoWriteArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    todos: Schema.Union([PersistedTodoListSchema, Schema.fromJsonString(PersistedTodoListSchema)])
  })
)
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
          k === -step || (k !== step && prevSlice[k - 1 + prevD]! < prevSlice[k + 1 + prevD]!)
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
export function extractPersistedToolDiffMetadata(
  toolName: string,
  rawArgs: string,
  options: {
    readonly maxLines?: number | undefined
    readonly maxChars?: number | undefined
    readonly contextLines?: number | undefined
    readonly startLine?: number | undefined
    readonly oldContent?: string | undefined
    readonly newContent?: string | undefined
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
    options.newContent ??
    (toolName === "edit" ? (args.newString ?? args.new_string ?? "") : (args.content ?? ""))
  if (
    toolName === "edit" &&
    oldRaw === undefined &&
    options.newContent === undefined &&
    args.newString === undefined &&
    args.new_string === undefined
  ) {
    return undefined
  }
  if (toolName === "write" && args.content === undefined) {
    return undefined
  }
  const oldLines = oldRaw !== undefined && oldRaw.length > 0 ? oldRaw.split("\n") : []
  const newLines = newRaw.length > 0 ? newRaw.split("\n") : []
  if (oldLines.length === 0 && newLines.length === 0) return undefined
  const ops = computeCompactMyersLineOps(oldLines, newLines)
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
export function computeRoundCacheHitPct(
  inputTokens: number,
  cachedInputTokens: number
): number {
  const safeIn = Number.isFinite(inputTokens) ? Math.max(0, Math.round(inputTokens)) : 0
  const safeCached = Number.isFinite(cachedInputTokens)
    ? Math.min(safeIn, Math.max(0, Math.round(cachedInputTokens)))
    : 0
  if (safeIn <= 0) return 0
  return Math.min(100, Math.round((safeCached / safeIn) * 1000) / 10)
}
export interface RoundWireManifest {
  readonly systemPromptSha256: string
  readonly systemPromptChars: number
  readonly toolNames: ReadonlyArray<string>
  readonly model: string
  readonly loraSha256: string | null
  readonly profileId: string | null
}
const localLoraSha256Cache = new Map<
  string,
  { readonly mtimeMs: number; readonly size: number; readonly sha256: string }
>()
export function resolveActiveLocalLoraSha256(input: {
  readonly provider?: string | undefined
  readonly baseUrl?: string | undefined
  readonly homeDir?: string | undefined
}): string | null {
  const provider = (input.provider ?? "").trim().toLowerCase()
  const baseUrl = (input.baseUrl ?? "").trim().toLowerCase()
  const isLocal =
    provider === "psionic-local" ||
    provider === "psionic-pq4a" ||
    provider === "local" ||
    baseUrl.includes("127.0.0.1") ||
    baseUrl.includes("localhost")
  if (!isLocal) return null
  try {
    const resolved = resolveSharedQwen4Paths({ homeDir: input.homeDir })
    const loraPath = resolved.pq4aLoraPath
    if (!loraPath || !resolved.pq4aLoraPresent) return null
    const st = fs.statSync(loraPath)
    if (!st.isFile() || st.size <= 0 || st.size > 256 * 1024 * 1024) return null
    const cached = localLoraSha256Cache.get(loraPath)
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.sha256
    }
    const sha256 = createHash("sha256").update(fs.readFileSync(loraPath)).digest("hex")
    localLoraSha256Cache.set(loraPath, { mtimeMs: st.mtimeMs, size: st.size, sha256 })
    return sha256
  } catch {
    return null
  }
}
export function buildRoundWireManifest(input: {
  readonly systemPrompt: string
  readonly toolNames: ReadonlyArray<string>
  readonly model: string
  readonly loraSha256?: string | null | undefined
  readonly profileId?: string | null | undefined
}): RoundWireManifest {
  const promptText = input.systemPrompt ?? ""
  const systemPromptSha256 = createHash("sha256").update(promptText, "utf8").digest("hex")
  const normalizedLora =
    typeof input.loraSha256 === "string" && /^[0-9a-f]{64}$/i.test(input.loraSha256.trim())
      ? input.loraSha256.trim().toLowerCase()
      : null
  const normalizedProfile =
    typeof input.profileId === "string" && input.profileId.trim().length > 0
      ? input.profileId.trim().toLowerCase()
      : null
  return {
    systemPromptSha256,
    systemPromptChars: promptText.length,
    toolNames: [...input.toolNames],
    model: input.model,
    loraSha256: normalizedLora,
    profileId: normalizedProfile
  }
}
export interface RoundUsageTranscriptEntry {
  readonly turn: number
  readonly turnId?: TurnId | undefined
  readonly round: number
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  readonly cacheHitPct: number
  readonly wireManifest?: RoundWireManifest | undefined
}
export interface SidechainForensicsSummary {
  readonly roundUsageCount: number
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  readonly cacheHitPct: number
  readonly midTurnCompacts: number
}
export interface ExportedMarkdownResult {
  readonly filePath: string
  readonly bytes: number
}
export interface SessionTranscriptWriter {
  readonly sessionId: SessionId
  readonly filePath: string
  readonly atifEventStreamPath?: string | undefined
  readonly recordUserPrompt: (
    turn: number,
    prompt: string,
    turnId?: TurnId,
    options?: {
      readonly steered?: boolean | undefined
      readonly round?: number | undefined
      readonly modelPrompt?: string | undefined
    }
  ) => void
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
    readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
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
  readonly recordSessionTags?: (tags: ReadonlyArray<string>) => void
  readonly recordEndpointSwitch?: (endpoint: {
    readonly provider: string
    readonly model: string
    readonly baseUrl: string
  }) => void
  readonly recordFork?: (parentSessionId: SessionId | string) => void
  readonly recordContextNotes?: (entry: {
    readonly version: 1
    readonly text: string
    readonly updatedAt: string
  }) => void
  readonly recordTodoSnapshot?: (todos: ReadonlyArray<PersistedTodoItem>) => void
  readonly recordWatchdogIntervention?: (entry: {
    readonly turn: number
    readonly turnId?: TurnId | undefined
    readonly round: number
    readonly level: 1 | 2 | 3
    readonly reason: string
    readonly signature?: string | undefined
    readonly summary: string
  }) => void
  readonly recordTtsrTrigger?: (entry: {
    readonly turn: number
    readonly turnId?: TurnId | undefined
    readonly round: number
    readonly ruleId: string
    readonly toolName?: string | undefined
    readonly action: "interrupt_and_retry" | "inject_warning" | "downgraded_to_approval"
    readonly matchedPreview: string
  }) => void
  readonly recordPrefixSnapshot?: (entry: {
    readonly sentSystemPrompt?: string | undefined
    readonly sentInlineToolsJson?: string | undefined
  }) => void
  readonly recordZeratulTrace?: (frame: ZeratulTelemetryFrame) => void
  readonly recordRoundUsage?: (entry: RoundUsageTranscriptEntry) => void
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
  readonly tags?: ReadonlyArray<string> | undefined
  readonly parentSessionId?: SessionId | undefined
  readonly contextNotes?:
    | {
        readonly version: 1
        readonly text: string
        readonly updatedAt: string
      }
    | undefined
}
export interface SavedSessionSearchHit {
  readonly session: SavedSessionSummary
  readonly rank: number
  readonly matchedTurn: number
  readonly matchedKind: "meta" | "user" | "assistant" | "compaction"
  readonly preview: string
}
export interface SearchSavedSessionsOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly limit?: number | undefined
  readonly tag?: string | undefined
  readonly backfillAll?: boolean | undefined
  readonly disableSqlite?: boolean | undefined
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
  readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
  readonly compactionBefore?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly compactionAfter?: ReadonlyArray<CompactionBoundaryMarker> | undefined
}
export interface SessionLogEntry {
  readonly turn: number
  readonly turnId?: TurnId | undefined
  readonly capabilityProvenance: ReadonlyArray<CapabilityProvenanceItem>
}
export interface PersistedWatchdogIntervention {
  readonly ts?: string | undefined
  readonly turn: number
  readonly round: number
  readonly level: 1 | 2 | 3
  readonly reason: string
  readonly signature?: string | undefined
  readonly summary: string
}
export interface PersistedTtsrTrigger {
  readonly ts?: string | undefined
  readonly turn: number
  readonly round: number
  readonly ruleId: string
  readonly toolName?: string | undefined
  readonly action: "interrupt_and_retry" | "inject_warning" | "downgraded_to_approval"
  readonly matchedPreview: string
}
export interface LoadedSession {
  readonly summary: SavedSessionSummary
  readonly history: ReadonlyArray<ChatMessage>
  readonly restoredTurns: ReadonlyArray<RestoredSessionTurn>
  readonly compactionBoundaries?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly watchdogInterventions?: ReadonlyArray<PersistedWatchdogIntervention> | undefined
  readonly ttsrTriggers?: ReadonlyArray<PersistedTtsrTrigger> | undefined
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly lastUuid?: string | undefined
  readonly sessionName?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly parentSessionId?: SessionId | undefined
  readonly contextNotes?:
    | {
        readonly version: 1
        readonly text: string
        readonly updatedAt: string
      }
    | undefined
  readonly todos?: ReadonlyArray<PersistedTodoItem> | undefined
  readonly sentSystemPrompt?: string | undefined
  readonly sentInlineToolsJson?: string | undefined
}
export function formatFileStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}
export function resolveSessionsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "sessions")
}
export function resolveAtifEventStreamPath(dir: string, sessionId: string): string {
  return path.join(dir, "atif-e", `${sessionId}.atif-e.jsonl`)
}
export function isSessionTranscriptJsonlFile(name: string): boolean {
  return (
    name.endsWith(".jsonl") &&
    name !== SESSION_CATALOG_FILENAME &&
    !name.endsWith(".atif.jsonl") &&
    !name.endsWith(".atif-e.jsonl")
  )
}
export function resolveMarkdownExportsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "exports")
}
interface DagFields {
  readonly uuid?: string | undefined
  readonly parentUuid?: string | null | undefined
}
export type TranscriptRecord =
  | (DagFields & {
      readonly type: "session_start"
      readonly ts: string
      readonly sessionId: string
      readonly cwd: string
      readonly provider: string
      readonly model: string
      readonly baseUrl: string
      readonly parentSessionId?: string | null | undefined
      readonly tags?: ReadonlyArray<string> | undefined
      readonly sentSystemPrompt?: string | undefined
      readonly sentInlineToolsJson?: string | undefined
    })
  | (DagFields & {
      readonly type: "prefix_snapshot"
      readonly ts: string
      readonly sentSystemPrompt?: string | undefined
      readonly sentInlineToolsJson?: string | undefined
    })
  | (DagFields & {
      readonly type: "user_prompt"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly prompt: string
      readonly modelPrompt?: string | undefined
      readonly steered?: boolean | undefined
      readonly round?: number | undefined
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
      readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
      readonly cumulativeTokens?: number | undefined
      readonly sentSystemPrompt?: string | undefined
      readonly sentInlineToolsJson?: string | undefined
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
      readonly type: "session_tags"
      readonly ts: string
      readonly tags: ReadonlyArray<string>
    })
  | (DagFields & {
      readonly type: "session_fork"
      readonly ts: string
      readonly parentSessionId: string
    })
  | (DagFields & {
      readonly type: "context_notes"
      readonly ts: string
      readonly version: 1
      readonly text: string
      readonly updatedAt: string
    })
  | (DagFields & {
      readonly type: "todo_snapshot"
      readonly ts: string
      readonly todos: ReadonlyArray<PersistedTodoItem>
    })
  | (DagFields & {
      readonly type: "watchdog_intervention"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly round: number
      readonly level: 1 | 2 | 3
      readonly reason: string
      readonly signature?: string | undefined
      readonly summary: string
    })
  | (DagFields & {
      readonly type: "ttsr_trigger"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly round: number
      readonly ruleId: string
      readonly toolName?: string | undefined
      readonly action: "interrupt_and_retry" | "inject_warning" | "downgraded_to_approval"
      readonly matchedPreview: string
    })
  | (DagFields & {
      readonly type: "zeratul_trace"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly frame: ZeratulTelemetryFrame
    })
  | (DagFields & {
      readonly type: "round_usage"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly round: number
      readonly model?: string | undefined
      readonly provider?: string | undefined
      readonly inputTokens: number
      readonly cachedInputTokens: number
      readonly outputTokens: number
      readonly cacheHitPct: number
      readonly wireManifest?: RoundWireManifest | undefined
    })
  | (DagFields & {
      readonly type: "turn_error"
      readonly ts: string
      readonly turn: number
      readonly turnId?: TurnId | undefined
      readonly message: string
    })
export const pendingWriterFlushes = new Set<() => void>()
let exitHooksRegistered = false
export function registerGlobalExitHooks(): void {
  if (exitHooksRegistered) return
  exitHooksRegistered = true
  const flushAll = (): void => {
    for (const flushFn of [...pendingWriterFlushes]) {
      try {
        flushFn()
      } catch {}
    }
    pendingWriterFlushes.clear()
  }
  process.on("beforeExit", flushAll)
  process.on("exit", flushAll)
}
export interface TranscriptWriterInit {
  readonly pendingStartRecord?: TranscriptRecord | undefined
  readonly materialized: boolean
  readonly initialLastUuid?: string | null | undefined
  readonly initialCumulativeTokens?: number | undefined
  readonly initialLastTurn?: number | undefined
  readonly catalogSessionsDir?: string | undefined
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
  readonly harness?: string | undefined
  readonly billingSource?: string | undefined
  readonly estimatedUsd?: number | undefined
  readonly externalSessionId?: string | undefined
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
  readonly inputTokens?: number | undefined
  readonly cachedInputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly cacheHitPct?: number | undefined
  readonly midTurnCompacts?: number | undefined
  readonly error?: string | undefined
}
export interface SubagentSidechainTranscript {
  readonly writer: SessionTranscriptWriter
  readonly jsonlPath: string
  readonly metaPath: string
  readonly writeMeta: (patch: Partial<Omit<SubagentSidechainMeta, "schema">>) => void
  readonly getForensicsSummary: () => SidechainForensicsSummary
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
