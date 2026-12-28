import fs from "node:fs"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  normalizeSessionTags,
  redactCatalogSecrets,
  resolveSessionCatalogDbPath,
  type CatalogFtsTurnEntry,
  type CatalogSessionRecord,
  type UpsertCatalogSessionInput
} from "../sqlite/index.ts"
import { type CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import { makeSessionId, makeToolCallId, type SessionId } from "../contracts.ts"
import { repairToolPairInvariants } from "../compaction/index.ts"
import {
  CONTEXT_NOTES_OPEN_TAG,
  ContextNotesStore,
  MAX_CONTEXT_NOTES_BYTES,
  capContextNotesUtf8
} from "../context/contextNotes.ts"
import { ChatToolCall, ChatTurnMetrics, type ChatMessage } from "../providers/index.ts"
import {
  extractPersistedToolDiffMetadata,
  PersistedTodoWriteArgsSchema,
  type LoadedSession,
  type PersistedTodoItem,
  type CompactionBoundaryMarker,
  type PersistedWatchdogIntervention,
  type PersistedTtsrTrigger,
  type RestoredToolCall,
  type RestoredSessionTurn,
  type SavedSessionSummary,
  type TranscriptRecord
} from "./transcriptTypesAndDiff.ts"
import {
  parseJsonlRecords,
  normalizePromptPreview,
  readFdChunk,
  sliceAfterFirstNewline,
  ParsedTranscriptLineSchema,
  SummaryLineSchema,
  type PendingToolRoundBuffer
} from "./transcriptJsonlCodec.ts"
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
    if (rec.type === "round_usage") {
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
          id: makeToolCallId(
            rec.id.trim().length > 0 ? rec.id : `call_${rec.turn}_${bucket.tools.length + 1}`
          ),
          name: rec.name,
          summary: rec.summary ?? "",
          ok: rec.ok ?? true,
          preview: rec.preview ?? "",
          durationMs: rec.durationMs ?? 0,
          ...(rec.arguments !== undefined ? { arguments: rec.arguments } : {}),
          ...(restoredDiff !== undefined ? { diff: restoredDiff } : {})
        })
      }
      if (
        !sawExplicitTodoSnapshot &&
        rec.name === "todowrite" &&
        (rec.ok ?? true) &&
        rec.arguments
      ) {
        const decodedTodos = Schema.decodeOption(PersistedTodoWriteArgsSchema)(
          rec.arguments.trim() || "{}"
        )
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
    const before =
      index === 0 && preFirstTurnCompactions.length > 0 ? preFirstTurnCompactions : undefined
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
  const brandedParentId = parentSessionId !== undefined ? makeSessionId(parentSessionId) : undefined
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
const MAX_FTS_BACKFILL_FILE_BYTES = 256 * 1024
const FTS_BACKFILL_HEAD_BYTES = 192 * 1024
const FTS_BACKFILL_TAIL_BYTES = 64 * 1024
export const METADATA_BACKFILL_CHUNK_LIMIT = 64
export const FTS_BACKFILL_CHUNK_LIMIT = 64
export const DEFAULT_FTS_BACKFILL_MAX_FILES_PER_CALL = 256
export const WARM_ROLLING_STAT_BUDGET = 16
export interface SyncedFileStamp {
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
export const dirCatalogSyncStates = new Map<string, DirCatalogSyncState>()
export function catalogRecordToSavedSessionSummary(rec: CatalogSessionRecord): SavedSessionSummary {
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
    ...(rec.sessionName !== undefined
      ? { name: rec.sessionName, sessionName: rec.sessionName }
      : {}),
    ...(rec.tags.length > 0 ? { tags: rec.tags } : {}),
    ...(rec.parentSessionId !== undefined
      ? { parentSessionId: makeSessionId(rec.parentSessionId) }
      : {})
  }
}
export function readCatalogSessionWithFts(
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
      } catch {}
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
export function noteDualProjectedFileInSyncState(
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
  } catch {}
}
export function foldStartBatchToCatalogInput(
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
