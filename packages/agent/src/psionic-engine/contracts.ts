/**
 * Pure Effect v4 domain contracts, branded IDs, canonical message/event schemas,
 * and tool-pair / abort-commit invariants for `PsionicEngine` (`#14899`).
 *
 * Pure local core — zero cloud URLs, WorkOS, Convex, OTLP, or third-party provider literals.
 */
import * as Schema from "effect/Schema"

export const SessionId = Schema.NonEmptyString.pipe(Schema.brand("SessionId"))
export type SessionId = typeof SessionId.Type

export const TurnId = Schema.NonEmptyString.pipe(Schema.brand("TurnId"))
export type TurnId = typeof TurnId.Type

export const AgentId = Schema.NonEmptyString.pipe(Schema.brand("AgentId"))
export type AgentId = typeof AgentId.Type

export const ToolCallId = Schema.NonEmptyString.pipe(Schema.brand("ToolCallId"))
export type ToolCallId = typeof ToolCallId.Type

export const TaskId = Schema.NonEmptyString.pipe(Schema.brand("TaskId"))
export type TaskId = typeof TaskId.Type

export const isSessionId = Schema.is(SessionId)
export const isTurnId = Schema.is(TurnId)
export const isAgentId = Schema.is(AgentId)
export const isToolCallId = Schema.is(ToolCallId)
export const isTaskId = Schema.is(TaskId)

export function makeSessionId(value: string): SessionId {
  return Schema.decodeUnknownSync(SessionId)(value)
}

export function makeTurnId(value: string): TurnId {
  return Schema.decodeUnknownSync(TurnId)(value)
}

export function makeAgentId(value: string): AgentId {
  return Schema.decodeUnknownSync(AgentId)(value)
}

export function makeToolCallId(value: string): ToolCallId {
  return Schema.decodeUnknownSync(ToolCallId)(value)
}

export function makeTaskId(value: string): TaskId {
  return Schema.decodeUnknownSync(TaskId)(value)
}

export function formatTurnId(sessionId: SessionId | string, turnNumber: number): TurnId {
  const safeSession = String(sessionId).trim() || "psionic-session"
  const safeTurn = Math.max(1, Math.floor(turnNumber))
  return makeTurnId(`${safeSession}:turn_${safeTurn}`)
}

export interface EngineToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: string
  readonly callType?: "function" | "custom" | undefined
  readonly thoughtSignature?: string | undefined
  readonly extraContent?: Readonly<Record<string, unknown>> | undefined
}

export const EngineToolCall = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
  callType: Schema.optional(Schema.Literals(["function", "custom"])),
  thoughtSignature: Schema.optional(Schema.String),
  extraContent: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export interface EngineImageAttachment {
  readonly mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"
  readonly base64Data: string
  readonly sourcePath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
}

export const EngineImageAttachment = Schema.Struct({
  mediaType: Schema.Literals(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  base64Data: Schema.String,
  sourcePath: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Int),
  height: Schema.optional(Schema.Int)
})

export type EngineChatRole = "system" | "user" | "assistant" | "tool"
export const EngineChatRole = Schema.Literals(["system", "user", "assistant", "tool"])

export interface EngineChatMessage {
  readonly role: EngineChatRole
  readonly content: string
  readonly toolCalls?: ReadonlyArray<EngineToolCall> | undefined
  readonly toolCallId?: string | undefined
  readonly toolName?: string | undefined
  readonly images?: ReadonlyArray<EngineImageAttachment> | undefined
  readonly reasoningContent?: string | undefined
  readonly reasoningId?: string | undefined
  readonly reasoningEncryptedContent?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly extraContent?: Readonly<Record<string, unknown>> | undefined
  readonly compactionImmune?: boolean | undefined
}

export const EngineChatMessage = Schema.Struct({
  role: EngineChatRole,
  content: Schema.String,
  toolCalls: Schema.optional(Schema.Array(EngineToolCall)),
  toolCallId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  images: Schema.optional(Schema.Array(EngineImageAttachment)),
  reasoningContent: Schema.optional(Schema.String),
  reasoningId: Schema.optional(Schema.String),
  reasoningEncryptedContent: Schema.optional(Schema.String),
  thoughtSignature: Schema.optional(Schema.String),
  extraContent: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  compactionImmune: Schema.optional(Schema.Boolean)
})

export interface EngineCachedTokensDetails {
  readonly device?: number | undefined
  readonly host?: number | undefined
  readonly l3?: number | undefined
}

export const EngineCachedTokensDetails = Schema.Struct({
  device: Schema.optional(Schema.Int),
  host: Schema.optional(Schema.Int),
  l3: Schema.optional(Schema.Int)
})

export interface EngineUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
  readonly cachedTokensDetails?: EngineCachedTokensDetails | undefined
  readonly numRetractions?: number | undefined
}

export const EngineUsage = Schema.Struct({
  inputTokens: Schema.Int,
  outputTokens: Schema.Int,
  cachedInputTokens: Schema.optional(Schema.Int),
  cachedTokensDetails: Schema.optional(EngineCachedTokensDetails),
  numRetractions: Schema.optional(Schema.Int)
})

export interface EngineFileDiff {
  readonly file: string
  readonly before: string
  readonly after: string
  readonly additions: number
  readonly deletions: number
  readonly status: "added" | "modified" | "deleted"
}

export const EngineFileDiff = Schema.Struct({
  file: Schema.String,
  before: Schema.String,
  after: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  status: Schema.Literals(["added", "modified", "deleted"])
})

export interface EngineTurnMetrics {
  readonly ttftMs?: number | undefined
  readonly totalMs: number
  readonly outputTokPerSec?: number | undefined
  readonly finishReason?: string | undefined
}

export const EngineTurnMetrics = Schema.Struct({
  ttftMs: Schema.optional(Schema.Number),
  totalMs: Schema.Number,
  outputTokPerSec: Schema.optional(Schema.Number),
  finishReason: Schema.optional(Schema.String)
})

export const EngineTurnEvent = Schema.TaggedUnion({
  Delta: {
    turnId: Schema.optional(TurnId),
    text: Schema.String
  },
  ReasoningDelta: {
    turnId: Schema.optional(TurnId),
    text: Schema.String
  },
  ToolCallDraft: {
    id: ToolCallId,
    turnId: Schema.optional(TurnId),
    name: Schema.String,
    argumentsLength: Schema.Int
  },
  ToolCallReady: {
    call: EngineToolCall,
    turnId: Schema.optional(TurnId)
  },
  ToolCallStart: {
    id: ToolCallId,
    turnId: Schema.optional(TurnId),
    name: Schema.String,
    summary: Schema.String,
    rawArgs: Schema.optional(Schema.String)
  },
  ToolCallProgress: {
    id: ToolCallId,
    turnId: Schema.optional(TurnId),
    name: Schema.String,
    detail: Schema.String,
    chunk: Schema.optional(Schema.String),
    stream: Schema.optional(Schema.Literals(["stdout", "stderr"])),
    elapsedMs: Schema.optional(Schema.Number),
    timeoutMs: Schema.optional(Schema.Number),
    totalBytes: Schema.optional(Schema.Int),
    totalLines: Schema.optional(Schema.Int),
    progressPercent: Schema.optional(Schema.Number)
  },
  ToolCallResult: {
    id: ToolCallId,
    turnId: Schema.optional(TurnId),
    name: Schema.String,
    ok: Schema.Boolean,
    preview: Schema.String,
    content: Schema.optional(Schema.String),
    rawArgs: Schema.optional(Schema.String),
    mutated: Schema.optional(Schema.Boolean),
    fileDiff: Schema.optional(EngineFileDiff)
  },
  SystemOneNotice: {
    turnId: Schema.optional(TurnId),
    component: Schema.String,
    summary: Schema.String,
    latencyMs: Schema.Number,
    fallback: Schema.Boolean
  },
  Done: {
    turnId: Schema.optional(TurnId),
    text: Schema.String,
    reasoningText: Schema.optional(Schema.String),
    reasoningId: Schema.optional(Schema.String),
    reasoningEncryptedContent: Schema.optional(Schema.String),
    thoughtSignature: Schema.optional(Schema.String),
    extraContent: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    toolCalls: Schema.optional(Schema.Array(EngineToolCall)),
    usage: Schema.optional(EngineUsage),
    metrics: Schema.optional(EngineTurnMetrics)
  }
})
export type EngineTurnEvent = typeof EngineTurnEvent.Type

export const ProviderRoundStreamEvent = Schema.TaggedUnion({
  Phase: {
    phase: Schema.String,
    detail: Schema.optional(Schema.String)
  },
  ReasoningDelta: {
    text: Schema.String
  },
  Delta: {
    text: Schema.String
  },
  ToolCallDraft: {
    id: Schema.String,
    name: Schema.String,
    argumentsLength: Schema.Int
  },
  ToolCallReady: {
    call: EngineToolCall
  },
  Done: {
    text: Schema.String,
    reasoningText: Schema.optional(Schema.String),
    reasoningId: Schema.optional(Schema.String),
    reasoningEncryptedContent: Schema.optional(Schema.String),
    thoughtSignature: Schema.optional(Schema.String),
    extraContent: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    toolCalls: Schema.Array(EngineToolCall),
    usage: Schema.optional(EngineUsage),
    metrics: Schema.optional(EngineTurnMetrics),
    finishReason: Schema.optional(Schema.String)
  }
})
export type ProviderRoundStreamEvent = typeof ProviderRoundStreamEvent.Type

/**
 * Guarantee session-unique tool call IDs across rounds, turns, and compactions so local
 * servers emitting `call_0`, `call_1` per request never collide in sticky stub caches.
 */
export function allocateSessionUniqueToolCallId(
  rawId: string,
  usedIds: Set<string>,
  disambiguator: string
): string {
  const trimmed = rawId.trim()
  if (trimmed.length > 0 && !usedIds.has(trimmed)) {
    usedIds.add(trimmed)
    return trimmed
  }
  const base = trimmed.length > 0 ? trimmed : "call"
  let candidate = `${base}_${disambiguator}`
  let suffix = 1
  while (usedIds.has(candidate)) {
    candidate = `${base}_${disambiguator}_${suffix}`
    suffix += 1
  }
  usedIds.add(candidate)
  return candidate
}

export function estimateEngineMessageTokens(msg: EngineChatMessage): number {
  let chars = msg.content.length + 12
  if (msg.reasoningContent) chars += msg.reasoningContent.length
  if (msg.toolCalls) {
    for (const tc of msg.toolCalls) {
      chars += tc.name.length + tc.arguments.length + 16
    }
  }
  if (msg.images && msg.images.length > 0) {
    chars += msg.images.length * 3_000
  }
  return Math.max(1, Math.ceil(chars / 4))
}

export function estimateEngineHistoryTokens(messages: ReadonlyArray<EngineChatMessage>): number {
  let total = 0
  for (const msg of messages) {
    total += estimateEngineMessageTokens(msg)
  }
  return total
}

/**
 * Enforce strict `assistant(toolCalls)` <-> `tool(toolCallId)` pairing invariants:
 * - Every `assistant` `toolCalls` entry is followed by a contiguous `role: "tool"` result
 *   (synthesizing `[Interrupted — tool result missing]` if missing).
 * - Orphaned `role: "tool"` messages without a preceding `assistant` `toolCalls` entry are dropped.
 */
export function repairEngineToolPairInvariants<T extends EngineChatMessage>(
  messages: ReadonlyArray<T>
): Array<T> {
  const repaired: Array<T> = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      repaired.push(msg)
      const expectedById = new Map<string, EngineToolCall>()
      for (const tc of msg.toolCalls) {
        expectedById.set(tc.id, tc)
      }
      const matchedResults = new Map<string, T>()
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        const toolMsg = messages[j]!
        if (toolMsg.toolCallId && expectedById.has(toolMsg.toolCallId)) {
          matchedResults.set(toolMsg.toolCallId, toolMsg)
        }
        j += 1
      }
      for (const tc of msg.toolCalls) {
        const existing = matchedResults.get(tc.id)
        if (existing) {
          repaired.push(existing)
        } else {
          repaired.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: `[Tool '${tc.name}' was interrupted before returning a result.]`
          } as T)
        }
      }
      i = j
      continue
    }
    if (msg.role === "tool") {
      // Drop orphaned tool result with no preceding assistant tool_calls message
      i += 1
      continue
    }
    repaired.push(msg)
    i += 1
  }
  return repaired
}

export interface AbortedEngineTurnCommitInput {
  readonly newHistoryEntries: ReadonlyArray<EngineChatMessage>
  readonly partialText: string
  readonly partialReasoning?: string | undefined
  readonly partialToolCalls?: ReadonlyArray<EngineToolCall> | undefined
  readonly commitPartialText?: boolean | undefined
}

export interface AbortedEngineTurnCommitResult {
  readonly committedMessages: ReadonlyArray<EngineChatMessage>
  readonly vetoedPartialToolCalls: boolean
}

/**
 * Commit completed rounds + interrupted tool-pair repairs on `Esc` / `AbortSignal` / `Fiber.interrupt`,
 * while vetoing unexecuted partial tool-call drafts (`FailedResponseCapture` rule so `/v1/responses`
 * and `/v1/chat/completions` never receive orphaned calls on the next turn).
 */
export function buildEngineAbortedTurnHistoryCommit(
  input: AbortedEngineTurnCommitInput
): AbortedEngineTurnCommitResult {
  const entries: Array<EngineChatMessage> = [...input.newHistoryEntries]
  const hasPartialTools = Boolean(input.partialToolCalls && input.partialToolCalls.length > 0)
  const trimmedText = input.partialText.trim()

  if (input.commitPartialText !== false && trimmedText.length > 0 && !hasPartialTools) {
    entries.push({
      role: "assistant",
      content: input.partialText,
      ...(input.partialReasoning && input.partialReasoning.trim().length > 0
        ? { reasoningContent: input.partialReasoning }
        : {})
    })
  }

  const repaired = repairEngineToolPairInvariants(entries)
  // If no assistant response or completed tool round survived after the user prompt, roll back cleanly
  const hasAssistantReply = repaired.some((m) => m.role === "assistant")
  if (!hasAssistantReply) {
    return {
      committedMessages: [],
      vetoedPartialToolCalls: hasPartialTools
    }
  }

  return {
    committedMessages: repaired,
    vetoedPartialToolCalls: hasPartialTools
  }
}
