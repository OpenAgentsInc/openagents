/**
 * Pure Effect v4 domain contracts, branded IDs, canonical message/event schemas,
 * and tool-pair / abort-commit invariants for `PsionicEngine` (`#14899`).
 *
 * Pure local core — zero cloud URLs, hosted auth, or third-party provider literals.
 */
import {
  CapabilityProvenanceItemSchema,
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export {
  CapabilityProvenanceItemSchema,
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
}

export const TurnExecutionStrategy = Schema.Literals(["kv-append", "zeratul-crafted"])
export type TurnExecutionStrategy = typeof TurnExecutionStrategy.Type

export function isZeratulStrategyModelId(modelId: string | undefined | null): boolean {
  if (!modelId) return false
  const lower = modelId.trim().toLowerCase()
  return (
    lower === "psionic/zeratul" ||
    lower === "zeratul" ||
    lower === "agent/zeratul" ||
    lower === "local/zeratul"
  )
}

export function resolveTurnExecutionStrategy(input: {
  readonly executionStrategy?: TurnExecutionStrategy | undefined
  readonly model?: string | undefined
  readonly isSubagentTurn?: boolean | undefined
}): TurnExecutionStrategy {
  if (input.isSubagentTurn === true) {
    return "kv-append"
  }
  if (input.executionStrategy !== undefined) {
    return input.executionStrategy
  }
  return isZeratulStrategyModelId(input.model) ? "zeratul-crafted" : "kv-append"
}

export const PSIONIC_WIRE_HEADER = "X-Psionic-Wire" as const
export const PSIONIC_WIRE_V2 = "v2" as const
export const OA_DECODER_COMMENT_PREFIX = ": oa-decoder " as const

export function isPsionicWireV2Header(value: string | null | undefined): boolean {
  return value?.trim().toLowerCase() === PSIONIC_WIRE_V2
}

export const PsionicWirePhaseFrom = Schema.Literals([
  "raw_start",
  "think",
  "content",
  "tool_call",
  "exec_call"
])
export type PsionicWirePhaseFrom = typeof PsionicWirePhaseFrom.Type

export const PsionicWirePhaseTo = Schema.Literals([
  "think",
  "content",
  "tool_call",
  "exec_call",
  "stop"
])
export type PsionicWirePhaseTo = typeof PsionicWirePhaseTo.Type

export const PsionicWirePhaseFrame = Schema.Struct({
  type: Schema.Literal("phase"),
  from: PsionicWirePhaseFrom,
  to: PsionicWirePhaseTo,
  token_id: Schema.Int,
  seq: Schema.Int
})
export interface PsionicWirePhaseFrame extends Schema.Schema.Type<typeof PsionicWirePhaseFrame> {}

export const PsionicWireToolCallFrame = Schema.Struct({
  type: Schema.Literal("tool_call"),
  index: Schema.Int,
  id: Schema.String,
  name: Schema.String,
  arguments_json: Schema.String,
  complete: Schema.Boolean,
  open_token_id: Schema.Int,
  close_token_id: Schema.Int
})
export interface PsionicWireToolCallFrame extends Schema.Schema.Type<
  typeof PsionicWireToolCallFrame
> {}

export const PsionicWireHarnessTier = Schema.Literals([2, 3])
export type PsionicWireHarnessTier = typeof PsionicWireHarnessTier.Type

export const PsionicWireHarnessAction = Schema.Literals([
  "loop_detected",
  "gdn_rollback",
  "negative_bias"
])
export type PsionicWireHarnessAction = typeof PsionicWireHarnessAction.Type

export const PsionicWireHarnessFrame = Schema.Struct({
  type: Schema.Literal("harness"),
  tier: PsionicWireHarnessTier,
  action: PsionicWireHarnessAction,
  retracted_tokens: Schema.Int,
  reason: Schema.String
})
export interface PsionicWireHarnessFrame extends Schema.Schema.Type<
  typeof PsionicWireHarnessFrame
> {}

export const PsionicWireExecVmFrame = Schema.Struct({
  type: Schema.Literal("exec_vm"),
  receipt_id: Schema.String,
  ok: Schema.Boolean
})
export interface PsionicWireExecVmFrame extends Schema.Schema.Type<typeof PsionicWireExecVmFrame> {}

export const PsionicWireGrammarFrame = Schema.Struct({
  type: Schema.Literal("grammar"),
  jump_forward_tokens: Schema.Int,
  eos_fallback: Schema.Boolean
})
export interface PsionicWireGrammarFrame extends Schema.Schema.Type<
  typeof PsionicWireGrammarFrame
> {}

export const PsionicWireDecoderFrame = Schema.Union([
  PsionicWirePhaseFrame,
  PsionicWireToolCallFrame,
  PsionicWireHarnessFrame,
  PsionicWireExecVmFrame,
  PsionicWireGrammarFrame
])
export type PsionicWireDecoderFrame = typeof PsionicWireDecoderFrame.Type

const PsionicWireDecoderFrameFromJson = Schema.fromJsonString(PsionicWireDecoderFrame)
const decodePsionicWireDecoderFrameOption = Schema.decodeUnknownOption(
  PsionicWireDecoderFrameFromJson
)

/**
 * Parses a single `: oa-decoder <compact-json>` SSE comment line into a typed
 * `PsionicWireDecoderFrame` (`PsionicWire v2`), returning `undefined` on non-matching
 * or malformed comment lines.
 */
export function parsePsionicWireDecoderLine(line: string): PsionicWireDecoderFrame | undefined {
  const cleanLine = line.endsWith("\r") ? line.slice(0, -1) : line
  if (!cleanLine.startsWith(OA_DECODER_COMMENT_PREFIX)) return undefined
  const jsonPart = cleanLine.slice(OA_DECODER_COMMENT_PREFIX.length).trim()
  if (!jsonPart.startsWith("{")) return undefined
  return Option.getOrUndefined(decodePsionicWireDecoderFrameOption(jsonPart))
}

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

export const EngineProvenance = Schema.Literals([
  "UserAuthored",
  "SystemPolicy",
  "LocalToolObserved",
  "UntrustedExternal"
])
export type EngineProvenance = typeof EngineProvenance.Type

export interface EngineChatMessage {
  readonly role: EngineChatRole
  readonly content: string
  readonly provenance?: EngineProvenance | undefined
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
  provenance: Schema.optional(EngineProvenance),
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

export interface EngineExecVmReceipt {
  readonly receiptId: string
  readonly ok: boolean
}

export const EngineExecVmReceipt = Schema.Struct({
  receiptId: Schema.String,
  ok: Schema.Boolean
})

export interface EngineTurnMetrics {
  readonly ttftMs?: number | undefined
  readonly totalMs: number
  readonly outputTokPerSec?: number | undefined
  readonly finishReason?: string | undefined
  readonly wireVersion?: 1 | 2 | undefined
  readonly stopDetail?: string | undefined
  readonly numRetractions?: number | undefined
  readonly retractedTokens?: number | undefined
  readonly jumpForwardTokens?: number | undefined
  readonly eosFallback?: boolean | undefined
  readonly execVmReceipts?: ReadonlyArray<EngineExecVmReceipt> | undefined
}

export const EngineTurnMetrics = Schema.Struct({
  ttftMs: Schema.optional(Schema.Number),
  totalMs: Schema.Number,
  outputTokPerSec: Schema.optional(Schema.Number),
  finishReason: Schema.optional(Schema.String),
  wireVersion: Schema.optional(Schema.Literals([1, 2])),
  stopDetail: Schema.optional(Schema.String),
  numRetractions: Schema.optional(Schema.Int),
  retractedTokens: Schema.optional(Schema.Int),
  jumpForwardTokens: Schema.optional(Schema.Int),
  eosFallback: Schema.optional(Schema.Boolean),
  execVmReceipts: Schema.optional(Schema.Array(EngineExecVmReceipt))
})

export const EngineCapabilityProvenanceItem = Schema.Struct({
  kind: Schema.Literals(["weights-only", "skill", "tool"]),
  pillLabel: Schema.String,
  pluginId: Schema.optional(Schema.String),
  capabilityId: Schema.optional(Schema.String),
  shortDigest: Schema.optional(Schema.String),
  usdMicros: Schema.optional(Schema.Number)
})

export const SubagentProgressPhase = Schema.Literals([
  "status",
  "tool_start",
  "tool_progress",
  "tool_result"
])
export type SubagentProgressPhase = typeof SubagentProgressPhase.Type

export const SubagentProgressPayload = Schema.Struct({
  subagentId: Schema.String,
  subagentType: Schema.String,
  model: Schema.String,
  round: Schema.Int,
  phase: SubagentProgressPhase,
  detail: Schema.String,
  toolCount: Schema.Int,
  toolName: Schema.optionalKey(Schema.String),
  toolCallId: Schema.optionalKey(Schema.String),
  toolSummary: Schema.optionalKey(Schema.String),
  ok: Schema.optionalKey(Schema.Boolean),
  durationMs: Schema.optionalKey(Schema.Number),
  preview: Schema.optionalKey(Schema.String),
  elapsedMs: Schema.optionalKey(Schema.Number)
})
export type SubagentProgressPayload = typeof SubagentProgressPayload.Type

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
    progressPercent: Schema.optional(Schema.Number),
    subagent: Schema.optional(SubagentProgressPayload)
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
    metrics: Schema.optional(EngineTurnMetrics),
    roundsExecuted: Schema.optional(Schema.Int),
    capabilityProvenance: Schema.optional(Schema.Array(EngineCapabilityProvenanceItem))
  },
  TurnCompleted: {
    turnId: Schema.optional(TurnId),
    capabilityProvenance: Schema.Array(EngineCapabilityProvenanceItem),
    usage: Schema.optional(EngineUsage),
    metrics: Schema.optional(EngineTurnMetrics)
  }
})
export type EngineTurnEvent = typeof EngineTurnEvent.Type

export const WEIGHTS_ONLY_PROVENANCE_ITEM: CapabilityProvenanceItem = Object.freeze({
  kind: "weights-only",
  pillLabel: "weights-only"
})

export interface TurnCapabilityInvocationRecord {
  readonly kind: "skill" | "tool"
  readonly pluginId: string
  readonly capabilityId: string
  readonly releaseDigest?: string | undefined
  readonly shortDigest?: string | undefined
  readonly usdMicros?: number | undefined
}

/**
 * Deterministically derives turn-level `CapabilityProvenanceItem[]` (`SPEC.md` §2.5):
 * - `"weights-only"` when zero skills or plugin/MCP tools were invoked on the turn
 * - `"skill:<pluginId>/<skillId>@<shortDigest>"` for invoked skills
 * - `"tool:<pluginId>.<fn>@<shortDigest>"` (plus `usdMicros` in UI model) for invoked tools
 */
export function deriveTurnCapabilityProvenance(
  invocations: ReadonlyArray<TurnCapabilityInvocationRecord>
): ReadonlyArray<CapabilityProvenanceItem> {
  if (invocations.length === 0) {
    return [WEIGHTS_ONLY_PROVENANCE_ITEM]
  }
  const byKey = new Map<string, CapabilityProvenanceItem>()
  const order: Array<string> = []

  for (const inv of invocations) {
    const pluginId = inv.pluginId.trim() || "local/builtin"
    const capabilityId = inv.capabilityId.trim() || "unknown"
    const shortDigest = (inv.shortDigest ?? inv.releaseDigest?.slice(0, 12) ?? "").trim()
    const key = `${inv.kind}:${pluginId}:${capabilityId}:${shortDigest}`
    const prev = byKey.get(key)
    const addUsd =
      inv.usdMicros !== undefined && Number.isFinite(inv.usdMicros) && inv.usdMicros > 0
        ? Math.round(inv.usdMicros)
        : 0
    const totalUsd = (prev?.usdMicros ?? 0) + addUsd
    const draft: CapabilityProvenanceItem = {
      kind: inv.kind,
      pillLabel: "",
      pluginId,
      capabilityId,
      ...(shortDigest.length > 0 ? { shortDigest } : {}),
      ...(totalUsd > 0 ? { usdMicros: totalUsd } : {})
    }
    const item: CapabilityProvenanceItem = {
      ...draft,
      pillLabel: formatCapabilityProvenancePill(draft)
    }
    if (!byKey.has(key)) {
      order.push(key)
    }
    byKey.set(key, item)
  }

  return order.flatMap((k) => {
    const entry = byKey.get(k)
    return entry ? [entry] : []
  })
}

export function formatTurnCapabilityProvenanceLine(
  items: ReadonlyArray<CapabilityProvenanceItem>
): string {
  const effective = items.length > 0 ? items : [WEIGHTS_ONLY_PROVENANCE_ITEM]
  return effective.map((item) => formatCapabilityProvenancePill(item)).join(" · ")
}

export const ProviderRoundStreamEvent = Schema.TaggedUnion({
  Ping: {
    timestampMs: Schema.optional(Schema.Number)
  },
  Phase: {
    phase: Schema.String,
    detail: Schema.optional(Schema.String)
  },
  DecoderPhaseTransition: {
    from: Schema.String,
    to: Schema.String,
    tokenId: Schema.Int,
    seq: Schema.Int
  },
  AuthenticatedToolCall: {
    call: EngineToolCall,
    index: Schema.Int,
    openTokenId: Schema.Int,
    closeTokenId: Schema.Int
  },
  DecoderHarnessEvent: {
    tier: PsionicWireHarnessTier,
    action: PsionicWireHarnessAction,
    retractedTokens: Schema.Int,
    reason: Schema.String
  },
  ExecVmReceipt: {
    receiptId: Schema.String,
    ok: Schema.Boolean
  },
  GrammarMetrics: {
    jumpForwardTokens: Schema.Int,
    eosFallback: Schema.Boolean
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
 * Returns `true` only when `event` carries meaningful model or `: oa-decoder` output
 * (`DecoderPhaseTransition`, `AuthenticatedToolCall`, `DecoderHarnessEvent`, `ExecVmReceipt`,
 * `GrammarMetrics`, `ReasoningDelta`, `Delta`, `ToolCallDraft`, `ToolCallReady`, or `Done`).
 * Transport keepalives (`Ping`) and prefill heartbeats (`Phase`) return `false` so inter-chunk
 * stall watchdogs are never reset by heartbeats.
 */
export function isMeaningfulProviderOutputEvent(event: ProviderRoundStreamEvent): boolean {
  return event._tag !== "Ping" && event._tag !== "Phase"
}

export const EngineSteeringPart = Schema.Struct({
  _tag: Schema.tag("SteeringMessage"),
  id: Schema.String,
  prompt: Schema.String,
  roundNumber: Schema.Int
})
export interface EngineSteeringPart extends Schema.Schema.Type<typeof EngineSteeringPart> {}

export const EngineToolApprovalSummary = Schema.Struct({
  approvalId: Schema.String,
  approved: Schema.optional(Schema.Boolean),
  requestReason: Schema.optional(Schema.String),
  decisionReason: Schema.optional(Schema.String),
  isAutomatic: Schema.optional(Schema.Boolean)
})
export interface EngineToolApprovalSummary extends Schema.Schema.Type<
  typeof EngineToolApprovalSummary
> {}

/**
 * Exhaustive 7-state tool-invocation machine (`#14921` / VAI-01):
 * `InputStreaming -> InputAvailable -> ApprovalRequested -> ApprovalResponded -> OutputAvailable | OutputError | OutputDenied`.
 */
export const EngineToolInvocationState = Schema.TaggedUnion({
  InputStreaming: {
    argumentsLength: Schema.Int,
    rawArgs: Schema.optional(Schema.String),
    inputEncoding: Schema.optional(Schema.Literals(["json", "text"]))
  },
  InputAvailable: {
    rawArgs: Schema.String,
    summary: Schema.optional(Schema.String)
  },
  ApprovalRequested: {
    rawArgs: Schema.String,
    summary: Schema.optional(Schema.String),
    approval: EngineToolApprovalSummary
  },
  ApprovalResponded: {
    rawArgs: Schema.String,
    summary: Schema.optional(Schema.String),
    approval: EngineToolApprovalSummary
  },
  OutputAvailable: {
    rawArgs: Schema.String,
    preview: Schema.String,
    content: Schema.String,
    preliminary: Schema.optional(Schema.Boolean),
    mutated: Schema.optional(Schema.Boolean),
    fileDiff: Schema.optional(EngineFileDiff),
    approval: Schema.optional(EngineToolApprovalSummary)
  },
  OutputError: {
    rawArgs: Schema.String,
    preview: Schema.String,
    errorText: Schema.String,
    approval: Schema.optional(EngineToolApprovalSummary)
  },
  OutputDenied: {
    rawArgs: Schema.String,
    reason: Schema.String,
    approval: EngineToolApprovalSummary
  }
})
export type EngineToolInvocationState = typeof EngineToolInvocationState.Type

export const EngineToolInvocation = Schema.Struct({
  toolCallId: ToolCallId,
  toolName: Schema.String,
  turnId: Schema.optional(TurnId),
  /**
   * `true` for runtime-discovered dynamic tools; `false` when a persisted static tool
   * invocation was normalized to dynamic fallback because its registered schema changed;
   * omitted for active static built-in tools.
   */
  dynamic: Schema.optional(Schema.Boolean),
  state: EngineToolInvocationState
})
export interface EngineToolInvocation extends Schema.Schema.Type<typeof EngineToolInvocation> {}

export interface ToolApprovalTransitionHint {
  readonly toolCallId: string
  readonly approvalId: string
  readonly requestReason?: string | undefined
  readonly approved?: boolean | undefined
  readonly decisionReason?: string | undefined
}

const isTerminalToolInvocationState = (state: EngineToolInvocationState): boolean =>
  state._tag === "OutputAvailable" || state._tag === "OutputError" || state._tag === "OutputDenied"

/**
 * Pure deterministic fold from `EngineTurnEvent` streams (+ optional approval hints) into
 * ordered 7-state `EngineToolInvocation` views for CLI, Desktop, and `@effect/ui`.
 */
export function projectTurnEventsToToolInvocations(
  events: ReadonlyArray<EngineTurnEvent>,
  approvals?: ReadonlyArray<ToolApprovalTransitionHint>
): ReadonlyArray<EngineToolInvocation> {
  const byId = new Map<string, EngineToolInvocation>()
  const order: Array<string> = []

  const upsert = (id: string, next: EngineToolInvocation): void => {
    if (!byId.has(id)) {
      order.push(id)
    }
    byId.set(id, next)
  }

  const approvalByCallId = new Map<string, ToolApprovalTransitionHint>()
  for (const hint of approvals ?? []) {
    approvalByCallId.set(hint.toolCallId, hint)
  }

  for (const ev of events) {
    switch (ev._tag) {
      case "ToolCallDraft": {
        const key = String(ev.id)
        const existing = byId.get(key)
        if (existing && existing.state._tag !== "InputStreaming") break
        upsert(key, {
          toolCallId: ev.id,
          toolName: ev.name,
          ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
          state: EngineToolInvocationState.cases.InputStreaming.make({
            argumentsLength: ev.argumentsLength
          })
        })
        break
      }
      case "ToolCallReady": {
        const callId = makeToolCallId(ev.call.id)
        const key = String(callId)
        const existing = byId.get(key)
        if (existing && isTerminalToolInvocationState(existing.state)) break
        upsert(key, {
          toolCallId: callId,
          toolName: ev.call.name,
          ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
          state: EngineToolInvocationState.cases.InputAvailable.make({
            rawArgs: ev.call.arguments
          })
        })
        break
      }
      case "ToolCallStart": {
        const key = String(ev.id)
        const existing = byId.get(key)
        if (existing && isTerminalToolInvocationState(existing.state)) break
        const rawArgs =
          ev.rawArgs ??
          (existing && "rawArgs" in existing.state && typeof existing.state.rawArgs === "string"
            ? existing.state.rawArgs
            : "{}")
        const hint = approvalByCallId.get(key)
        const state: EngineToolInvocationState =
          hint === undefined
            ? EngineToolInvocationState.cases.InputAvailable.make({
                rawArgs,
                summary: ev.summary
              })
            : hint.approved === undefined
              ? EngineToolInvocationState.cases.ApprovalRequested.make({
                  rawArgs,
                  summary: ev.summary,
                  approval: {
                    approvalId: hint.approvalId,
                    ...(hint.requestReason !== undefined
                      ? { requestReason: hint.requestReason }
                      : {})
                  }
                })
              : hint.approved
                ? EngineToolInvocationState.cases.ApprovalResponded.make({
                    rawArgs,
                    summary: ev.summary,
                    approval: {
                      approvalId: hint.approvalId,
                      approved: true,
                      ...(hint.requestReason !== undefined
                        ? { requestReason: hint.requestReason }
                        : {}),
                      ...(hint.decisionReason !== undefined
                        ? { decisionReason: hint.decisionReason }
                        : {})
                    }
                  })
                : EngineToolInvocationState.cases.OutputDenied.make({
                    rawArgs,
                    reason: hint.decisionReason ?? "Permission denied",
                    approval: {
                      approvalId: hint.approvalId,
                      approved: false,
                      ...(hint.requestReason !== undefined
                        ? { requestReason: hint.requestReason }
                        : {}),
                      ...(hint.decisionReason !== undefined
                        ? { decisionReason: hint.decisionReason }
                        : {})
                    }
                  })
        upsert(key, {
          toolCallId: ev.id,
          toolName: ev.name,
          ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
          state
        })
        break
      }
      case "ToolCallProgress": {
        const key = String(ev.id)
        const existing = byId.get(key)
        if (
          existing &&
          isTerminalToolInvocationState(existing.state) &&
          existing.state._tag !== "OutputAvailable"
        ) {
          break
        }
        if (
          existing &&
          existing.state._tag === "OutputAvailable" &&
          existing.state.preliminary !== true
        ) {
          break
        }
        const rawArgs =
          existing && "rawArgs" in existing.state && typeof existing.state.rawArgs === "string"
            ? existing.state.rawArgs
            : "{}"
        const priorApproval =
          existing && "approval" in existing.state ? existing.state.approval : undefined
        upsert(key, {
          toolCallId: ev.id,
          toolName: ev.name,
          ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
          state: EngineToolInvocationState.cases.OutputAvailable.make({
            rawArgs,
            preview: ev.detail,
            content: ev.chunk ?? ev.detail,
            preliminary: true,
            ...(priorApproval !== undefined ? { approval: priorApproval } : {})
          })
        })
        break
      }
      case "ToolCallResult": {
        const key = String(ev.id)
        const existing = byId.get(key)
        const rawArgs =
          ev.rawArgs ??
          (existing && "rawArgs" in existing.state && typeof existing.state.rawArgs === "string"
            ? existing.state.rawArgs
            : "{}")
        const hint = approvalByCallId.get(key)
        const priorApproval =
          existing && "approval" in existing.state ? existing.state.approval : undefined
        const isDenied =
          !ev.ok &&
          ((hint !== undefined && hint.approved === false) ||
            ev.preview === "permission denied" ||
            ev.preview === "blocked by hook")
        const state: EngineToolInvocationState = ev.ok
          ? EngineToolInvocationState.cases.OutputAvailable.make({
              rawArgs,
              preview: ev.preview,
              content: ev.content ?? ev.preview,
              ...(ev.mutated !== undefined ? { mutated: ev.mutated } : {}),
              ...(ev.fileDiff !== undefined ? { fileDiff: ev.fileDiff } : {}),
              ...(priorApproval !== undefined ? { approval: priorApproval } : {})
            })
          : isDenied
            ? EngineToolInvocationState.cases.OutputDenied.make({
                rawArgs,
                reason: ev.content ?? ev.preview,
                approval: priorApproval ?? {
                  approvalId: hint?.approvalId ?? `denied_${key}`,
                  approved: false,
                  decisionReason: ev.content ?? ev.preview
                }
              })
            : EngineToolInvocationState.cases.OutputError.make({
                rawArgs,
                preview: ev.preview,
                errorText: ev.content ?? ev.preview,
                ...(priorApproval !== undefined ? { approval: priorApproval } : {})
              })
        upsert(key, {
          toolCallId: ev.id,
          toolName: ev.name,
          ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
          state
        })
        break
      }
      default:
        break
    }
  }

  for (const [key, hint] of approvalByCallId.entries()) {
    const existing = byId.get(key)
    if (!existing || isTerminalToolInvocationState(existing.state)) continue
    const rawArgs =
      "rawArgs" in existing.state && typeof existing.state.rawArgs === "string"
        ? existing.state.rawArgs
        : "{}"
    const summary =
      "summary" in existing.state && typeof existing.state.summary === "string"
        ? existing.state.summary
        : undefined
    if (hint.approved === undefined && existing.state._tag === "InputAvailable") {
      upsert(key, {
        ...existing,
        state: EngineToolInvocationState.cases.ApprovalRequested.make({
          rawArgs,
          ...(summary !== undefined ? { summary } : {}),
          approval: {
            approvalId: hint.approvalId,
            ...(hint.requestReason !== undefined ? { requestReason: hint.requestReason } : {})
          }
        })
      })
    } else if (hint.approved === true && existing.state._tag !== "ApprovalResponded") {
      upsert(key, {
        ...existing,
        state: EngineToolInvocationState.cases.ApprovalResponded.make({
          rawArgs,
          ...(summary !== undefined ? { summary } : {}),
          approval: {
            approvalId: hint.approvalId,
            approved: true,
            ...(hint.requestReason !== undefined ? { requestReason: hint.requestReason } : {}),
            ...(hint.decisionReason !== undefined ? { decisionReason: hint.decisionReason } : {})
          }
        })
      })
    } else if (hint.approved === false) {
      upsert(key, {
        ...existing,
        state: EngineToolInvocationState.cases.OutputDenied.make({
          rawArgs,
          reason: hint.decisionReason ?? "Permission denied",
          approval: {
            approvalId: hint.approvalId,
            approved: false,
            ...(hint.requestReason !== undefined ? { requestReason: hint.requestReason } : {}),
            ...(hint.decisionReason !== undefined ? { decisionReason: hint.decisionReason } : {})
          }
        })
      })
    }
  }

  return order.flatMap((id) => {
    const inv = byId.get(id)
    return inv ? [inv] : []
  })
}

/**
 * Normalizes a persisted `EngineToolInvocation` against the currently registered static
 * tool set: if a static tool (`dynamic !== true`) is no longer registered or its schema
 * fails validation, marks `dynamic: false` so historical transcripts render cleanly as a
 * dynamic-fallback card while preserving static provenance.
 */
export function normalizePersistedToolInvocation(
  invocation: EngineToolInvocation,
  knownStaticTools: ReadonlySet<string>,
  validateStaticRawArgs?: (toolName: string, rawArgs: string) => boolean
): EngineToolInvocation {
  if (invocation.dynamic === true) return invocation
  if (!knownStaticTools.has(invocation.toolName)) {
    return { ...invocation, dynamic: false }
  }
  if (
    validateStaticRawArgs &&
    "rawArgs" in invocation.state &&
    typeof invocation.state.rawArgs === "string" &&
    !validateStaticRawArgs(invocation.toolName, invocation.state.rawArgs)
  ) {
    return { ...invocation, dynamic: false }
  }
  return invocation
}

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
  readonly includeUserInterruptNote?: boolean | undefined
}

export interface AbortedEngineTurnCommitResult {
  readonly committedMessages: ReadonlyArray<EngineChatMessage>
  readonly vetoedPartialToolCalls: boolean
}

const ENGINE_USER_INTERRUPTED_TURN_NOTE = "[Request interrupted by user]"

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
  // If no assistant response or completed tool round survived after the user prompt,
  // either pair the user prompt with an explicit interrupt note (preserving user context
  // for follow-up turns like "go") or roll back cleanly when not requested.
  const hasAssistantReply = repaired.some((m) => m.role === "assistant")
  if (!hasAssistantReply) {
    if (
      input.includeUserInterruptNote === true &&
      repaired.length > 0 &&
      repaired[repaired.length - 1]?.role === "user"
    ) {
      return {
        committedMessages: [
          ...repaired,
          { role: "assistant", content: ENGINE_USER_INTERRUPTED_TURN_NOTE }
        ],
        vetoedPartialToolCalls: hasPartialTools
      }
    }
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

export const SteeringNotDeliveredReason = Schema.Literals([
  "Finished",
  "StopCondition",
  "WaitingForApproval",
  "Superseded",
  "Aborted",
  "Error"
])
export type SteeringNotDeliveredReason = typeof SteeringNotDeliveredReason.Type

export const SteeringOutcome = Schema.TaggedUnion({
  Delivered: {
    id: Schema.String,
    roundNumber: Schema.Int
  },
  NotDelivered: {
    id: Schema.String,
    reason: SteeringNotDeliveredReason
  }
})
export type SteeringOutcome = typeof SteeringOutcome.Type
