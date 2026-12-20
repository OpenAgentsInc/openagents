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
import { performance } from "node:perf_hooks"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  SESSION_CATALOG_FILENAME,
  normalizeSessionTag,
  normalizeSessionTags,
  parseCatalogSearchQuery,
  redactCatalogSecrets,
  resolveSessionCatalogDbPath,
  runSyncWithSessionCatalog,
  type CatalogFileState,
  type CatalogFtsTurnEntry,
  type CatalogSessionRecord,
  type SessionCatalogServiceShape,
  type UpsertCatalogSessionInput
} from "@openagentsinc/agent/psionic-engine/sqlite/index.ts"
import {
  PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA,
  type PsionicSubagentSidechainSchema
} from "@openagentsinc/shared/psionic-code-wire.ts"
import {
  CapabilityProvenanceItemSchema,
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  ATIF_EXT_PSIONIC_CODE,
  ATIF_V2_SCHEMA_VERSION,
  inferActionExecutor,
  inferCanonicalAction,
  type AtifContentPart,
  type AtifEventRecord,
  type AtifMetaRecord
} from "@openagentsinc/shared/atif-v2.ts"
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
  CONTEXT_NOTES_OPEN_TAG,
  ContextNotesStore,
  MAX_CONTEXT_NOTES_BYTES,
  capContextNotesUtf8
} from "./contextNotes.ts"
import {
  ChatToolCall,
  ChatTurnMetrics,
  ChatUsage,
  type ChatEndpoint,
  type ChatHarnessMetrics,
  type ChatMessage
} from "./provider.ts"

export {
  CapabilityProvenanceItemSchema,
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
}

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

export const PersistedTodoItemSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  content: Schema.NonEmptyString,
  status: Schema.Literals(["pending", "in_progress", "completed", "cancelled"]),
  priority: Schema.optional(Schema.Literals(["high", "medium", "low"]))
})
export type PersistedTodoItem = typeof PersistedTodoItemSchema.Type

const PersistedTodoListSchema = Schema.Array(PersistedTodoItemSchema)
const PersistedTodoWriteArgsSchema = Schema.fromJsonString(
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
  readonly contextNotes?: {
    readonly version: 1
    readonly text: string
    readonly updatedAt: string
  } | undefined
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
  readonly contextNotes?: {
    readonly version: 1
    readonly text: string
    readonly updatedAt: string
  } | undefined
  readonly todos?: ReadonlyArray<PersistedTodoItem> | undefined
  readonly sentSystemPrompt?: string | undefined
  readonly sentInlineToolsJson?: string | undefined
}

function formatFileStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}

export function resolveSessionsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "sessions")
}

export function resolveAtifEventStreamPath(dir: string, sessionId: string): string {
  return path.join(dir, "atif-e", `${sessionId}.atif-e.jsonl`)
}

function isSessionTranscriptJsonlFile(name: string): boolean {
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

type TranscriptRecord =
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
  readonly catalogSessionsDir?: string | undefined
}

function makeTranscriptWriter(
  dir: string,
  filePath: string,
  sessionId: SessionId,
  init: TranscriptWriterInit
): SessionTranscriptWriter {
  const brandedSessionId = makeSessionId(
    sessionId.trim().length > 0 ? sessionId : "psionic-session"
  )
  let materialized = init.materialized
  let pendingStartRecord = init.pendingStartRecord
  let lastUuid: string | null =
    init.initialLastUuid !== undefined
      ? init.initialLastUuid
      : (init.pendingStartRecord?.uuid ?? null)
  let cumulativeTokens = init.initialCumulativeTokens ?? 0
  let lastRecordedTurn = init.initialLastTurn ?? 0
  const atifEventStreamPath = resolveAtifEventStreamPath(dir, brandedSessionId)
  const atifDir = path.dirname(atifEventStreamPath)
  let atifDirCreated = init.materialized && fs.existsSync(atifDir)
  let atifHeaderWritten = init.materialized && fs.existsSync(atifEventStreamPath)
  let atifSeq = 0
  let dirCreated = init.materialized
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  const pendingChunks: Array<string> = []
  const pendingAtifChunks: Array<string> = []
  const pendingCatalogRecords: Array<TranscriptRecord> = []
  let pendingPrefixSnapshot:
    | {
        readonly sentSystemPrompt?: string | undefined
        readonly sentInlineToolsJson?: string | undefined
      }
    | undefined

  const safeParseArgsObject = (rawArgs: string): Record<string, unknown> => {
    try {
      const parsed: unknown = JSON.parse(rawArgs.trim() || "{}")
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          out[k] = typeof v === "string" ? redactCatalogSecrets(v) : v
        }
        return out
      }
    } catch {
      // ignore malformed partial JSON
    }
    return { raw: redactCatalogSecrets(rawArgs) }
  }

  const enqueueAtifEventForRecord = (record: TranscriptRecord): void => {
    const evId = record.uuid ?? randomUUID()
    if (!atifHeaderWritten) {
      const metaTs = record.type === "session_start" ? record.ts : new Date().toISOString()
      const metaRec: AtifMetaRecord = {
        type: "meta",
        meta: {
          schema_version: ATIF_V2_SCHEMA_VERSION,
          document_type: "events",
          create_time: metaTs
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(metaRec)}\n`)
      atifHeaderWritten = true
    }

    if (record.type === "session_start") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          trajectory: {
            status: "running",
            ...(record.tags && record.tags.length > 0 ? { tags: record.tags } : {}),
            agent: {
              name: "psionic-code",
              model: {
                name: record.model,
                provider: record.provider
              }
            },
            environments: [
              {
                name: "host",
                os: process.platform,
                arch: process.arch,
                cwd: redactCatalogSecrets(record.cwd)
              }
            ]
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }

    if (record.type === "user_prompt") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          step: {
            source: "user",
            content: [{ type: "text", text: redactCatalogSecrets(record.prompt) }]
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }

    if (record.type === "tool_call") {
      atifSeq += 1
      const argsObj = safeParseArgsObject(record.arguments)
      const outText = redactCatalogSecrets(record.content ?? record.preview)
      const canonical = inferCanonicalAction({
        name: record.name,
        arguments: argsObj,
        outputText: outText,
        errored: !record.ok
      })
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          response_id: `turn-${record.turnId ?? record.turn}`,
          action: {
            action_id: record.id,
            type: "tool",
            name: record.name,
            arguments: argsObj,
            executor: inferActionExecutor(record.name),
            environment_name: "host",
            ...(record.ok ? {} : { errored: true }),
            ...(canonical ? { canonical } : {}),
            output: [{ type: "text", text: outText }],
            extensions: {
              [ATIF_EXT_PSIONIC_CODE]: {
                duration_ms: record.durationMs
              }
            }
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }

    if (record.type === "assistant_turn") {
      atifSeq += 1
      const content: Array<AtifContentPart> = []
      if (record.reasoning.trim().length > 0) {
        content.push({
          type: "reasoning",
          reasoning: { text: redactCatalogSecrets(record.reasoning) }
        })
      }
      if (record.text.length > 0) {
        content.push({ type: "text", text: redactCatalogSecrets(record.text) })
      }
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          response_id: `turn-${record.turnId ?? record.turn}`,
          step: {
            source: "agent",
            stop_reason: record.toolCalls && record.toolCalls.length > 0 ? "tools" : "completed",
            ...(content.length > 0 ? { content } : {}),
            ...(record.usage
              ? {
                  metrics: {
                    input_tokens: Math.max(0, Math.floor(record.usage.inputTokens)),
                    output_tokens: Math.max(0, Math.floor(record.usage.outputTokens)),
                    ...(record.usage.cachedInputTokens !== undefined
                      ? { cache_read_tokens: Math.max(0, Math.floor(record.usage.cachedInputTokens)) }
                      : {})
                  }
                }
              : {}),
            ...(record.capabilityProvenance && record.capabilityProvenance.length > 0
              ? {
                  extensions: {
                    [ATIF_EXT_PSIONIC_CODE]: {
                      capability_provenance: record.capabilityProvenance
                    }
                  }
                }
              : {})
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }

    if (record.type === "compaction") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          step: {
            source: "system",
            compaction: {
              trigger: record.trigger === "manual" ? "manual" : "limit",
              boundary: "replace",
              tokens_before: record.beforeTokens,
              tokens_after: record.afterTokens,
              summary: redactCatalogSecrets(record.summary)
            }
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }

    if (record.type === "rewind") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          branch: {
            ...(record.targetUuid ? { after_event_id: record.targetUuid } : {}),
            reason: "rewind"
          },
          extensions: {
            [ATIF_EXT_PSIONIC_CODE]: {
              target_turn: record.targetTurn,
              mode: record.mode
            }
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }

    if (record.type === "turn_error") {
      atifSeq += 1
      const errMsg = redactCatalogSecrets(record.message)
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          response_id: `turn-${record.turnId ?? record.turn}`,
          step: {
            source: "agent",
            stop_reason: "errored",
            error: { message: errMsg },
            content: [{ type: "text", text: `Error: ${errMsg}` }]
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
    }
  }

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
    const atifPayload = pendingAtifChunks.splice(0, pendingAtifChunks.length).join("")
    const catalogBatch =
      init.catalogSessionsDir !== undefined
        ? pendingCatalogRecords.splice(0, pendingCatalogRecords.length)
        : []
    if (init.catalogSessionsDir === undefined && pendingCatalogRecords.length > 0) {
      pendingCatalogRecords.length = 0
    }
    pendingWriterFlushes.delete(flushSync)
    let wroteJsonl = false
    try {
      if (!dirCreated) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        dirCreated = true
      }
      fs.appendFileSync(filePath, payload, { mode: 0o600 })
      wroteJsonl = true
    } catch {
      // Never crash chat on transcript I/O failure
    }
    if (wroteJsonl && atifPayload.length > 0) {
      try {
        if (!atifDirCreated) {
          fs.mkdirSync(atifDir, { recursive: true, mode: 0o700 })
          atifDirCreated = true
        }
        fs.appendFileSync(atifEventStreamPath, atifPayload, { mode: 0o600 })
      } catch {
        // ATIF-E sidecar stream is best-effort and never blocks session transcript I/O
      }
    }
    if (wroteJsonl && init.catalogSessionsDir !== undefined && catalogBatch.length > 0) {
      try {
        projectFlushedRecordsToCatalog(
          init.catalogSessionsDir,
          filePath,
          brandedSessionId,
          catalogBatch
        )
      } catch {
        // SQLite catalog projection is non-fatal; canonical .jsonl remains authoritative
      }
    }
  }

  const scheduleAsyncFlush = (): void => {
    if (flushTimer !== undefined) return
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      flushSync()
    }, ASYNC_FLUSH_DELAY_MS)
    flushTimer.unref?.()
  }

  const flush = (): Promise<void> => {
    flushSync()
    return Promise.resolve()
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
        enqueueAtifEventForRecord(pendingStartRecord)
        if (init.catalogSessionsDir !== undefined) {
          pendingCatalogRecords.push(pendingStartRecord)
        }
        pendingStartRecord = undefined
      }
    }
    pendingChunks.push(`${JSON.stringify(record)}\n`)
    enqueueAtifEventForRecord(record)
    if (init.catalogSessionsDir !== undefined) {
      pendingCatalogRecords.push(record)
    }
    pendingWriterFlushes.add(flushSync)
    registerGlobalExitHooks()
    if (options.syncFlush) {
      flushSync()
    } else {
      scheduleAsyncFlush()
    }
  }

  return {
    sessionId: brandedSessionId,
    filePath,
    atifEventStreamPath,
    recordUserPrompt(turn, prompt, turnId, options) {
      if (turn > lastRecordedTurn) lastRecordedTurn = turn
      const dag = nextDagFields()
      const modelPrompt =
        options?.modelPrompt !== undefined && options.modelPrompt !== prompt
          ? options.modelPrompt
          : undefined
      enqueueRecord(
        {
          type: "user_prompt",
          ...dag,
          ts: new Date().toISOString(),
          turn,
          ...(turnId !== undefined ? { turnId } : {}),
          prompt,
          ...(modelPrompt !== undefined ? { modelPrompt } : {}),
          ...(options?.steered === true ? { steered: true } : {}),
          ...(options?.round !== undefined ? { round: options.round } : {})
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
      const attachedPrefix = pendingPrefixSnapshot
      pendingPrefixSnapshot = undefined
      const turnRecord: TranscriptRecord = {
        type: "assistant_turn",
        ...dag,
        ts: new Date().toISOString(),
        ...entry,
        ...(harness !== undefined ? { harness } : {}),
        ...(cumulativeTokens > 0 ? { cumulativeTokens } : {}),
        ...(attachedPrefix?.sentSystemPrompt !== undefined
          ? { sentSystemPrompt: attachedPrefix.sentSystemPrompt }
          : {}),
        ...(attachedPrefix?.sentInlineToolsJson !== undefined
          ? { sentInlineToolsJson: attachedPrefix.sentInlineToolsJson }
          : {})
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
    recordSessionTags(tags) {
      const iso = new Date().toISOString()
      const normalized = normalizeSessionTags(tags)
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "session_tags",
          ...dag,
          ts: iso,
          tags: normalized
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordFork(parentSessionId) {
      const cleaned = parentSessionId.trim()
      if (cleaned.length === 0) return
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "session_fork",
          ...dag,
          ts: iso,
          parentSessionId: cleaned
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordContextNotes(entry) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      const capped = capContextNotesUtf8(entry.text, MAX_CONTEXT_NOTES_BYTES)
      enqueueRecord(
        {
          type: "context_notes",
          ...dag,
          ts: iso,
          version: 1,
          text: capped,
          updatedAt: entry.updatedAt || iso
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordTodoSnapshot(todos) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "todo_snapshot",
          ...dag,
          ts: iso,
          todos: todos.map((item) => ({
            id: item.id,
            content: item.content,
            status: item.status,
            ...(item.priority !== undefined ? { priority: item.priority } : {})
          }))
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordWatchdogIntervention(entry) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "watchdog_intervention",
          ...dag,
          ts: iso,
          turn: entry.turn,
          ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
          round: entry.round,
          level: entry.level,
          reason: entry.reason,
          ...(entry.signature !== undefined ? { signature: entry.signature } : {}),
          summary: entry.summary
        },
        { materialize: true, syncFlush: false }
      )
    },
    recordTtsrTrigger(entry) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "ttsr_trigger",
          ...dag,
          ts: iso,
          turn: entry.turn,
          ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
          round: entry.round,
          ruleId: entry.ruleId,
          ...(entry.toolName !== undefined ? { toolName: entry.toolName } : {}),
          action: entry.action,
          matchedPreview: entry.matchedPreview
        },
        { materialize: true, syncFlush: false }
      )
    },
    recordPrefixSnapshot(entry) {
      if (entry.sentSystemPrompt === undefined && entry.sentInlineToolsJson === undefined) return
      const MAX_INLINE_START_RECORD_BYTES = 24_576
      if (pendingStartRecord !== undefined && pendingStartRecord.type === "session_start") {
        const merged: TranscriptRecord = {
          ...pendingStartRecord,
          ...(entry.sentSystemPrompt !== undefined
            ? { sentSystemPrompt: entry.sentSystemPrompt }
            : {}),
          ...(entry.sentInlineToolsJson !== undefined
            ? { sentInlineToolsJson: entry.sentInlineToolsJson }
            : {})
        }
        if (Buffer.byteLength(JSON.stringify(merged), "utf8") < MAX_INLINE_START_RECORD_BYTES) {
          pendingStartRecord = merged
          return
        }
      } else if (
        pendingChunks.length > 0 &&
        pendingChunks[0]!.startsWith('{"type":"session_start"')
      ) {
        try {
          const parsedStart = JSON.parse(pendingChunks[0]!) as Record<string, unknown>
          const patchedObj = {
            ...parsedStart,
            ...(entry.sentSystemPrompt !== undefined
              ? { sentSystemPrompt: entry.sentSystemPrompt }
              : {}),
            ...(entry.sentInlineToolsJson !== undefined
              ? { sentInlineToolsJson: entry.sentInlineToolsJson }
              : {})
          }
          const patchedLine = `${JSON.stringify(patchedObj)}\n`
          if (Buffer.byteLength(patchedLine, "utf8") < MAX_INLINE_START_RECORD_BYTES) {
            pendingChunks[0] = patchedLine
            return
          }
        } catch {
          // Fall back to attaching on assistant_turn
        }
      }
      pendingPrefixSnapshot = entry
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
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly sessionId?: string | undefined
  readonly parentSessionId?: SessionId | string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly sentSystemPrompt?: string | undefined
  readonly sentInlineToolsJson?: string | undefined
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
  const dir = options.sessionsDir ? path.resolve(options.sessionsDir) : resolveSessionsDir(options.homeDir)
  const filePath = path.join(dir, `${sessionId}.jsonl`)
  const normalizedTags = options.tags ? normalizeSessionTags(options.tags) : undefined
  const cleanParentId = options.parentSessionId?.trim()

  const startUuid = randomUUID()
  const startRecord: TranscriptRecord = {
    type: "session_start",
    uuid: startUuid,
    parentUuid: null,
    ts: now.toISOString(),
    sessionId,
    cwd: options.cwd,
    provider: options.endpoint.provider,
    model: options.endpoint.model,
    baseUrl: options.endpoint.baseUrl,
    ...(cleanParentId && cleanParentId.length > 0 ? { parentSessionId: cleanParentId } : {}),
    ...(normalizedTags && normalizedTags.length > 0 ? { tags: normalizedTags } : {}),
    ...(options.sentSystemPrompt !== undefined
      ? { sentSystemPrompt: options.sentSystemPrompt }
      : {}),
    ...(options.sentInlineToolsJson !== undefined
      ? { sentInlineToolsJson: options.sentInlineToolsJson }
      : {})
  }

  return makeTranscriptWriter(dir, filePath, sessionId, {
    pendingStartRecord: startRecord,
    materialized: false,
    initialLastUuid: startUuid,
    catalogSessionsDir: dir
  })
}

export function openExistingSessionTranscript(
  filePath: string,
  sessionId: SessionId | string
): SessionTranscriptWriter {
  const brandedId = makeSessionId(sessionId)
  const dir = path.dirname(filePath)
  const isSidechainDir = path.basename(dir) === "subagents"
  const tailMeta = readTailResumeMetadata(filePath)
  return makeTranscriptWriter(dir, filePath, brandedId, {
    materialized: true,
    initialLastUuid: tailMeta.lastUuid,
    initialCumulativeTokens: tailMeta.cumulativeTokens,
    initialLastTurn: tailMeta.lastTurn,
    ...(isSidechainDir ? {} : { catalogSessionsDir: dir })
  })
}

export function forkSessionTranscript(options: {
  readonly parentSessionId: SessionId | string
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly history: ReadonlyArray<ChatMessage>
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly todos?: ReadonlyArray<PersistedTodoItem> | undefined
  readonly sentSystemPrompt?: string | undefined
  readonly sentInlineToolsJson?: string | undefined
  readonly enabled?: boolean | undefined
}): SessionTranscriptWriter | undefined {
  const forked = createSessionTranscript({
    cwd: options.cwd,
    endpoint: options.endpoint,
    homeDir: options.homeDir,
    sessionsDir: options.sessionsDir,
    sessionId: options.sessionId,
    parentSessionId: options.parentSessionId,
    tags: options.tags,
    sentSystemPrompt: options.sentSystemPrompt,
    sentInlineToolsJson: options.sentInlineToolsJson,
    enabled: options.enabled
  })
  if (!forked) return undefined

  let turnNum = 0
  let roundNum = 0
  const pendingToolCalls = new Map<string, ChatToolCall>()
  for (const msg of options.history) {
    if (msg.role === "user") {
      turnNum += 1
      roundNum = 0
      pendingToolCalls.clear()
      forked.recordUserPrompt(turnNum, msg.content)
    } else if (msg.role === "assistant") {
      roundNum += 1
      const hasToolCalls = msg.toolCalls !== undefined && msg.toolCalls.length > 0
      pendingToolCalls.clear()
      if (hasToolCalls && msg.toolCalls) {
        for (const call of msg.toolCalls) pendingToolCalls.set(call.id, call)
      }
      forked.recordAssistantTurn({
        turn: Math.max(1, turnNum),
        text: msg.content,
        reasoning: msg.reasoningContent ?? "",
        rounds: roundNum,
        forcedSynthesis: false,
        ...(hasToolCalls && msg.toolCalls ? { toolCalls: msg.toolCalls } : {}),
        ...(msg.thoughtSignature ? { thoughtSignature: msg.thoughtSignature } : {}),
        ...(msg.thoughtSignatureModelId
          ? { thoughtSignatureModelId: msg.thoughtSignatureModelId }
          : {})
      })
    } else if (msg.role === "tool") {
      const call = msg.toolCallId ? pendingToolCalls.get(msg.toolCallId) : undefined
      const toolName = msg.toolName ?? call?.name ?? "tool"
      const toolId =
        msg.toolCallId ?? call?.id ?? `tool_${Math.max(1, turnNum)}_${Math.max(1, roundNum)}`
      const firstLine = msg.content.split("\n")[0]?.trim().slice(0, 120) ?? ""
      forked.recordToolCall({
        turn: Math.max(1, turnNum),
        round: Math.max(1, roundNum),
        id: toolId,
        name: toolName,
        arguments: call?.arguments ?? "{}",
        summary: "",
        deduped: false,
        ok: !msg.content.startsWith("Error:"),
        preview: firstLine,
        durationMs: 0,
        content: msg.content
      })
    }
  }
  if (options.sessionName !== undefined) {
    forked.recordSessionRename?.(options.sessionName)
  }
  if (options.tags && options.tags.length > 0) {
    forked.recordSessionTags?.(options.tags)
  }
  if (options.todos && options.todos.length > 0) {
    forked.recordTodoSnapshot?.(options.todos)
  }
  forked.flushSync()
  return forked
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
      baseUrl: Schema.optionalKey(Schema.String),
      parentSessionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
      tags: Schema.optionalKey(Schema.Array(Schema.String)),
      sentSystemPrompt: Schema.optionalKey(Schema.String),
      sentInlineToolsJson: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("prefix_snapshot"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      sentSystemPrompt: Schema.optionalKey(Schema.String),
      sentInlineToolsJson: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("user_prompt"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      prompt: Schema.String,
      modelPrompt: Schema.optionalKey(Schema.String),
      steered: Schema.optionalKey(Schema.Boolean),
      round: Schema.optionalKey(Schema.Number)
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
      capabilityProvenance: Schema.optionalKey(Schema.Array(CapabilityProvenanceItemSchema)),
      cumulativeTokens: Schema.optionalKey(Schema.Number),
      sentSystemPrompt: Schema.optionalKey(Schema.String),
      sentInlineToolsJson: Schema.optionalKey(Schema.String)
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
      type: Schema.Literal("session_tags"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      tags: Schema.Array(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("session_fork"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      parentSessionId: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("context_notes"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      version: Schema.Number,
      text: Schema.String,
      updatedAt: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("todo_snapshot"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      todos: PersistedTodoListSchema
    }),
    Schema.Struct({
      type: Schema.Literal("watchdog_intervention"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      round: Schema.Number,
      level: Schema.Literals([1, 2, 3]),
      reason: Schema.String,
      signature: Schema.optionalKey(Schema.String),
      summary: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("ttsr_trigger"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      round: Schema.Number,
      ruleId: Schema.String,
      toolName: Schema.optionalKey(Schema.String),
      action: Schema.Literals([
        "interrupt_and_retry",
        "inject_warning",
        "downgraded_to_approval"
      ]),
      matchedPreview: Schema.String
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
      model: Schema.optionalKey(Schema.String),
      parentSessionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
      tags: Schema.optionalKey(Schema.Array(Schema.String)),
      sentSystemPrompt: Schema.optionalKey(Schema.String),
      sentInlineToolsJson: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("prefix_snapshot"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      sentSystemPrompt: Schema.optionalKey(Schema.String),
      sentInlineToolsJson: Schema.optionalKey(Schema.String)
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
      targetTurn: Schema.optionalKey(Schema.Number),
      mode: Schema.optionalKey(Schema.Literals(["both", "code-only", "conversation-only"]))
    }),
    Schema.Struct({
      type: Schema.Literal("session_rename"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      timestamp: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.NullOr(Schema.String))
    }),
    Schema.Struct({
      type: Schema.Literal("session_tags"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      tags: Schema.Array(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("session_fork"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      parentSessionId: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("context_notes"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("todo_snapshot"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("watchdog_intervention"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("ttsr_trigger"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String)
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

type FastCatalogReadResult =
  | { readonly status: "invalid" }
  | { readonly status: "skipped-cwd" }
  | {
      readonly status: "ok"
      readonly summary: SavedSessionSummary
      readonly catalogInput: UpsertCatalogSessionInput
    }

function readCatalogMetadataFast(
  filePath: string,
  stat: fs.Stats,
  cwdFilter?: string
): FastCatalogReadResult {
  if (stat.size <= 0) return { status: "invalid" }

  const fallbackId = path.basename(filePath, ".jsonl")
  let sessionId = fallbackId
  let cwd = ""
  let provider = "unknown"
  let model = "unknown"
  let startedAt = ""
  let updatedAt = ""
  let rawFirstPrompt = ""
  let sessionName: string | undefined
  let tags: ReadonlyArray<string> = []
  let parentSessionId: string | undefined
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
    if (rec.type === "session_tags") {
      tags = normalizeSessionTags(rec.tags)
      return true
    }
    if (rec.type === "session_fork") {
      const cleanedParent = rec.parentSessionId.trim()
      if (cleanedParent.length > 0) parentSessionId = cleanedParent
      return true
    }
    if (rec.type === "session_start") {
      sawSessionStart = true
      sessionId = rec.sessionId || fallbackId
      cwd = rec.cwd || ""
      provider = rec.provider || provider
      model = rec.model || model
      startedAt = rec.ts || startedAt
      if (rec.parentSessionId) {
        const cleanedParent = rec.parentSessionId.trim()
        if (cleanedParent.length > 0) parentSessionId = cleanedParent
      }
      if (rec.tags && rec.tags.length > 0) {
        tags = normalizeSessionTags(rec.tags)
      }
      return true
    }
    if (rec.type === "rewind") {
      if (rec.mode !== "code-only" && rec.targetTurn !== undefined) {
        for (const t of [...turnSet]) {
          if (t > rec.targetTurn) turnSet.delete(t)
        }
        maxTurn = Math.min(maxTurn, rec.targetTurn)
        if (rec.targetTurn <= 0) rawFirstPrompt = ""
      }
      return true
    }
    if (rec.type === "user_prompt") {
      if (rawFirstPrompt.length === 0) {
        rawFirstPrompt = normalizePromptPreview(rec.prompt)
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
        return { status: "skipped-cwd" }
      }
      if (rawFirstPrompt.length === 0 && truncatedTail.length > 0) {
        const fallback = extractTruncatedUserPromptFallback(truncatedTail)
        if (fallback.prompt) rawFirstPrompt = fallback.prompt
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
    return { status: "invalid" }
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }

  if (validRecords === 0) return { status: "invalid" }

  const mtimeIso = new Date(stat.mtimeMs).toISOString()
  const turns = isLargeFile ? Math.max(turnSet.size, maxTurn) : turnSet.size
  const totalTokens =
    latestCumulativeTokens !== undefined ? latestCumulativeTokens : headTokens + tailTokens
  const finalStartedAt = startedAt || updatedAt || mtimeIso
  const finalUpdatedAt =
    isLargeFile && !sawTailTimestamp ? mtimeIso : updatedAt || finalStartedAt || mtimeIso
  const brandedId = makeSessionId(sessionId.trim().length > 0 ? sessionId : "psionic-session")
  const cleanFirstPrompt = redactCatalogSecrets(rawFirstPrompt)
  const cleanName = sessionName ? redactCatalogSecrets(sessionName) : undefined

  const summary: SavedSessionSummary = {
    sessionId: brandedId,
    filePath,
    cwd,
    provider,
    model,
    startedAt: finalStartedAt,
    updatedAt: finalUpdatedAt,
    turns,
    firstPrompt: sessionName ?? rawFirstPrompt,
    totalTokens,
    ...(sessionName !== undefined ? { name: sessionName, sessionName } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(parentSessionId !== undefined ? { parentSessionId: makeSessionId(parentSessionId) } : {})
  }

  const catalogInput: UpsertCatalogSessionInput = {
    sessionId: brandedId,
    filePath,
    cwd,
    provider,
    model,
    startedAt: finalStartedAt,
    updatedAt: finalUpdatedAt,
    sortTsMs: stat.mtimeMs,
    turns,
    firstPrompt: cleanFirstPrompt,
    sessionName: cleanName ?? null,
    tags,
    totalTokens,
    parentSessionId: parentSessionId ?? null,
    fileMtimeMs: stat.mtimeMs,
    fileSizeBytes: stat.size,
    ftsIndexed: false
  }

  return { status: "ok", summary, catalogInput }
}

function readSessionSummaryFast(
  filePath: string,
  stat: fs.Stats,
  cwdFilter?: string
): SavedSessionSummary | undefined {
  const res = readCatalogMetadataFast(filePath, stat, cwdFilter)
  return res.status === "ok" ? res.summary : undefined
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
  let tags: ReadonlyArray<string> = []
  let parentSessionId: string | undefined
  let latestContextNotes:
    | { readonly version: 1; readonly text: string; readonly updatedAt: string }
    | undefined
  let latestTodos: ReadonlyArray<PersistedTodoItem> | undefined
  let sawExplicitTodoSnapshot = false
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let lastUuid: string | undefined
  let sentSystemPrompt: string | undefined
  let sentInlineToolsJson: string | undefined

  const history: Array<ChatMessage> = []
  const historyEndByTurn = new Map<number, number>([[0, 0]])
  const compactionBoundaries: Array<CompactionBoundaryMarker> = []
  const watchdogInterventions: Array<PersistedWatchdogIntervention> = []
  const ttsrTriggers: Array<PersistedTtsrTrigger> = []
  let lastSeenTurn = 0
  const turnMap = new Map<
    number,
    {
      prompt: string
      reasoning: string
      tools: Array<RestoredToolCall>
      reply: string
      metrics?: ChatTurnMetrics | undefined
      capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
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

    if (rec.type === "session_tags") {
      tags = normalizeSessionTags(rec.tags)
      continue
    }

    if (rec.type === "session_fork") {
      const cleanedParent = rec.parentSessionId.trim()
      if (cleanedParent.length > 0) parentSessionId = cleanedParent
      continue
    }

    if (rec.type === "context_notes") {
      latestContextNotes = {
        version: 1,
        text: capContextNotesUtf8(rec.text, MAX_CONTEXT_NOTES_BYTES),
        updatedAt: rec.updatedAt || rec.ts || updatedAt
      }
      continue
    }

    if (rec.type === "todo_snapshot") {
      sawExplicitTodoSnapshot = true
      latestTodos = rec.todos
      continue
    }

    if (rec.type === "watchdog_intervention") {
      watchdogInterventions.push({
        ...(rec.ts !== undefined ? { ts: rec.ts } : {}),
        turn: rec.turn,
        round: rec.round,
        level: rec.level,
        reason: rec.reason,
        ...(rec.signature !== undefined ? { signature: rec.signature } : {}),
        summary: rec.summary
      })
      continue
    }

    if (rec.type === "ttsr_trigger") {
      ttsrTriggers.push({
        ...(rec.ts !== undefined ? { ts: rec.ts } : {}),
        turn: rec.turn,
        round: rec.round,
        ruleId: rec.ruleId,
        ...(rec.toolName !== undefined ? { toolName: rec.toolName } : {}),
        action: rec.action,
        matchedPreview: rec.matchedPreview
      })
      continue
    }

    if (rec.type === "session_start") {
      sessionId = rec.sessionId || fallbackId
      cwd = rec.cwd || ""
      provider = rec.provider || provider
      model = rec.model || model
      startedAt = rec.ts || startedAt
      if (rec.parentSessionId) {
        const cleanedParent = rec.parentSessionId.trim()
        if (cleanedParent.length > 0) parentSessionId = cleanedParent
      }
      if (rec.tags && rec.tags.length > 0) {
        tags = normalizeSessionTags(rec.tags)
      }
      if (rec.sentSystemPrompt !== undefined) {
        sentSystemPrompt = rec.sentSystemPrompt
      }
      if (rec.sentInlineToolsJson !== undefined) {
        sentInlineToolsJson = rec.sentInlineToolsJson
      }
      continue
    }

    if (rec.type === "prefix_snapshot") {
      if (rec.sentSystemPrompt !== undefined) {
        sentSystemPrompt = rec.sentSystemPrompt
      }
      if (rec.sentInlineToolsJson !== undefined) {
        sentInlineToolsJson = rec.sentInlineToolsJson
      }
      continue
    }

    if (rec.type === "user_prompt") {
      flushPendingToolRound()
      activeAssistantToolCallIds.clear()
      const isSteeredMidTurn = rec.steered === true
      if (!isSteeredMidTurn && rec.turn > 1 && !historyEndByTurn.has(rec.turn - 1)) {
        historyEndByTurn.set(rec.turn - 1, history.length)
      }
      if (firstPrompt.length === 0) {
        firstPrompt = normalizePromptPreview(rec.prompt)
      }
      const prevTail = history[history.length - 1]
      const supersedesUncommittedPrompt =
        !isSteeredMidTurn &&
        rec.turn >= 1 &&
        rec.turn === lastSeenTurn &&
        prevTail !== undefined &&
        prevTail.role === "user" &&
        !prevTail.content.startsWith("<bash-input>") &&
        !rec.prompt.startsWith("<bash-input>")
      if (rec.turn > lastSeenTurn) lastSeenTurn = rec.turn
      const modelContent = rec.modelPrompt ?? rec.prompt
      if (supersedesUncommittedPrompt) {
        history[history.length - 1] = { role: "user", content: modelContent }
      } else {
        history.push({ role: "user", content: modelContent })
      }
      if (!isSteeredMidTurn || !turnMap.has(rec.turn)) {
        turnMap.set(rec.turn, {
          prompt: rec.prompt,
          reasoning: "",
          tools: [],
          reply: ""
        })
      }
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
      if (!sawExplicitTodoSnapshot && rec.name === "todowrite" && (rec.ok ?? true) && rec.arguments) {
        const decodedTodos = Schema.decodeOption(PersistedTodoWriteArgsSchema)(rec.arguments.trim() || "{}")
        if (Option.isSome(decodedTodos)) {
          latestTodos = decodedTodos.value.todos
        }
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
      if (rec.sentSystemPrompt !== undefined) {
        sentSystemPrompt = rec.sentSystemPrompt
      }
      if (rec.sentInlineToolsJson !== undefined) {
        sentInlineToolsJson = rec.sentInlineToolsJson
      }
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
          if (rec.capabilityProvenance && rec.capabilityProvenance.length > 0) {
            bucket.capabilityProvenance = rec.capabilityProvenance
          }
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
  if (
    latestContextNotes &&
    latestContextNotes.text.trim().length > 0 &&
    compactionBoundaries.length > 0 &&
    !repairedHistory.some((m) => m.content.includes(CONTEXT_NOTES_OPEN_TAG))
  ) {
    const tempStore = new ContextNotesStore()
    tempStore.restore(latestContextNotes)
    const block = tempStore.formatBlock()
    if (block) {
      repairedHistory.push({ role: "user", content: block })
    }
  }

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
      ...(data.capabilityProvenance !== undefined
        ? { capabilityProvenance: data.capabilityProvenance }
        : {}),
      ...(before !== undefined ? { compactionBefore: before } : {}),
      ...(after !== undefined && after.length > 0 ? { compactionAfter: after } : {})
    }
  })

  const brandedParentId =
    parentSessionId !== undefined ? makeSessionId(parentSessionId) : undefined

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
      ...(sessionName !== undefined ? { name: sessionName, sessionName } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(brandedParentId !== undefined ? { parentSessionId: brandedParentId } : {})
    },
    history: repairedHistory,
    restoredTurns,
    ...(compactionBoundaries.length > 0 ? { compactionBoundaries } : {}),
    ...(watchdogInterventions.length > 0 ? { watchdogInterventions } : {}),
    ...(ttsrTriggers.length > 0 ? { ttsrTriggers } : {}),
    totalInputTokens,
    totalOutputTokens,
    ...(lastUuid !== undefined ? { lastUuid } : {}),
    ...(sessionName !== undefined ? { sessionName } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(brandedParentId !== undefined ? { parentSessionId: brandedParentId } : {}),
    ...(latestContextNotes !== undefined ? { contextNotes: latestContextNotes } : {}),
    ...(latestTodos !== undefined ? { todos: latestTodos } : {}),
    ...(sentSystemPrompt !== undefined ? { sentSystemPrompt } : {}),
    ...(sentInlineToolsJson !== undefined ? { sentInlineToolsJson } : {})
  }
}

// ---------------------------------------------------------------------------
// Dual-Projected SQLite Session Catalog, Lazy Backfill & `< 5ms` FTS5 Search
// ---------------------------------------------------------------------------

const MAX_FTS_BACKFILL_FILE_BYTES = 256 * 1024
const FTS_BACKFILL_HEAD_BYTES = 192 * 1024
const FTS_BACKFILL_TAIL_BYTES = 64 * 1024
const METADATA_BACKFILL_CHUNK_LIMIT = 64
const FTS_BACKFILL_CHUNK_LIMIT = 64
const DEFAULT_FTS_BACKFILL_MAX_FILES_PER_CALL = 256
const WARM_ROLLING_STAT_BUDGET = 16

interface SyncedFileStamp {
  readonly mtimeMs: number
  readonly size: number
  readonly ftsIndexed: boolean
}

interface DirCatalogSyncState {
  dbIno: number
  dbDev: number
  dirMtimeMs: number
  readonly fileStamps: Map<string, SyncedFileStamp>
  knownFiles: Array<string>
  pendingMetadataBackfill: boolean
  pendingFtsBackfill: boolean
  rollingCursor: number
}

const dirCatalogSyncStates = new Map<string, DirCatalogSyncState>()

function catalogRecordToSavedSessionSummary(rec: CatalogSessionRecord): SavedSessionSummary {
  return {
    sessionId: makeSessionId(rec.sessionId.trim().length > 0 ? rec.sessionId : "psionic-session"),
    filePath: rec.filePath,
    cwd: rec.cwd,
    provider: rec.provider,
    model: rec.model,
    startedAt: rec.startedAt,
    updatedAt: rec.updatedAt,
    turns: rec.turns,
    firstPrompt: rec.sessionName ?? rec.firstPrompt,
    totalTokens: rec.totalTokens,
    ...(rec.sessionName !== undefined ? { name: rec.sessionName, sessionName: rec.sessionName } : {}),
    ...(rec.tags.length > 0 ? { tags: rec.tags } : {}),
    ...(rec.parentSessionId !== undefined
      ? { parentSessionId: makeSessionId(rec.parentSessionId) }
      : {})
  }
}

function readCatalogSessionWithFts(
  filePath: string,
  stat: fs.Stats
): UpsertCatalogSessionInput | undefined {
  if (stat.size <= 0) return undefined

  let fd: number | undefined
  let lines: Array<string> = []
  try {
    fd = fs.openSync(filePath, "r")
    if (stat.size <= MAX_FTS_BACKFILL_FILE_BYTES) {
      lines = readFdChunk(fd, 0, stat.size).split("\n")
    } else {
      const headText = readFdChunk(fd, 0, FTS_BACKFILL_HEAD_BYTES)
      const headLines = headText.split("\n")
      headLines.pop()
      const tailOffset = stat.size - FTS_BACKFILL_TAIL_BYTES
      const tailText = sliceAfterFirstNewline(readFdChunk(fd, tailOffset, FTS_BACKFILL_TAIL_BYTES))
      lines = [...headLines, ...tailText.split("\n")]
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

  const fallbackId = path.basename(filePath, ".jsonl")
  let sessionId = fallbackId
  let cwd = ""
  let provider = "unknown"
  let model = "unknown"
  let startedAt = ""
  let updatedAt = ""
  let rawFirstPrompt = ""
  let sessionName: string | undefined
  let tags: ReadonlyArray<string> = []
  let parentSessionId: string | undefined
  let validRecords = 0
  let totalTokens = 0
  let latestCumulativeTokens: number | undefined
  let maxTurn = 0
  const turnSet = new Set<number>()
  const entriesByTurn = new Map<number, Array<CatalogFtsTurnEntry>>()
  let toolSeq = 0
  let replySeq = 0
  let compactSeq = 0

  const pushEntry = (entry: CatalogFtsTurnEntry): void => {
    const bucket = entriesByTurn.get(entry.turnNumber) ?? []
    bucket.push(entry)
    entriesByTurn.set(entry.turnNumber, bucket)
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    const parsedOpt = Schema.decodeOption(ParsedTranscriptLineSchema)(trimmed)
    if (Option.isSome(parsedOpt)) {
      const rec = parsedOpt.value
      validRecords += 1
      const recTs = rec.type === "session_rename" ? (rec.ts ?? rec.timestamp) : rec.ts
      if (recTs) updatedAt = recTs

      if (rec.type === "session_start") {
        sessionId = rec.sessionId || fallbackId
        cwd = rec.cwd || ""
        provider = rec.provider || provider
        model = rec.model || model
        startedAt = rec.ts || startedAt
        if (rec.parentSessionId) {
          const cleanParent = rec.parentSessionId.trim()
          if (cleanParent.length > 0) parentSessionId = cleanParent
        }
        if (rec.tags && rec.tags.length > 0) {
          tags = normalizeSessionTags(rec.tags)
        }
      } else if (rec.type === "session_rename") {
        const cleaned = rec.name?.trim()
        sessionName = cleaned && cleaned.length > 0 ? cleaned : undefined
      } else if (rec.type === "session_tags") {
        tags = normalizeSessionTags(rec.tags)
      } else if (rec.type === "session_fork") {
        const cleanParent = rec.parentSessionId.trim()
        if (cleanParent.length > 0) parentSessionId = cleanParent
      } else if (rec.type === "user_prompt") {
        if (rawFirstPrompt.length === 0) {
          rawFirstPrompt = normalizePromptPreview(rec.prompt)
        }
        turnSet.add(rec.turn)
        if (rec.turn > maxTurn) maxTurn = rec.turn
        pushEntry({
          turnNumber: rec.turn,
          entryKind: "user",
          subKey: "prompt",
          userText: rec.prompt
        })
      } else if (rec.type === "tool_call") {
        if (rec.turn > maxTurn) maxTurn = rec.turn
        const toolText = [rec.name, rec.summary ?? "", rec.preview ?? ""]
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
          .join(" ")
        if (toolText.length > 0) {
          toolSeq += 1
          pushEntry({
            turnNumber: rec.turn,
            entryKind: "assistant",
            subKey: `tool_${toolSeq}`,
            assistantText: toolText
          })
        }
      } else if (rec.type === "assistant_turn") {
        if (rec.turn > maxTurn) maxTurn = rec.turn
        if (rec.cumulativeTokens !== undefined) {
          latestCumulativeTokens = rec.cumulativeTokens
        }
        if (rec.usage) {
          totalTokens += rec.usage.inputTokens + rec.usage.outputTokens
        }
        if (rec.text.trim().length > 0) {
          replySeq += 1
          pushEntry({
            turnNumber: rec.turn,
            entryKind: "assistant",
            subKey: `reply_${replySeq}`,
            assistantText: rec.text
          })
        }
      } else if (rec.type === "compaction") {
        const afterTurn = rec.afterTurn ?? maxTurn
        if (rec.summary.trim().length > 0) {
          compactSeq += 1
          pushEntry({
            turnNumber: afterTurn,
            entryKind: "compaction",
            subKey: `compact_${compactSeq}`,
            summaryText: rec.summary
          })
        }
      } else if (rec.type === "rewind") {
        if (rec.mode !== "code-only") {
          for (const turnKey of [...entriesByTurn.keys()]) {
            if (turnKey > rec.targetTurn) entriesByTurn.delete(turnKey)
          }
          for (const turnKey of [...turnSet]) {
            if (turnKey > rec.targetTurn) turnSet.delete(turnKey)
          }
          maxTurn = Math.min(maxTurn, rec.targetTurn)
          if (rec.targetTurn <= 0) rawFirstPrompt = ""
        }
      }
      continue
    }

    // Fallback summary decode if a line had non-standard tool metadata
    const summaryOpt = Schema.decodeOption(SummaryLineSchema)(trimmed)
    if (Option.isSome(summaryOpt)) {
      validRecords += 1
      const srec = summaryOpt.value
      if (srec.type === "session_start") {
        sessionId = srec.sessionId || fallbackId
        cwd = srec.cwd || ""
        provider = srec.provider || provider
        model = srec.model || model
        startedAt = srec.ts || startedAt
      } else if (srec.type === "user_prompt") {
        if (rawFirstPrompt.length === 0) rawFirstPrompt = normalizePromptPreview(srec.prompt)
        turnSet.add(srec.turn)
        if (srec.turn > maxTurn) maxTurn = srec.turn
        pushEntry({
          turnNumber: srec.turn,
          entryKind: "user",
          subKey: "prompt",
          userText: srec.prompt
        })
      }
    }
  }

  if (validRecords === 0) return undefined

  const mtimeIso = new Date(stat.mtimeMs).toISOString()
  const finalStartedAt = startedAt || updatedAt || mtimeIso
  const finalUpdatedAt = updatedAt || finalStartedAt || mtimeIso
  const isLargeFile = stat.size > MAX_FTS_BACKFILL_FILE_BYTES
  const turns = isLargeFile ? Math.max(turnSet.size, maxTurn) : turnSet.size
  const finalTokens = latestCumulativeTokens !== undefined ? latestCumulativeTokens : totalTokens
  const turnEntries: Array<CatalogFtsTurnEntry> = []
  for (const [, list] of [...entriesByTurn.entries()].sort((a, b) => a[0] - b[0])) {
    turnEntries.push(...list)
  }

  return {
    sessionId: makeSessionId(sessionId.trim().length > 0 ? sessionId : "psionic-session"),
    filePath,
    cwd,
    provider,
    model,
    startedAt: finalStartedAt,
    updatedAt: finalUpdatedAt,
    sortTsMs: stat.mtimeMs,
    turns,
    firstPrompt: redactCatalogSecrets(rawFirstPrompt),
    sessionName: sessionName ? redactCatalogSecrets(sessionName) : null,
    tags,
    totalTokens: finalTokens,
    parentSessionId: parentSessionId ?? null,
    fileMtimeMs: stat.mtimeMs,
    fileSizeBytes: stat.size,
    ftsIndexed: true,
    replaceTurnEntries: true,
    turnEntries
  }
}

function noteDualProjectedFileInSyncState(
  sessionsDir: string,
  filePath: string,
  mtimeMs: number,
  size: number
): void {
  const dirKey = path.resolve(sessionsDir)
  const state = dirCatalogSyncStates.get(dirKey)
  if (!state) return
  const resolvedFile = path.resolve(filePath)
  const hadFile = state.fileStamps.has(resolvedFile)
  state.fileStamps.set(resolvedFile, { mtimeMs, size, ftsIndexed: true })
  if (!hadFile) {
    state.knownFiles.push(resolvedFile)
  }
  try {
    state.dirMtimeMs = fs.statSync(dirKey).mtimeMs
    const dbStat = fs.statSync(resolveSessionCatalogDbPath(dirKey))
    state.dbIno = dbStat.ino
    state.dbDev = dbStat.dev
  } catch {
    // ignore
  }
}

function foldStartBatchToCatalogInput(
  filePath: string,
  sessionId: SessionId,
  stat: fs.Stats,
  records: ReadonlyArray<TranscriptRecord>
): UpsertCatalogSessionInput {
  let cwd = ""
  let provider = "unknown"
  let model = "unknown"
  let startedAt = new Date(stat.mtimeMs).toISOString()
  let updatedAt = startedAt
  let rawFirstPrompt = ""
  let sessionName: string | null = null
  let tags: ReadonlyArray<string> = []
  let parentSessionId: string | null = null
  let totalTokens = 0
  let latestCumulative: number | undefined
  const turnSet = new Set<number>()
  const entriesByTurn = new Map<number, Array<CatalogFtsTurnEntry>>()
  let seq = 0

  const pushEntry = (entry: CatalogFtsTurnEntry): void => {
    const bucket = entriesByTurn.get(entry.turnNumber) ?? []
    bucket.push(entry)
    entriesByTurn.set(entry.turnNumber, bucket)
  }

  for (const rec of records) {
    if (rec.ts) updatedAt = rec.ts
    if (rec.type === "session_start") {
      cwd = rec.cwd
      provider = rec.provider
      model = rec.model
      startedAt = rec.ts
      if (rec.parentSessionId) {
        const cleanParent = rec.parentSessionId.trim()
        if (cleanParent.length > 0) parentSessionId = cleanParent
      }
      if (rec.tags && rec.tags.length > 0) {
        tags = normalizeSessionTags(rec.tags)
      }
    } else if (rec.type === "user_prompt") {
      if (rawFirstPrompt.length === 0) {
        rawFirstPrompt = normalizePromptPreview(rec.prompt)
      }
      turnSet.add(rec.turn)
      pushEntry({
        turnNumber: rec.turn,
        entryKind: "user",
        subKey: "prompt",
        userText: rec.prompt
      })
    } else if (rec.type === "tool_call") {
      const toolText = [rec.name, rec.summary, rec.preview]
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .join(" ")
      if (toolText.length > 0) {
        seq += 1
        pushEntry({
          turnNumber: rec.turn,
          entryKind: "assistant",
          subKey: `tool_${rec.round}_${seq}`,
          assistantText: toolText
        })
      }
    } else if (rec.type === "assistant_turn") {
      if (rec.cumulativeTokens !== undefined) {
        latestCumulative = rec.cumulativeTokens
      }
      if (rec.usage) {
        totalTokens += rec.usage.inputTokens + rec.usage.outputTokens
      }
      if (rec.text.trim().length > 0) {
        seq += 1
        pushEntry({
          turnNumber: rec.turn,
          entryKind: "assistant",
          subKey: `reply_${rec.rounds}_${seq}`,
          assistantText: rec.text
        })
      }
    } else if (rec.type === "compaction") {
      const afterTurn = rec.afterTurn ?? 0
      if (rec.summary.trim().length > 0) {
        seq += 1
        pushEntry({
          turnNumber: afterTurn,
          entryKind: "compaction",
          subKey: `compact_${seq}`,
          summaryText: rec.summary
        })
      }
    } else if (rec.type === "rewind") {
      if (rec.mode !== "code-only") {
        for (const k of [...entriesByTurn.keys()]) {
          if (k > rec.targetTurn) entriesByTurn.delete(k)
        }
        for (const k of [...turnSet]) {
          if (k > rec.targetTurn) turnSet.delete(k)
        }
        if (rec.targetTurn <= 0) rawFirstPrompt = ""
      }
    } else if (rec.type === "session_rename") {
      const cleaned = rec.name?.trim()
      sessionName = cleaned && cleaned.length > 0 ? cleaned : null
    } else if (rec.type === "session_tags") {
      tags = normalizeSessionTags(rec.tags)
    } else if (rec.type === "session_fork") {
      const cleanParent = rec.parentSessionId.trim()
      if (cleanParent.length > 0) parentSessionId = cleanParent
    }
  }

  const turnEntries: Array<CatalogFtsTurnEntry> = []
  for (const [, list] of [...entriesByTurn.entries()].sort((a, b) => a[0] - b[0])) {
    turnEntries.push(...list)
  }

  return {
    sessionId,
    filePath,
    cwd,
    provider,
    model,
    startedAt,
    updatedAt,
    sortTsMs: stat.mtimeMs,
    turns: turnSet.size,
    firstPrompt: redactCatalogSecrets(rawFirstPrompt),
    sessionName,
    tags,
    totalTokens: latestCumulative !== undefined ? latestCumulative : totalTokens,
    parentSessionId,
    fileMtimeMs: stat.mtimeMs,
    fileSizeBytes: stat.size,
    ftsIndexed: true,
    replaceTurnEntries: true,
    turnEntries
  }
}

function projectFlushedRecordsToCatalog(
  sessionsDir: string,
  filePath: string,
  sessionId: SessionId,
  records: ReadonlyArray<TranscriptRecord>
): void {
  if (records.length === 0) return
  const stat = fs.statSync(filePath)
  const dbPath = resolveSessionCatalogDbPath(sessionsDir)

  runSyncWithSessionCatalog(dbPath, (catalog) =>
    Effect.gen(function* () {
      if (records[0]?.type === "session_start") {
        const folded = foldStartBatchToCatalogInput(filePath, sessionId, stat, records)
        yield* catalog.upsertSession(folded)
        return
      }

      const existingOpt = yield* catalog.getSession(sessionId)
      if (Option.isNone(existingOpt)) {
        const extracted = readCatalogSessionWithFts(filePath, stat)
        if (extracted) {
          yield* catalog.upsertSession(extracted)
        }
        return
      }

      let knownMaxTurn = existingOpt.value.turns
      let pendingEntries: Array<CatalogFtsTurnEntry> = []
      let pendingNewTurns = new Set<number>()
      let pendingMaxTurn = knownMaxTurn
      let pendingFirstPrompt: string | undefined
      let pendingCumulativeTokens: number | undefined
      let pendingTokensDelta = 0
      let pendingUpdatedAt = existingOpt.value.updatedAt
      let seq = 0

      const flushPendingTurnBatch = Effect.fnUntraced(function* () {
        if (
          pendingEntries.length === 0 &&
          pendingNewTurns.size === 0 &&
          pendingTokensDelta === 0 &&
          pendingCumulativeTokens === undefined
        ) {
          return
        }
        const entriesToWrite = pendingEntries
        const turnsDelta = pendingNewTurns.size
        const maxTurnNumber = pendingMaxTurn
        const firstCandidate = pendingFirstPrompt
        const totalTokens = pendingCumulativeTokens
        const tokensDelta = pendingTokensDelta
        const updatedAt = pendingUpdatedAt

        pendingEntries = []
        pendingNewTurns = new Set<number>()
        pendingFirstPrompt = undefined
        pendingCumulativeTokens = undefined
        pendingTokensDelta = 0

        yield* catalog.appendTurnEntries({
          sessionId,
          filePath,
          updatedAt,
          sortTsMs: stat.mtimeMs,
          turnsDelta,
          maxTurnNumber,
          ...(firstCandidate !== undefined ? { firstPromptCandidate: firstCandidate } : {}),
          ...(totalTokens !== undefined ? { totalTokens } : { tokensDelta }),
          fileMtimeMs: stat.mtimeMs,
          fileSizeBytes: stat.size,
          entries: entriesToWrite
        })
        knownMaxTurn = Math.max(knownMaxTurn + turnsDelta, maxTurnNumber)
      })

      for (const rec of records) {
        if (rec.ts) pendingUpdatedAt = rec.ts
        if (rec.type === "user_prompt") {
          if (pendingFirstPrompt === undefined) {
            pendingFirstPrompt = normalizePromptPreview(rec.prompt)
          }
          if (rec.turn > knownMaxTurn) {
            pendingNewTurns.add(rec.turn)
          }
          if (rec.turn > pendingMaxTurn) pendingMaxTurn = rec.turn
          pendingEntries.push({
            turnNumber: rec.turn,
            entryKind: "user",
            subKey: "prompt",
            userText: rec.prompt
          })
        } else if (rec.type === "tool_call") {
          if (rec.turn > pendingMaxTurn) pendingMaxTurn = rec.turn
          const toolText = [rec.name, rec.summary, rec.preview]
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
            .join(" ")
          if (toolText.length > 0) {
            seq += 1
            pendingEntries.push({
              turnNumber: rec.turn,
              entryKind: "assistant",
              subKey: `tool_${rec.round}_${rec.id}_${seq}`,
              assistantText: toolText
            })
          }
        } else if (rec.type === "assistant_turn") {
          if (rec.turn > pendingMaxTurn) pendingMaxTurn = rec.turn
          if (rec.cumulativeTokens !== undefined) {
            pendingCumulativeTokens = rec.cumulativeTokens
          } else if (rec.usage) {
            pendingTokensDelta += rec.usage.inputTokens + rec.usage.outputTokens
          }
          if (rec.text.trim().length > 0) {
            seq += 1
            pendingEntries.push({
              turnNumber: rec.turn,
              entryKind: "assistant",
              subKey: `reply_${rec.rounds}_${seq}`,
              assistantText: rec.text
            })
          }
        } else if (rec.type === "compaction") {
          const afterTurn = rec.afterTurn ?? pendingMaxTurn
          if (rec.summary.trim().length > 0) {
            seq += 1
            pendingEntries.push({
              turnNumber: afterTurn,
              entryKind: "compaction",
              subKey: `compact_${rec.uuid ?? seq}`,
              summaryText: rec.summary
            })
          }
        } else if (rec.type === "rewind") {
          yield* flushPendingTurnBatch()
          yield* catalog.rewindSession({
            sessionId,
            targetTurn: rec.targetTurn,
            mode: rec.mode,
            updatedAt: rec.ts,
            sortTsMs: stat.mtimeMs,
            fileMtimeMs: stat.mtimeMs,
            fileSizeBytes: stat.size
          })
          if (rec.mode !== "code-only") {
            knownMaxTurn = Math.min(knownMaxTurn, rec.targetTurn)
            pendingMaxTurn = knownMaxTurn
          }
        } else if (rec.type === "session_rename") {
          yield* flushPendingTurnBatch()
          yield* catalog.renameSession({
            sessionId,
            sessionName: rec.name,
            updatedAt: rec.ts,
            sortTsMs: stat.mtimeMs,
            fileMtimeMs: stat.mtimeMs,
            fileSizeBytes: stat.size
          })
        } else if (rec.type === "session_tags") {
          yield* flushPendingTurnBatch()
          yield* catalog.setSessionTags({
            sessionId,
            tags: rec.tags,
            updatedAt: rec.ts,
            sortTsMs: stat.mtimeMs,
            fileMtimeMs: stat.mtimeMs,
            fileSizeBytes: stat.size
          })
        } else if (rec.type === "session_fork") {
          yield* flushPendingTurnBatch()
          yield* catalog.recordFork({
            sessionId,
            parentSessionId: rec.parentSessionId
          })
        }
      }

      yield* flushPendingTurnBatch()
    })
  )

  noteDualProjectedFileInSyncState(sessionsDir, filePath, stat.mtimeMs, stat.size)
}

function reconcileSessionsDirectoryWithCatalog(
  sessionsDir: string,
  catalog: SessionCatalogServiceShape,
  options: {
    readonly cwdFilter?: string | undefined
    readonly requireFts: boolean
    readonly maxFiles: number
    readonly minMatchingTarget?: number | undefined
  }
): {
  readonly indexed: number
  readonly removed: number
  readonly remaining: number
} {
  const dirKey = path.resolve(sessionsDir)
  const dbPath = resolveSessionCatalogDbPath(dirKey)
  let dbStat: fs.Stats | undefined
  try {
    dbStat = fs.statSync(dbPath)
  } catch {
    // ignore
  }
  const dirStat = fs.statSync(dirKey)

  let state = dirCatalogSyncStates.get(dirKey)
  if (
    state &&
    dbStat &&
    (state.dbIno !== dbStat.ino || state.dbDev !== dbStat.dev)
  ) {
    state = undefined
    dirCatalogSyncStates.delete(dirKey)
  }

  // Fast steady-state path: directory mtime unchanged and no pending backfill chunks.
  if (
    state &&
    state.dirMtimeMs === dirStat.mtimeMs &&
    !state.pendingMetadataBackfill &&
    (!options.requireFts || !state.pendingFtsBackfill)
  ) {
    const totalKnown = state.knownFiles.length
    if (totalKnown === 0) {
      return { indexed: 0, removed: 0, remaining: 0 }
    }
    const probeCount =
      totalKnown <= WARM_ROLLING_STAT_BUDGET * 2 ? totalKnown : WARM_ROLLING_STAT_BUDGET
    const changedFiles: Array<{ readonly filePath: string; readonly stat: fs.Stats }> = []
    const vanishedPaths: Array<string> = []

    for (let i = 0; i < probeCount; i += 1) {
      const idx = (state.rollingCursor + i) % totalKnown
      const candidatePath = state.knownFiles[idx]!
      const prevStamp = state.fileStamps.get(candidatePath)
      try {
        const st = fs.statSync(candidatePath)
        if (!st.isFile() || st.size <= 0) {
          vanishedPaths.push(candidatePath)
          continue
        }
        if (
          !prevStamp ||
          prevStamp.mtimeMs !== st.mtimeMs ||
          prevStamp.size !== st.size ||
          (options.requireFts && !prevStamp.ftsIndexed)
        ) {
          changedFiles.push({ filePath: candidatePath, stat: st })
        }
      } catch {
        vanishedPaths.push(candidatePath)
      }
    }
    state.rollingCursor = (state.rollingCursor + probeCount) % Math.max(1, totalKnown)

    if (changedFiles.length === 0 && vanishedPaths.length === 0) {
      return { indexed: 0, removed: 0, remaining: 0 }
    }

    let removed = 0
    if (vanishedPaths.length > 0) {
      removed = Effect.runSync(catalog.removeSessionsByPaths(vanishedPaths))
      for (const vp of vanishedPaths) {
        state.fileStamps.delete(vp)
      }
      state.knownFiles = [...state.fileStamps.keys()]
    }

    let indexed = 0
    if (changedFiles.length > 0) {
      const batch: Array<UpsertCatalogSessionInput> = []
      for (const item of changedFiles) {
        if (options.requireFts) {
          const parsed = readCatalogSessionWithFts(item.filePath, item.stat)
          if (parsed) {
            batch.push(parsed)
            state.fileStamps.set(item.filePath, {
              mtimeMs: item.stat.mtimeMs,
              size: item.stat.size,
              ftsIndexed: true
            })
          }
        } else {
          const res = readCatalogMetadataFast(item.filePath, item.stat, options.cwdFilter)
          if (res.status === "ok") {
            batch.push(res.catalogInput)
            state.fileStamps.set(item.filePath, {
              mtimeMs: item.stat.mtimeMs,
              size: item.stat.size,
              ftsIndexed: false
            })
          } else if (res.status === "skipped-cwd") {
            state.pendingMetadataBackfill = true
            state.pendingFtsBackfill = true
          }
        }
      }
      if (batch.length > 0) {
        indexed = Effect.runSync(catalog.upsertBatch(batch))
      }
    }
    try {
      state.dirMtimeMs = fs.statSync(dirKey).mtimeMs
    } catch {
      // ignore
    }
    return { indexed, removed, remaining: 0 }
  }

  // Full directory scan + bounded incremental backfill
  const names = fs
    .readdirSync(dirKey)
    .filter((name) => isSessionTranscriptJsonlFile(name))
  const dbStates: ReadonlyMap<string, CatalogFileState> = Effect.runSync(catalog.getFileStates())
  const presentPaths = new Set<string>()
  const dirtyCandidates: Array<{
    readonly name: string
    readonly filePath: string
    readonly stat: fs.Stats
    readonly prevFtsIndexed: boolean
  }> = []
  const nextStamps = new Map<string, SyncedFileStamp>()

  for (const name of names) {
    const filePath = path.resolve(dirKey, name)
    try {
      const st = fs.statSync(filePath)
      if (!st.isFile() || st.size <= 0) continue
      presentPaths.add(filePath)
      const dbEntry = dbStates.get(filePath)
      const upToDateMeta =
        dbEntry !== undefined &&
        dbEntry.fileMtimeMs === st.mtimeMs &&
        dbEntry.fileSizeBytes === st.size
      const upToDate = upToDateMeta && (!options.requireFts || dbEntry.ftsIndexed)

      if (upToDate && dbEntry !== undefined) {
        nextStamps.set(filePath, {
          mtimeMs: st.mtimeMs,
          size: st.size,
          ftsIndexed: dbEntry.ftsIndexed
        })
      } else {
        dirtyCandidates.push({
          name,
          filePath,
          stat: st,
          prevFtsIndexed: upToDateMeta && dbEntry?.ftsIndexed === true
        })
      }
    } catch {
      // Skip vanished or unreadable files
    }
  }

  const vanishedFromDisk: Array<string> = []
  for (const existingPath of dbStates.keys()) {
    if (!presentPaths.has(existingPath)) {
      vanishedFromDisk.push(existingPath)
    }
  }
  let removed = 0
  if (vanishedFromDisk.length > 0) {
    removed = Effect.runSync(catalog.removeSessionsByPaths(vanishedFromDisk))
  }

  dirtyCandidates.sort(
    (a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.name.localeCompare(a.name)
  )

  const chunkSize = options.requireFts ? FTS_BACKFILL_CHUNK_LIMIT : METADATA_BACKFILL_CHUNK_LIMIT
  let processedCandidates = 0
  let indexedCount = 0
  let matchingCwdCount = 0
  let skippedAnyByCwd = false

  if (options.cwdFilter !== undefined) {
    for (const [, entry] of dbStates) {
      if (presentPaths.has(entry.filePath) && entry.cwd === options.cwdFilter) {
        matchingCwdCount += 1
      }
    }
  }

  while (processedCandidates < dirtyCandidates.length) {
    const reachedFileBudget = processedCandidates >= options.maxFiles
    const satisfiedTarget =
      options.minMatchingTarget === undefined || matchingCwdCount >= options.minMatchingTarget
    if (reachedFileBudget && satisfiedTarget) {
      break
    }

    const slice = dirtyCandidates.slice(processedCandidates, processedCandidates + chunkSize)
    processedCandidates += slice.length
    const batchInputs: Array<UpsertCatalogSessionInput> = []

    for (const cand of slice) {
      if (options.requireFts) {
        const parsed = readCatalogSessionWithFts(cand.filePath, cand.stat)
        if (!parsed) continue
        batchInputs.push(parsed)
        nextStamps.set(cand.filePath, {
          mtimeMs: cand.stat.mtimeMs,
          size: cand.stat.size,
          ftsIndexed: true
        })
        if (options.cwdFilter !== undefined && parsed.cwd === options.cwdFilter) {
          matchingCwdCount += 1
        }
      } else {
        const res = readCatalogMetadataFast(cand.filePath, cand.stat, options.cwdFilter)
        if (res.status === "skipped-cwd") {
          skippedAnyByCwd = true
          continue
        }
        if (res.status !== "ok") continue
        batchInputs.push(res.catalogInput)
        nextStamps.set(cand.filePath, {
          mtimeMs: cand.stat.mtimeMs,
          size: cand.stat.size,
          ftsIndexed: cand.prevFtsIndexed
        })
        if (options.cwdFilter !== undefined && res.catalogInput.cwd === options.cwdFilter) {
          matchingCwdCount += 1
        }
      }
    }

    if (batchInputs.length > 0) {
      indexedCount += Effect.runSync(catalog.upsertBatch(batchInputs))
    }
  }

  const remaining = Math.max(0, dirtyCandidates.length - processedCandidates) + (skippedAnyByCwd ? 1 : 0)
  const anyMissingFts = [...nextStamps.values()].some((s) => !s.ftsIndexed)
  let refreshedDbIno = dbStat?.ino ?? 0
  let refreshedDbDev = dbStat?.dev ?? 0
  let refreshedDirMtime = dirStat.mtimeMs
  try {
    refreshedDirMtime = fs.statSync(dirKey).mtimeMs
    const latestDbStat = fs.statSync(dbPath)
    refreshedDbIno = latestDbStat.ino
    refreshedDbDev = latestDbStat.dev
  } catch {
    // ignore
  }

  dirCatalogSyncStates.set(dirKey, {
    dbIno: refreshedDbIno,
    dbDev: refreshedDbDev,
    dirMtimeMs: refreshedDirMtime,
    fileStamps: nextStamps,
    knownFiles: [...presentPaths],
    pendingMetadataBackfill: remaining > 0,
    pendingFtsBackfill: remaining > 0 || anyMissingFts,
    rollingCursor: 0
  })

  return { indexed: indexedCount, removed, remaining }
}

export function backfillSavedSessionsCatalog(
  options: {
    readonly homeDir?: string | undefined
    readonly sessionsDir?: string | undefined
    readonly maxFiles?: number | undefined
    readonly includeFts?: boolean | undefined
  } = {}
): {
  readonly indexed: number
  readonly removed: number
  readonly remaining: number
  readonly elapsedMs: number
} {
  const started = performance.now()
  const dir = options.sessionsDir ? path.resolve(options.sessionsDir) : resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) {
    return { indexed: 0, removed: 0, remaining: 0, elapsedMs: performance.now() - started }
  }
  const dbPath = resolveSessionCatalogDbPath(dir)
  const res = runSyncWithSessionCatalog(dbPath, (catalog) =>
    Effect.suspend(() => {
      const reconciled = reconcileSessionsDirectoryWithCatalog(dir, catalog, {
        requireFts: options.includeFts !== false,
        maxFiles: options.maxFiles ?? Number.MAX_SAFE_INTEGER
      })
      return Effect.flatMap(catalog.listSessions({ limit: 1 }), () =>
        options.includeFts !== false
          ? Effect.map(catalog.searchSessions({ query: "warmup", limit: 1 }), () => reconciled)
          : Effect.succeed(reconciled)
      )
    })
  )
  // Pre-warm steady-state fast-path entrypoints after bulk backfill so JSC baseline->DFG
  // compilation (both cwd-filtered and unfiltered SQL/row-decode paths) completes upfront.
  for (let w = 0; w < 10; w += 1) {
    const sample = listSavedSessions({ sessionsDir: dir, limit: 20 })
    const sampleCwd = sample[0]?.cwd ?? ""
    listSavedSessions({ sessionsDir: dir, cwd: sampleCwd, limit: 20 })
    if (options.includeFts !== false) {
      const sampleWord = sample[0]?.firstPrompt.split(/\s+/)[0] ?? "session"
      searchSavedSessions(sampleWord, { sessionsDir: dir, limit: 20 })
    }
  }
  return {
    ...res,
    elapsedMs: performance.now() - started
  }
}

function directoryHasAnyJsonlOrCatalog(dir: string): boolean {
  const dbPath = resolveSessionCatalogDbPath(dir)
  if (fs.existsSync(dbPath)) return true
  const entries = fs.readdirSync(dir)
  return entries.some((name) => isSessionTranscriptJsonlFile(name))
}

function listSavedSessionsJsonlFallback(
  dir: string,
  options: {
    readonly cwd?: string | undefined
    readonly limit?: number | undefined
    readonly includeEmpty?: boolean | undefined
    readonly tag?: string | undefined
    readonly parentSessionId?: string | undefined
  }
): ReadonlyArray<SavedSessionSummary> {
  let names: Array<string>
  try {
    names = fs.readdirSync(dir).filter((name) => isSessionTranscriptJsonlFile(name))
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
  const normalizedTag = options.tag ? normalizeSessionTag(options.tag) : ""
  const parentFilter = options.parentSessionId?.trim() ?? ""

  for (const candidate of candidates) {
    const summary = readSessionSummaryFast(candidate.filePath, candidate.stat, options.cwd)
    if (!summary) continue
    if (options.includeEmpty !== true && summary.turns === 0 && !summary.sessionName) continue
    if (options.cwd && summary.cwd !== options.cwd) continue
    if (normalizedTag.length > 0 && !(summary.tags ?? []).includes(normalizedTag)) continue
    if (parentFilter.length > 0 && summary.parentSessionId !== parentFilter) continue
    results.push(summary)
    if (results.length >= maxItems) break
  }

  return results
}

export function listSavedSessions(
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly sessionsDir?: string | undefined
    readonly limit?: number | undefined
    readonly includeEmpty?: boolean | undefined
    readonly tag?: string | undefined
    readonly parentSessionId?: string | undefined
    readonly disableSqlite?: boolean | undefined
  } = {}
): ReadonlyArray<SavedSessionSummary> {
  const dir = options.sessionsDir ? path.resolve(options.sessionsDir) : resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) return []

  if (options.disableSqlite === true) {
    return listSavedSessionsJsonlFallback(dir, options)
  }

  try {
    if (!directoryHasAnyJsonlOrCatalog(dir)) return []
    const maxItems = options.limit ?? 20
    const dbPath = resolveSessionCatalogDbPath(dir)
    if (fs.existsSync(dbPath) && !fs.statSync(dbPath).isFile()) {
      return listSavedSessionsJsonlFallback(dir, options)
    }
    const rows = runSyncWithSessionCatalog(dbPath, (catalog) =>
      Effect.suspend(() => {
        reconcileSessionsDirectoryWithCatalog(dir, catalog, {
          cwdFilter: options.cwd,
          requireFts: false,
          maxFiles: Math.max(METADATA_BACKFILL_CHUNK_LIMIT * 2, maxItems * 2),
          minMatchingTarget: maxItems
        })
        return catalog.listSessions({
          cwd: options.cwd,
          limit: maxItems,
          includeEmpty: options.includeEmpty,
          tag: options.tag,
          parentSessionId: options.parentSessionId
        })
      })
    )
    return rows.map(catalogRecordToSavedSessionSummary)
  } catch {
    return listSavedSessionsJsonlFallback(dir, options)
  }
}

function searchSavedSessionsJsonlFallback(
  dir: string,
  query: string,
  options: SearchSavedSessionsOptions
): ReadonlyArray<SavedSessionSearchHit> {
  const parsedQuery = parseCatalogSearchQuery(query)
  const explicitTag = options.tag ? normalizeSessionTag(options.tag) : ""
  const requiredTags = normalizeSessionTags([
    ...parsedQuery.requiredTags,
    ...(explicitTag.length > 0 ? [explicitTag] : [])
  ])
  const terms = query
    .replace(/(?:^|\s)(?:tag:|#)[A-Za-z0-9._/-]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length > 0 && t !== "and" && t !== "or" && t !== "not")

  if (terms.length === 0 && requiredTags.length === 0) return []

  let names: Array<string>
  try {
    names = fs.readdirSync(dir).filter((name) => isSessionTranscriptJsonlFile(name))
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
      if (stat.isFile() && stat.size > 0) {
        candidates.push({ name, filePath, stat })
      }
    } catch {
      // ignore
    }
  }
  candidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.name.localeCompare(a.name))

  const limit = Math.max(1, options.limit ?? 20)
  const hits: Array<SavedSessionSearchHit> = []

  for (const cand of candidates) {
    const extracted = readCatalogSessionWithFts(cand.filePath, cand.stat)
    if (!extracted) continue
    if (options.cwd !== undefined && extracted.cwd !== options.cwd) continue
    const sessionTags = extracted.tags ?? []
    if (requiredTags.length > 0 && !requiredTags.every((t) => sessionTags.includes(t))) continue

    const summary: SavedSessionSummary = {
      sessionId: makeSessionId(extracted.sessionId),
      filePath: extracted.filePath,
      cwd: extracted.cwd,
      provider: extracted.provider,
      model: extracted.model,
      startedAt: extracted.startedAt,
      updatedAt: extracted.updatedAt,
      turns: extracted.turns,
      firstPrompt: extracted.sessionName ?? extracted.firstPrompt,
      totalTokens: extracted.totalTokens,
      ...(extracted.sessionName ? { name: extracted.sessionName, sessionName: extracted.sessionName } : {}),
      ...(sessionTags.length > 0 ? { tags: sessionTags } : {}),
      ...(extracted.parentSessionId
        ? { parentSessionId: makeSessionId(extracted.parentSessionId) }
        : {})
    }

    if (terms.length === 0) {
      hits.push({
        session: summary,
        rank: 0,
        matchedTurn: 0,
        matchedKind: "meta",
        preview: sessionTags.map((t) => `#${t}`).join(" ")
      })
      if (hits.length >= limit) break
      continue
    }

    const metaText = `${extracted.sessionName ?? ""} ${extracted.firstPrompt} ${sessionTags.join(" ")}`.toLowerCase()
    if (terms.every((t) => metaText.includes(t))) {
      hits.push({
        session: summary,
        rank: -10,
        matchedTurn: 0,
        matchedKind: "meta",
        preview: (extracted.sessionName ?? extracted.firstPrompt).slice(0, 180)
      })
      if (hits.length >= limit) break
      continue
    }

    let matchedEntry: CatalogFtsTurnEntry | undefined
    for (const entry of extracted.turnEntries ?? []) {
      const hay = redactCatalogSecrets(
        `${entry.userText ?? ""} ${entry.assistantText ?? ""} ${entry.summaryText ?? ""}`
      ).toLowerCase()
      if (terms.every((t) => hay.includes(t))) {
        matchedEntry = entry
        break
      }
    }
    if (matchedEntry) {
      const rawPreview = redactCatalogSecrets(
        matchedEntry.userText ?? matchedEntry.assistantText ?? matchedEntry.summaryText ?? ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 180)
      hits.push({
        session: summary,
        rank: -1,
        matchedTurn: matchedEntry.turnNumber,
        matchedKind: matchedEntry.entryKind,
        preview: rawPreview
      })
      if (hits.length >= limit) break
    }
  }

  return hits
}

export function searchSavedSessions(
  query: string,
  options: SearchSavedSessionsOptions = {}
): ReadonlyArray<SavedSessionSearchHit> {
  if (!query || query.trim().length === 0) return []
  const dir = options.sessionsDir ? path.resolve(options.sessionsDir) : resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) return []

  if (options.disableSqlite === true) {
    return searchSavedSessionsJsonlFallback(dir, query, options)
  }

  try {
    if (!directoryHasAnyJsonlOrCatalog(dir)) return []
    const maxItems = options.limit ?? 20
    const dbPath = resolveSessionCatalogDbPath(dir)
    if (fs.existsSync(dbPath) && !fs.statSync(dbPath).isFile()) {
      return searchSavedSessionsJsonlFallback(dir, query, options)
    }
    const searchRes = runSyncWithSessionCatalog(dbPath, (catalog) =>
      Effect.suspend(() => {
        reconcileSessionsDirectoryWithCatalog(dir, catalog, {
          cwdFilter: options.cwd,
          requireFts: true,
          maxFiles:
            options.backfillAll === true
              ? Number.MAX_SAFE_INTEGER
              : DEFAULT_FTS_BACKFILL_MAX_FILES_PER_CALL
        })
        return catalog.searchSessions({
          query,
          cwd: options.cwd,
          limit: maxItems,
          tag: options.tag
        })
      })
    )
    return searchRes.hits.map((hit) => ({
      session: catalogRecordToSavedSessionSummary(hit.session),
      rank: hit.rank,
      matchedTurn: hit.matchedTurn,
      matchedKind: hit.matchedKind,
      preview: hit.preview
    }))
  } catch {
    return searchSavedSessionsJsonlFallback(dir, query, options)
  }
}

export function loadSavedSession(
  selector: string | undefined,
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly sessionsDir?: string | undefined
  } = {}
): LoadedSession | undefined {
  const trimmed = selector?.trim() ?? ""
  const cwdSessions = listSavedSessions({
    cwd: options.cwd,
    homeDir: options.homeDir,
    sessionsDir: options.sessionsDir,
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
    ...listSavedSessions({
      cwd: options.cwd,
      homeDir: options.homeDir,
      sessionsDir: options.sessionsDir,
      includeEmpty: true,
      limit: 80
    }),
    ...listSavedSessions({
      homeDir: options.homeDir,
      sessionsDir: options.sessionsDir,
      includeEmpty: true,
      limit: 80
    })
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
