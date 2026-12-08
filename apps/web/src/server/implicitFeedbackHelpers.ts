import { randomBytes } from "node:crypto"
import { Effect, Schema } from "effect"
import {
  scanMemoryWriteForSecrets,
  type MemoryApplicabilityPredicate,
  type MemoryFactRecord,
  type MemoryGeneralizationScope,
  type MemoryScope,
  type MemoryTurnContextDescriptor
} from "@openagentsinc/shared/memory-ledger.ts"
import type { MemoryLedgerStoreError } from "./MemoryLedgerStore.ts"

export const HUMAN_TAKEOVER_WINDOW_MS = 15 * 60 * 1_000
export const AMBIENT_ENGAGEMENT_WINDOW_MS = 30 * 60 * 1_000
export const AMBIENT_BACKOFF_COOLDOWN_MS = 24 * 60 * 60 * 1_000
export const DEFAULT_CONSOLIDATION_PROMOTION_THRESHOLD = 3
export const DEFAULT_HARVEST_QUEUE_CAPACITY = 256
export const DEFAULT_HARVEST_BATCH_SIZE = 16

export class ImplicitFeedbackHarvesterError extends Schema.TaggedError<ImplicitFeedbackHarvesterError>()(
  "ImplicitFeedbackHarvesterError",
  {
    code: Schema.Literals([
      "opt_in_disabled",
      "secret_detected",
      "invalid_input",
      "queue_full",
      "memory_write_failed",
      "not_found"
    ]),
    status: Schema.Number,
    message: Schema.String,
    rule: Schema.optional(Schema.String),
    field: Schema.optional(Schema.String)
  }
) {}

export interface RecordDraftEditDiffInput {
  readonly accountId: string
  readonly teamId: string
  readonly operatorId: string
  readonly scope?: MemoryScope | undefined
  readonly ownerKey?: string | undefined
  readonly contextSnapshot: string
  readonly agentDraft: string
  readonly humanFinal: string
  readonly turnContext: MemoryTurnContextDescriptor
  readonly inferredDeltaReason?: string | undefined
  readonly ruleTextOverride?: string | undefined
  readonly confidence?: number | undefined
  readonly sourceRef?: string | undefined
  readonly nowMs?: number | undefined
  readonly async?: boolean | undefined
}

export interface RecordActionCardFeedbackInput {
  readonly accountId: string
  readonly teamId: string
  readonly operatorId: string
  readonly scope?: MemoryScope | undefined
  readonly ownerKey?: string | undefined
  readonly checkpointId: string
  readonly toolName: string
  readonly target: string
  readonly semanticInput: Record<string, unknown>
  readonly resolvedAudience: "internal" | "world"
  readonly resolverRole: string
  readonly outcome: "rejected" | "edited"
  readonly rejectionReason?: string | undefined
  readonly editedSemanticInput?: Record<string, unknown> | undefined
  readonly channelId?: string | undefined
  readonly taskKind?: string | undefined
  readonly confidence?: number | undefined
  readonly nowMs?: number | undefined
  readonly async?: boolean | undefined
}

export interface RecordHumanTakeoverInput {
  readonly accountId: string
  readonly teamId: string
  readonly operatorId: string
  readonly scope?: MemoryScope | undefined
  readonly ownerKey?: string | undefined
  readonly threadRef: string
  readonly channelId?: string | undefined
  readonly threadContext: string
  readonly operatorTurn: string
  readonly operatorTurnAtMs: number
  readonly humanTakeoverMsg: string
  readonly humanTakeoverAtMs?: number | undefined
  readonly humanRole?: string | undefined
  readonly surface?: string | undefined
  readonly taskKind?: string | undefined
  readonly async?: boolean | undefined
}

export interface RecordAmbientInterjectionOutcomeInput {
  readonly accountId: string
  readonly teamId: string
  readonly operatorId: string
  readonly scope?: MemoryScope | undefined
  readonly ownerKey?: string | undefined
  readonly channelId: string
  readonly messageRef: string
  readonly triageScore: number
  readonly matchedGoalId?: string | undefined
  readonly postedAtMs: number
  readonly checkedAtMs?: number | undefined
  readonly reactionsCount: number
  readonly repliesCount: number
  readonly async?: boolean | undefined
}

export interface GoldPreferencePair {
  readonly pairId: string
  readonly teamId: string
  readonly operatorId: string
  readonly eventId: string
  readonly contextSnapshot: string
  readonly chosen: string
  readonly rejected: string
  readonly unifiedDiff: string
  readonly inferredDeltaReason: string
  readonly turnContext: MemoryTurnContextDescriptor
  readonly createdMs: number
}

export interface ContextBankCandidate {
  readonly candidateId: string
  readonly teamId: string
  readonly operatorId: string
  readonly eventId: string
  readonly threadRef: string
  readonly threadContext: string
  readonly operatorTurn: string
  readonly realHumanMessage: string
  readonly takeoverLatencyMs: number
  readonly createdMs: number
}

export interface AmbientChannelBackoffState {
  readonly operatorId: string
  readonly channelId: string
  readonly ignoredAmbientStreak: number
  readonly thresholdDelta: number
  readonly downgradeToInternalOnly: boolean
  readonly backoffUntilMs?: number | undefined
  readonly lastOutcome: "ignored" | "engaged"
  readonly updatedMs: number
}

export interface ImplicitFeedbackRecord {
  readonly eventId: string
  readonly teamId: string
  readonly operatorId: string
  readonly kind:
    | "implicit_draft_diff"
    | "implicit_action_rejection"
    | "implicit_human_takeover"
    | "implicit_ambient_silence"
  readonly summary: string
  readonly ruleThemeKey?: string | undefined
  readonly distilledFactId?: string | undefined
  readonly distilledFactKey?: string | undefined
  readonly predicate?: MemoryApplicabilityPredicate | undefined
  readonly unifiedDiff?: string | undefined
  readonly inferredDeltaReason?: string | undefined
  readonly preferencePairId?: string | undefined
  readonly contextBankCandidateId?: string | undefined
  readonly ambientOutcome?: "ignored" | "engaged" | undefined
  readonly supersededByMemoryId?: string | undefined
  readonly createdMs: number
}

export interface HarvestSignalReceipt {
  readonly accepted: boolean
  readonly queued: boolean
  readonly eventId: string
  readonly reason?: string | undefined
  readonly event?: ImplicitFeedbackRecord | undefined
  readonly fact?: MemoryFactRecord | undefined
  readonly preferencePair?: GoldPreferencePair | undefined
  readonly contextBankCandidate?: ContextBankCandidate | undefined
  readonly ambientState?: AmbientChannelBackoffState | undefined
}

export interface PromotedLearningRecord {
  readonly themeKey: string
  readonly promotedFact: MemoryFactRecord
  readonly supersededRuleFactIds: ReadonlyArray<string>
  readonly supersededEventIds: ReadonlyArray<string>
  readonly evidenceCount: number
}

export interface MemoryContradictionEscalation {
  readonly escalationId: string
  readonly interactionId: string
  readonly teamId: string
  readonly operatorId: string
  readonly scope: MemoryScope
  readonly ownerKey: string
  readonly key: string
  readonly title: string
  readonly prompt: string
  readonly conflictingFactIds: ReadonlyArray<string>
  readonly conflictingTexts: ReadonlyArray<string>
  readonly choices: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly recommended?: boolean | undefined
  }>
  readonly routedToAttentionInbox: boolean
  readonly createdMs: number
}

export interface ConsolidateWeeklyLearningsInput {
  readonly accountId: string
  readonly teamId: string
  readonly operatorId: string
  readonly scope?: MemoryScope | undefined
  readonly ownerKey?: string | undefined
  readonly projectId?: string | undefined
  readonly promotionThreshold?: number | undefined
}

export interface WeeklyConsolidationReport {
  readonly teamId: string
  readonly operatorId: string
  readonly ranAtMs: number
  readonly conflictGroupsScanned: number
  readonly promotedRules: ReadonlyArray<PromotedLearningRecord>
  readonly escalations: ReadonlyArray<MemoryContradictionEscalation>
}

export interface AdjustRuleScopeInput {
  readonly accountId: string
  readonly scope: MemoryScope
  readonly ownerKey?: string | undefined
  readonly key: string
  readonly currentText: string
  readonly currentPredicate: MemoryApplicabilityPredicate
  readonly direction: "narrow" | "broaden"
}

export interface ImplicitFeedbackHarvesterOptions {
  readonly defaultOptInTeams?: ReadonlyArray<string> | undefined
  readonly queueCapacity?: number | undefined
  readonly batchSize?: number | undefined
}

export const makeHarvestId = (prefix: string): string =>
  `${prefix}_${randomBytes(6).toString("hex")}`

export const slugHarvestToken = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "general"

const countWords = (text: string): number => {
  const matches = text.trim().match(/\S+/g)
  return matches ? matches.length : 0
}

export const computeUnifiedDraftDiff = (
  agentDraft: string,
  humanFinal: string
): string => {
  const beforeLines = agentDraft.replace(/\r\n/g, "\n").split("\n")
  const afterLines = humanFinal.replace(/\r\n/g, "\n").split("\n")
  const out: Array<string> = [
    "--- agent_draft",
    "+++ human_final",
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`
  ]
  const maxLen = Math.max(beforeLines.length, afterLines.length)
  for (let i = 0; i < maxLen; i++) {
    const b = beforeLines[i]
    const a = afterLines[i]
    if (b === a && b !== undefined) {
      out.push(` ${b}`)
    } else {
      if (b !== undefined) out.push(`-${b}`)
      if (a !== undefined) out.push(`+${a}`)
    }
  }
  return out.join("\n")
}

export interface DistilledDraftDelta {
  readonly themeKey: string
  readonly ruleText: string
  readonly inferredWhy: string
  readonly confidence: number
}

export const distillDraftEditDelta = (params: {
  readonly agentDraft: string
  readonly humanFinal: string
  readonly turnContext: MemoryTurnContextDescriptor
  readonly inferredDeltaReason?: string | undefined
  readonly ruleTextOverride?: string | undefined
  readonly confidence?: number | undefined
}): DistilledDraftDelta => {
  const draftWords = countWords(params.agentDraft)
  const finalWords = countWords(params.humanFinal)
  const audienceLabel = params.turnContext.audienceTags[0] ?? "this audience"
  const taskLabel = params.turnContext.taskKind ?? "this task"
  const surfaceLabel = params.turnContext.surface ?? "this surface"

  const ratio = draftWords > 0 ? finalWords / draftWords : 1
  const humanUsesBullets = /(?:^|\n)\s*[-*•]\s+/m.test(params.humanFinal)
  const draftUsedBullets = /(?:^|\n)\s*[-*•]\s+/m.test(params.agentDraft)

  let themeKey = "draft_style_adjustment"
  let defaultWhy = `Human revised draft for ${audienceLabel} (${taskLabel} on ${surfaceLabel}).`
  let defaultRule = `Match human-edited framing for ${audienceLabel} ${taskLabel} on ${surfaceLabel}.`
  let defaultConfidence = 0.78

  if (draftWords >= 15 && ratio <= 0.65) {
    themeKey = "concise_brevity"
    defaultWhy =
      params.inferredDeltaReason?.trim() ||
      `Human condensed draft from ${draftWords} to ${finalWords} words for ${audienceLabel} ${taskLabel}; prefer concise summary.`
    defaultRule = humanUsesBullets
      ? `Keep ${taskLabel} updates for ${audienceLabel} concise using brief scannable bullets (decision and key facts up front).`
      : `Keep ${taskLabel} updates for ${audienceLabel} concise and direct (${finalWords} words max; lead with key outcome).`
    defaultConfidence = 0.84
  } else if (humanUsesBullets && !draftUsedBullets) {
    themeKey = "bullet_structure"
    defaultWhy =
      params.inferredDeltaReason?.trim() ||
      `Human reformatted prose into concise bullets for ${audienceLabel} ${taskLabel}.`
    defaultRule = `Format ${taskLabel} for ${audienceLabel} as crisp bullet points instead of narrative paragraphs.`
    defaultConfidence = 0.8
  } else if (draftWords > 0 && ratio >= 1.5) {
    themeKey = "add_detail"
    defaultWhy =
      params.inferredDeltaReason?.trim() ||
      `Human expanded draft from ${draftWords} to ${finalWords} words for ${audienceLabel} ${taskLabel}.`
    defaultRule = `Include thorough technical detail and evidence for ${audienceLabel} ${taskLabel}.`
    defaultConfidence = 0.76
  } else if (params.inferredDeltaReason && params.inferredDeltaReason.trim().length > 0) {
    themeKey = slugHarvestToken(params.inferredDeltaReason)
    defaultWhy = params.inferredDeltaReason.trim()
    defaultRule = `${defaultWhy} (applies to ${audienceLabel} ${taskLabel}).`
    defaultConfidence = 0.78
  }

  return {
    themeKey,
    ruleText: params.ruleTextOverride?.trim() || defaultRule,
    inferredWhy: params.inferredDeltaReason?.trim() || defaultWhy,
    confidence: params.confidence ?? defaultConfidence
  }
}

export const scanHarvestFieldsForSecrets = (
  fields: ReadonlyArray<readonly [string, string | undefined]>,
  predicate?: MemoryApplicabilityPredicate | undefined
): Effect.Effect<void, ImplicitFeedbackHarvesterError> => {
  for (const [field, value] of fields) {
    if (value === undefined || value.length === 0) continue
    const check = scanMemoryWriteForSecrets({ text: value })
    if (!check.ok) {
      return Effect.fail(
        new ImplicitFeedbackHarvesterError({
          code: "secret_detected",
          status: 400,
          field,
          rule: check.rule,
          message: `Secret material detected in implicit feedback field "${field}" (rule: ${check.rule}). Refusing to capture.`
        })
      )
    }
  }
  if (predicate !== undefined) {
    const predCheck = scanMemoryWriteForSecrets({ predicate })
    if (!predCheck.ok) {
      return Effect.fail(
        new ImplicitFeedbackHarvesterError({
          code: "secret_detected",
          status: 400,
          field: predCheck.field,
          rule: predCheck.rule,
          message: predCheck.reason
        })
      )
    }
  }
  return Effect.void
}

export const mapHarvestMemoryError = (
  err: MemoryLedgerStoreError
): ImplicitFeedbackHarvesterError =>
  new ImplicitFeedbackHarvesterError({
    code: err.code === "secret_detected" ? "secret_detected" : "memory_write_failed",
    status: err.status,
    message: err.message,
    ...(err.rule !== undefined ? { rule: err.rule } : {}),
    ...(err.field !== undefined ? { field: err.field } : {})
  })

export const computeAmbientBackoff = (
  operatorId: string,
  channelId: string,
  prevStreak: number,
  outcome: "ignored" | "engaged",
  nowMs: number
): AmbientChannelBackoffState => {
  const streak = outcome === "engaged" ? 0 : prevStreak + 1
  const thresholdDelta = streak === 1 ? 0.05 : streak === 2 ? 0.1 : streak >= 3 ? 0.2 : 0
  const downgradeToInternalOnly = streak >= 3
  return {
    operatorId,
    channelId,
    ignoredAmbientStreak: streak,
    thresholdDelta,
    downgradeToInternalOnly,
    ...(downgradeToInternalOnly ? { backoffUntilMs: nowMs + AMBIENT_BACKOFF_COOLDOWN_MS } : {}),
    lastOutcome: outcome,
    updatedMs: nowMs
  }
}

const SCOPE_ORDER: ReadonlyArray<MemoryGeneralizationScope> = [
  "narrow_instance",
  "predicate_scoped",
  "role_wide",
  "team_wide"
]

export const stepGeneralizationScope = (
  current: MemoryGeneralizationScope,
  direction: "narrow" | "broaden"
): MemoryGeneralizationScope => {
  const idx = SCOPE_ORDER.indexOf(current)
  if (direction === "narrow") {
    return SCOPE_ORDER[Math.max(0, idx - 1)]!
  }
  return SCOPE_ORDER[Math.min(SCOPE_ORDER.length - 1, idx + 1)]!
}
