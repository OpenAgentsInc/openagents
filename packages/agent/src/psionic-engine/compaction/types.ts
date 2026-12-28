import * as Effect from "effect/Effect"
import type { EngineProvenance } from "../contracts.ts"
export const STANDING_USER_REJECTIONS_OPEN_TAG = "<standing_user_rejections>" as const
export const STANDING_USER_REJECTIONS_CLOSE_TAG = "</standing_user_rejections>" as const
export const MAX_STANDING_USER_REJECTIONS_TOKENS = 600
export const MAX_STANDING_USER_REJECTIONS_ITEMS = 16
export const RECENT_STATE_ANCHOR_OPEN_TAG = "<recent-state-anchor>" as const
export const RECENT_STATE_ANCHOR_CLOSE_TAG = "</recent-state-anchor>" as const
export const MAX_RECENT_STATE_ANCHOR_CHARS = 2_000
export const CONTEXT_NOTES_OPEN_TAG = "<context_notes" as const
export const CONTEXT_NOTES_CLOSE_TAG = "</context_notes>" as const
export const MICROCOMPACT_OPEN_TAG = "<microcompacted_output" as const
export const SMOLSCAN_LEDGER_OPEN_TAG = "<smolscan_session_ledger>" as const
export const SMOLSCAN_LEDGER_CLOSE_TAG = "</smolscan_session_ledger>" as const
export const MID_TURN_LEDGER_OPEN_TAG = "<mid_turn_compacted_ledger>" as const
export const MID_TURN_LEDGER_CLOSE_TAG = "</mid_turn_compacted_ledger>" as const
export const EPISTEMIC_STANCE_RULE = [
  "Epistemic Stance Rule (strict — zero confabulation across compaction):",
  "- Tag facts directly confirmed by tool outputs or exit-0 verification runs with `[VERIFIED]`.",
  "- Tag code/log deductions not yet directly executed with `[INFERRED]`.",
  "- Prefix any unconfirmed hypothesis, hunch, or untested assumption with `[UNVERIFIED] UNVERIFIED:` — NEVER present an unverified assistant hypothesis as a confirmed fact."
].join("\n")
export type EpistemicStance = "verified" | "inferred" | "unverified"
export const SHRINK_STEPS = [0.85, 0.7, 0.5, 0.35] as const
export const TRANSCRIPT_LEVEL_FULL = 0 as const
export const TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED = 1 as const
export const TRANSCRIPT_LEVEL_OUTPUTS_REMOVED = 2 as const
export const TRANSCRIPT_LEVEL_USER_ONLY = 3 as const
export const TRANSCRIPT_LEVEL_OMITTED = 4 as const
export const TRANSCRIPT_LEVELS = [
  TRANSCRIPT_LEVEL_FULL,
  TRANSCRIPT_LEVEL_OUTPUTS_CLIPPED,
  TRANSCRIPT_LEVEL_OUTPUTS_REMOVED,
  TRANSCRIPT_LEVEL_USER_ONLY,
  TRANSCRIPT_LEVEL_OMITTED
] as const
export type CompactionTranscriptLevel = (typeof TRANSCRIPT_LEVELS)[number]
export const TRANSCRIPT_CLIP_CHARS = 2_000
export const AUTO_COMPACT_THRESHOLD_RATIO = 0.85
export const AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES = 2
export const AUTO_COMPACT_RAPID_REFILL_LIMIT = 3
export const DEFAULT_AUTO_COMPACT_MAX_OUTPUT_TOKENS = 16_384
export const DEFAULT_AUTO_COMPACT_SAFETY_RESERVE_TOKENS = 2_048
export const MID_TURN_COMPACT_HIGH_WATER_RATIO = 0.65
export const CLOUD_MID_TURN_EMERGENCY_HIGH_WATER_RATIO = 0.85
export const MID_TURN_COMPACT_KEEP_RECENT_ROUNDS = 6
export const MID_TURN_COMPACT_COOLDOWN_ROUNDS = 6
/** Legacy soft-budget constant retained for opt-in callers; cloud models no longer clamp to 128K by default because low-threshold mid-turn compaction breaks cloud KV prefix caches. */
export const DEFAULT_CLOUD_MID_TURN_SOFT_BUDGET_TOKENS = 128_000
export const CONSERVATIVE_CHARS_PER_TOKEN = 3.5
export const MID_TURN_LEDGER_MAX_CHARS = 4_500
export const SHAKE_DEFAULT_TARGET_BUDGET_RATIO = 0.45
export const SHAKE_MIN_COMPRESSION_RATIO = 0.25
export interface CompactionToolCallLike {
  readonly id: string
  readonly name: string
  readonly arguments: string
  readonly kind?: "function" | "custom" | undefined
  readonly callType?: "function" | "custom" | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
  readonly extraContent?: Readonly<Record<string, unknown>> | undefined
}
export interface CompactionImageLike {
  readonly mediaType: string
  readonly dataBase64?: string | undefined
  readonly base64Data?: string | undefined
  readonly label?: string | undefined
  readonly sourcePath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
}
export interface CompactionMessageLike {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string
  readonly images?: ReadonlyArray<any> | undefined
  readonly reasoningContent?: string | undefined
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly reasoningId?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
  readonly extraContent?: Readonly<Record<string, unknown>> | undefined
  readonly toolCalls?: ReadonlyArray<any> | undefined
  readonly toolCallId?: string | undefined
  readonly toolName?: string | undefined
  readonly provenance?: EngineProvenance | undefined
  readonly compactionImmune?: boolean | undefined
}
export interface CompactionEndpointLike {
  readonly provider: string
  readonly protocol: "openai" | "openai-responses" | "anthropic"
  readonly baseUrl: string
  readonly model: string
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly sessionHeader?: string | undefined
  readonly contextLimit?: number | undefined
  readonly maxSlots?: number | undefined
  readonly strictTools?: boolean | undefined
}
export interface CompactionResult<TMessage extends CompactionMessageLike = CompactionMessageLike> {
  readonly compactedMessages: ReadonlyArray<TMessage>
  readonly summary: string
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly usedModel: boolean
  readonly shrinkAttempts?: number | undefined
  readonly usedNoReasoningFallback?: boolean | undefined
  readonly circuitBreakerOpen?: boolean | undefined
}
export interface ScoredHistoryChunk<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly index: number
  readonly message: TMessage
  readonly score: number
  readonly action: "omit" | "one_line" | "key_facts" | "keep_verbatim"
  readonly immune: boolean
}
export interface CompactionDecisionReceipt {
  readonly id: string
  readonly kind: "compaction"
  readonly model: string
  readonly layout:
    | "state_sees_no_questions"
    | "state_sees_own_question"
    | "state_sees_all_questions"
  readonly latencyMs: number
  readonly fallback: boolean
  readonly verdict: string
  readonly probabilities: Readonly<Record<string, number>>
  readonly timestamp: string
}
export interface CompactionDecisionSettingsLike {
  readonly enabled: boolean
  readonly model?: string | undefined
  readonly timeoutMs: number
}
export interface CompactionDecisionStoreLike {
  record(receipt: CompactionDecisionReceipt): void
}
export interface DecisionCompactionResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> extends CompactionResult<TMessage> {
  readonly chunks: ReadonlyArray<ScoredHistoryChunk<TMessage>>
  readonly fallback: boolean
  readonly receipt?: CompactionDecisionReceipt | undefined
}
export interface MidTurnCompactionOptions {
  readonly enabled?: boolean | undefined
  readonly highWaterRatio?: number | undefined
  readonly keepRecentRounds?: number | undefined
  readonly cooldownRounds?: number | undefined
  readonly softBudgetTokens?: number | undefined
}
export interface MidTurnCompactionResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly compacted: boolean
  readonly reason?: "insufficient_rounds" | "no_reduction" | "missing_system" | undefined
  readonly compactedMessages: ReadonlyArray<TMessage>
  readonly ledger: string
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly archivedRounds: number
  readonly archivedToolOutputs: number
  readonly keptRecentRounds: number
  readonly filesRead: ReadonlyArray<string>
  readonly filesEdited: ReadonlyArray<string>
  readonly spillLogRefs: ReadonlyArray<string>
}
export interface AutoCompactThresholdInput {
  readonly contextWindowTokens: number
  readonly thresholdRatio?: number | undefined
  readonly maxOutputTokens?: number | undefined
  readonly safetyReserveTokens?: number | undefined
}
export interface CompactionStreamTurnResult {
  readonly rawDoneText: string
  readonly sawReasoningChars: number
  readonly finishReason?: string | undefined
  readonly truncated: boolean
}
export interface CompactionStreamTurnError {
  readonly status?: number | undefined
  readonly message: string
}
export interface CompactionRuntimeBindings {
  readonly streamSummaryTurn?: (
    endpoint: any,
    messages: ReadonlyArray<any>,
    options: {
      readonly reasoningEffort?: string | undefined
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly retry?: unknown
    }
  ) => Effect.Effect<CompactionStreamTurnResult, CompactionStreamTurnError>
  readonly requestNonStreamingSummary?: (
    endpoint: any,
    messages: ReadonlyArray<any>,
    options: {
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    }
  ) => Effect.Effect<{ readonly text: string }, unknown>
  readonly requestNonStreamingSummaryAsync?: (
    endpoint: any,
    messages: ReadonlyArray<any>,
    options: {
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    }
  ) => Promise<{ readonly text: string }>
  readonly supportsResponsesCompact?: (endpoint: CompactionEndpointLike) => boolean
  readonly serializeResponsesCompactInput?: (messages: ReadonlyArray<any>) => {
    readonly input: ReadonlyArray<unknown>
    readonly instructions?: string | undefined
  }
  readonly resolveSmolscanEndpoint?: (input: {
    readonly mode?: string | undefined
    readonly cloudAuth?: unknown
    readonly localEndpoint?: CompactionEndpointLike | undefined
    readonly forceLocalAuxiliaryCall?: boolean | undefined
    readonly model?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
  }) =>
    | { readonly ok: true; readonly endpoint: CompactionEndpointLike }
    | { readonly ok: false; readonly reason: string }
  readonly canUseCloudSmolscan?: (input: {
    readonly mode?: string | undefined
    readonly cloudAuth?: unknown
  }) => boolean
  readonly formatVisualToolAction?: (toolName: string, kind: string) => string | undefined
  readonly resolveDecisionEndpoint?: (
    settings: CompactionDecisionSettingsLike,
    cloudAuth: unknown
  ) => Effect.Effect<any>
  readonly lookupCachedMaxCtx?: (baseUrl: string) => number | undefined
  readonly resolveSpillDir?: (sessionId: string) => string
  readonly makeSystemOneNotice?: (input: {
    readonly component: string
    readonly summary: string
    readonly latencyMs: number
    readonly fallback: boolean
  }) => unknown
}
export const EMPTY_COMPACTION_RUNTIME_BINDINGS: CompactionRuntimeBindings = Object.freeze({})
export function isSingleSlotLocalEndpointLike(endpoint: {
  readonly provider: string
  readonly maxSlots?: number | undefined
}): boolean {
  const isLocalMetal =
    endpoint.provider === "psionic-pq4a" ||
    endpoint.provider === "psionic-qwen4" ||
    endpoint.provider === "psionic-nemochonk" ||
    endpoint.provider === "psionic-glimmer"
  if (!isLocalMetal) return false
  const slots =
    endpoint.maxSlots !== undefined && Number.isFinite(endpoint.maxSlots) && endpoint.maxSlots >= 1
      ? Math.floor(endpoint.maxSlots)
      : 1
  return slots <= 1
}
export function estimateMessageTokens(message: CompactionMessageLike): number {
  let chars = message.content.length + 16
  if (message.reasoningContent) chars += message.reasoningContent.length
  if (message.toolCalls) {
    for (const call of message.toolCalls) {
      chars += (call.name?.length ?? 0) + (call.arguments?.length ?? 0) + 24
    }
  }
  const imageTokens =
    message.images && message.images.length > 0 ? message.images.length * 1_200 : 0
  return Math.max(4, Math.ceil(chars / 4) + imageTokens)
}
export function estimateHistoryTokens(messages: ReadonlyArray<CompactionMessageLike>): number {
  let total = 0
  for (const msg of messages) total += estimateMessageTokens(msg)
  return total
}
export function estimateMessageChars(message: CompactionMessageLike): number {
  let chars = message.content.length + 16
  if (message.reasoningContent) chars += message.reasoningContent.length
  if (message.toolCalls) {
    for (const call of message.toolCalls) {
      chars += (call.name?.length ?? 0) + (call.arguments?.length ?? 0) + 24
    }
  }
  if (message.images && message.images.length > 0) chars += message.images.length * 4_200
  return chars
}
export function estimateHistoryChars(messages: ReadonlyArray<CompactionMessageLike>): number {
  let total = 0
  for (const msg of messages) total += estimateMessageChars(msg)
  return total
}
export function estimateConservativeTokensFromChars(chars: number): number {
  return chars <= 0 ? 0 : Math.ceil(chars / CONSERVATIVE_CHARS_PER_TOKEN)
}
export function estimateTurnPromptTokensConservative(
  messages: ReadonlyArray<CompactionMessageLike>
): number {
  if (messages.length === 0) return 0
  return Math.max(4, estimateConservativeTokensFromChars(estimateHistoryChars(messages)))
}
export function resolveModelContextWindowTokens(endpoint: {
  readonly model: string
  readonly provider: string
  readonly contextLimit?: number | undefined
}): number {
  if (
    endpoint.contextLimit !== undefined &&
    Number.isFinite(endpoint.contextLimit) &&
    endpoint.contextLimit >= 2_048
  ) {
    return endpoint.contextLimit
  }
  const low = `${endpoint.provider} ${endpoint.model}`.toLowerCase()
  if (low.includes("deepseek-v4")) return 1_000_000
  if (low.includes("gemini")) return 200_000
  if (low.includes("claude") || low.includes("anthropic")) return 200_000
  if (low.includes("gpt-5") || low.includes("gpt-4")) return 128_000
  if (low.includes("pq4a") || low.includes("qwen")) return 65_536
  return 128_000
}
export function isLocalSmallContextEndpoint(endpoint: {
  readonly model: string
  readonly provider: string
}): boolean {
  const low = `${endpoint.provider} ${endpoint.model}`.toLowerCase()
  return (
    low.includes("pq4a") ||
    low.includes("psionic-pq4a") ||
    low.includes("psionic-nemochonk") ||
    low.includes("mistral-5-nano") ||
    low.includes("psionic-glimmer") ||
    low.includes("muse-glimmer") ||
    low.includes("psionic-qwen") ||
    low.includes("psionic-inkling") ||
    endpoint.provider === "local" ||
    endpoint.provider === "psionic-local"
  )
}
export function resolveMidTurnContextBudgetTokens(
  endpoint: {
    readonly model: string
    readonly provider: string
    readonly contextLimit?: number | undefined
  },
  options: {
    readonly contextWindowOverride?: number | undefined
    readonly learnedContextWindow?: number | undefined
    readonly softBudgetOverride?: number | undefined
  } = {}
): number {
  const baseWindow =
    options.contextWindowOverride !== undefined &&
    Number.isFinite(options.contextWindowOverride) &&
    options.contextWindowOverride >= 400
      ? Math.floor(options.contextWindowOverride)
      : resolveModelContextWindowTokens(endpoint)
  const learnedCapped =
    options.learnedContextWindow !== undefined &&
    Number.isFinite(options.learnedContextWindow) &&
    options.learnedContextWindow >= 400
      ? Math.min(baseWindow, Math.floor(options.learnedContextWindow))
      : baseWindow
  if (
    options.softBudgetOverride !== undefined &&
    Number.isFinite(options.softBudgetOverride) &&
    options.softBudgetOverride >= 400
  ) {
    return Math.min(learnedCapped, Math.floor(options.softBudgetOverride))
  }
  return learnedCapped
}
export function computeAutoCompactTriggerTokens(input: AutoCompactThresholdInput): number {
  const W = Math.max(64, Math.floor(input.contextWindowTokens))
  const ratio =
    input.thresholdRatio !== undefined &&
    Number.isFinite(input.thresholdRatio) &&
    input.thresholdRatio > 0 &&
    input.thresholdRatio <= 1
      ? input.thresholdRatio
      : AUTO_COMPACT_THRESHOLD_RATIO
  const ratioBound = Math.floor(W * ratio)
  const maxOutput = Math.max(
    0,
    Math.floor(input.maxOutputTokens ?? DEFAULT_AUTO_COMPACT_MAX_OUTPUT_TOKENS)
  )
  const safetyReserve = Math.max(
    0,
    Math.floor(input.safetyReserveTokens ?? DEFAULT_AUTO_COMPACT_SAFETY_RESERVE_TOKENS)
  )
  const combinedWindowBound = W - maxOutput - safetyReserve
  if (combinedWindowBound <= 0) return Math.max(64, Math.min(ratioBound, Math.floor(W * 0.5)))
  return Math.max(64, Math.min(ratioBound, combinedWindowBound))
}
export class CompactionCircuitBreaker {
  readonly maxConsecutiveFailures: number
  private _consecutiveFailures = 0
  constructor(maxConsecutiveFailures: number = AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES) {
    this.maxConsecutiveFailures = Math.max(1, Math.floor(maxConsecutiveFailures))
  }
  get consecutiveFailures(): number {
    return this._consecutiveFailures
  }
  isOpen(): boolean {
    return this._consecutiveFailures >= this.maxConsecutiveFailures
  }
  canAttempt(): boolean {
    return !this.isOpen()
  }
  recordSuccess(): void {
    this._consecutiveFailures = 0
  }
  recordFailure(): { readonly tripped: boolean; readonly consecutiveFailures: number } {
    this._consecutiveFailures += 1
    return { tripped: this.isOpen(), consecutiveFailures: this._consecutiveFailures }
  }
  reset(): void {
    this._consecutiveFailures = 0
  }
}
const CONTEXT_OVERFLOW_MESSAGE_RE =
  /prompt is too long|prompt exceeds|exceeds\s+max_(?:ctx|seq)|\bmax_ctx\b|\bmax_seq\b|max_model_len|sequence length|max(?:imum)?\s+seq(?:uence)?|context length|maximum context|too many tokens|exceeds.*(?:context|sequence|token|window|limit)|context_length_exceeded|kv\s*cache.*(?:full|overflow|exceeded)|input.*too long/i
const EXPLICIT_CONTEXT_LIMIT_RE =
  /(?:max_ctx|max_seq|max_model_len|maximum context length(?:\s+is)?|context length(?:\s+is)?)\s*(?:=|:|\s)\s*(\d{4,7})\b/i
export function parseExplicitContextLimitFromError(message: string): number | undefined {
  const match = EXPLICIT_CONTEXT_LIMIT_RE.exec(message)
  if (!match?.[1]) return undefined
  const parsed = Number.parseInt(match[1], 10)
  return Number.isFinite(parsed) && parsed >= 2_048 ? parsed : undefined
}
export function isContextOverflowError(err: {
  readonly status?: number | undefined
  readonly message: string
}): boolean {
  if (err.status === 413) return true
  if (err.status === 400 || err.status === 422 || err.status === undefined) {
    return CONTEXT_OVERFLOW_MESSAGE_RE.test(err.message)
  }
  return false
}
