import fs from "node:fs"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  normalizeSessionTags,
  redactCatalogSecrets,
  type UpsertCatalogSessionInput
} from "../sqlite/index.ts"
import { CapabilityProvenanceItemSchema } from "@openagentsinc/shared/plugin-vnext.ts"
import { makeSessionId } from "../contracts.ts"
import { ChatToolCall, ChatTurnMetrics, ChatUsage } from "../providers/index.ts"
import {
  PersistedToolDiffMetadataSchema,
  CompactionTriggerSchema,
  PersistedTodoListSchema,
  TRANSCRIPT_SUMMARY_CHUNK_BYTES,
  type SavedSessionSummary
} from "./transcriptTypesAndDiff.ts"
export const ParsedTranscriptLineSchema = Schema.fromJsonString(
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
      action: Schema.Literals(["interrupt_and_retry", "inject_warning", "downgraded_to_approval"]),
      matchedPreview: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("round_usage"),
      uuid: Schema.optionalKey(Schema.String),
      parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      round: Schema.Number,
      model: Schema.optionalKey(Schema.String),
      provider: Schema.optionalKey(Schema.String),
      inputTokens: Schema.Number,
      cachedInputTokens: Schema.Number,
      outputTokens: Schema.Number,
      cacheHitPct: Schema.Number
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
export const SummaryLineSchema = Schema.fromJsonString(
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
      type: Schema.Literal("round_usage"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.optionalKey(Schema.Number),
      round: Schema.optionalKey(Schema.Number)
    }),
    Schema.Struct({
      type: Schema.Literal("turn_error"),
      uuid: Schema.optionalKey(Schema.String),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.optionalKey(Schema.Number)
    })
  ])
)
export function readFdChunk(fd: number, offset: number, length: number): string {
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
export function sliceAfterFirstNewline(text: string): string {
  const nl = text.indexOf("\n")
  return nl >= 0 ? text.slice(nl + 1) : ""
}
export function readTailResumeMetadata(filePath: string): {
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
      } catch {}
    }
  }
}
export function normalizePromptPreview(prompt: string): string {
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
export function readCatalogMetadataFast(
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
      } catch {}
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
export function readSessionSummaryFast(
  filePath: string,
  stat: fs.Stats,
  cwdFilter?: string
): SavedSessionSummary | undefined {
  const res = readCatalogMetadataFast(filePath, stat, cwdFilter)
  return res.status === "ok" ? res.summary : undefined
}
export function parseJsonlRecords(filePath: string): ReadonlyArray<ParsedTranscriptLine> {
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
export interface PendingToolRoundBuffer {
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
