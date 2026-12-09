import * as Schema from "effect/Schema"
import { redactFleetSecrets } from "./desktop-host-telemetry.ts"
import type { OpenAgentsMode } from "./openagents-mode.ts"

/**
 * Unified OpenAgents `Local <-> Cloud` Thread Handoff, Selective Promotion,
 * Offline Hydration & Opt-In Cloud Escalation Contracts (#14603 U3).
 *
 * Pure TypeScript / Effect Schema mirror of `#authority runtime/agent/mode-authority.coax`:
 *   - `oa_mode_admit_local_to_cloud_promote`
 *   - `oa_mode_admit_local_to_cloud_promotion_v1`
 *   - `oa_mode_admit_opt_in_cloud_escalation`
 *
 * Strictly USD credits only (`costUsdMicros` / `$X.XX`); zero Bitcoin/sats/Wallet UI strings.
 */

export const OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID =
  "openagents.handoff.local_to_cloud.v1" as const
export const OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_RECEIPT_SCHEMA_ID =
  "openagents.handoff.local_to_cloud.receipt.v1" as const
export const OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_SCHEMA_ID =
  "openagents.handoff.cloud_to_local.v1" as const
export const OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID =
  "openagents.handoff.cloud_to_local.bundle.v1" as const
export const OPENAGENTS_HANDOFF_LEDGER_TOOL_NAME =
  "openagents_q_symbolic_ledger_handoff" as const
export const OPENAGENTS_HANDOFF_PROJECT_CONTEXT_TOOL_NAME =
  "openagents_project_context_handoff" as const

export const HANDOFF_CONFIDENCE_BPS_MAX = 10_000 as const

export const HandoffSymbolicSubgoalStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "verified_locked"
])
export type HandoffSymbolicSubgoalStatus = typeof HandoffSymbolicSubgoalStatusSchema.Type

/**
 * Browser-safe Effect Schema structurally identical to `QSymbolicStateLedgerSchema`
 * (`packages/agent/src/q/symbolicLedger.ts`) so `QSymbolicStateLedger` snapshots travel
 * losslessly across `Local <-> Cloud` handoff boundaries.
 */
export const HandoffSymbolicStateLedgerSchema = Schema.Struct({
  goalContract: Schema.Struct({
    verbatimPrompt: Schema.String,
    acceptanceChecks: Schema.Array(Schema.String)
  }),
  compactionImmuneConstraints: Schema.Array(
    Schema.Struct({
      scopePath: Schema.String,
      rule: Schema.String
    })
  ),
  confirmedInvariants: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      fact: Schema.String,
      witnessSeq: Schema.Number
    })
  ),
  activeHypotheses: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      claim: Schema.String,
      distinguishingProbe: Schema.optional(Schema.String)
    })
  ),
  falsifiedDeadEnds: Schema.Array(
    Schema.Struct({
      approachSignature: Schema.String,
      counterexampleSummary: Schema.String,
      witnessSeq: Schema.Number
    })
  ),
  subgoals: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      verifyCommand: Schema.String,
      status: HandoffSymbolicSubgoalStatusSchema,
      lockedAtSeq: Schema.optional(Schema.Number)
    })
  )
})
export type HandoffSymbolicStateLedger = typeof HandoffSymbolicStateLedgerSchema.Type

export const HandoffMessageRoleSchema = Schema.Literals(["user", "assistant", "system"])
export type HandoffMessageRole = typeof HandoffMessageRoleSchema.Type

export const HandoffMessageSchema = Schema.Struct({
  id: Schema.String,
  role: HandoffMessageRoleSchema,
  content: Schema.String,
  createdAtMs: Schema.Number
})
export type HandoffMessage = typeof HandoffMessageSchema.Type

export const HandoffProjectContextSchema = Schema.Struct({
  projectId: Schema.optional(Schema.String),
  name: Schema.String,
  instructions: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String)
})
export type HandoffProjectContext = typeof HandoffProjectContextSchema.Type

export const HandoffPreviewSummarySchema = Schema.Struct({
  selectedMessageCount: Schema.Number,
  totalChars: Schema.Number,
  redactedSecretCount: Schema.Number,
  includesSymbolicLedger: Schema.Boolean,
  includesProjectContext: Schema.Boolean,
  previewLines: Schema.Array(Schema.String)
})
export type HandoffPreviewSummary = typeof HandoffPreviewSummarySchema.Type

export const LocalToCloudPromotionRequestV1Schema = Schema.Struct({
  schema: Schema.optional(Schema.Literal(OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID)),
  localThreadId: Schema.String,
  title: Schema.optional(Schema.String),
  explicitUserConfirmed: Schema.Boolean,
  hasAuthenticatedSession: Schema.Boolean,
  offlineForced: Schema.optional(Schema.Boolean),
  messageIds: Schema.Array(Schema.String),
  messages: Schema.Array(HandoffMessageSchema),
  includeSymbolicLedger: Schema.Boolean,
  symbolicLedger: Schema.optional(HandoffSymbolicStateLedgerSchema),
  includeProjectContext: Schema.Boolean,
  projectContext: Schema.optional(HandoffProjectContextSchema),
  previewSummary: Schema.optional(HandoffPreviewSummarySchema),
  maxUsdCostMicros: Schema.Number,
  estimatedCostUsdMicros: Schema.optional(Schema.Number),
  balanceUsdMicros: Schema.optional(Schema.Number),
  idempotencyKey: Schema.optional(Schema.String)
})
export type LocalToCloudPromotionRequestV1 = typeof LocalToCloudPromotionRequestV1Schema.Type

export const LocalToCloudPromotionReceiptV1Schema = Schema.Struct({
  schema: Schema.Literal(OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_RECEIPT_SCHEMA_ID),
  ok: Schema.Boolean,
  cloudConversationId: Schema.String,
  localThreadId: Schema.String,
  mode: Schema.Literal("cloud"),
  uploadedMessageIds: Schema.Array(Schema.String),
  redactedSecretCount: Schema.Number,
  symbolicLedgerPreserved: Schema.Boolean,
  projectContextIncluded: Schema.Boolean,
  previewSummary: HandoffPreviewSummarySchema,
  maxUsdCostMicros: Schema.Number,
  estimatedCostUsdMicros: Schema.Number,
  balanceUsdMicros: Schema.Number,
  balanceUsdFormatted: Schema.String,
  promotedAtMs: Schema.Number
})
export type LocalToCloudPromotionReceiptV1 = typeof LocalToCloudPromotionReceiptV1Schema.Type

export const CloudToLocalHydrationRequestV1Schema = Schema.Struct({
  schema: Schema.optional(Schema.Literal(OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_SCHEMA_ID)),
  cloudConversationId: Schema.String,
  localThreadId: Schema.optional(Schema.String),
  includeSymbolicLedger: Schema.optional(Schema.Boolean)
})
export type CloudToLocalHydrationRequestV1 = typeof CloudToLocalHydrationRequestV1Schema.Type

export const CloudToLocalHydrationBundleV1Schema = Schema.Struct({
  schema: Schema.Literal(OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID),
  cloudConversationId: Schema.String,
  localThreadId: Schema.String,
  title: Schema.String,
  mode: Schema.Literal("local"),
  costUsdMicros: Schema.Literal(0),
  offlineCapable: Schema.Literal(true),
  messages: Schema.Array(HandoffMessageSchema),
  symbolicLedger: Schema.optional(HandoffSymbolicStateLedgerSchema),
  projectContext: Schema.optional(HandoffProjectContextSchema),
  hydratedAtMs: Schema.Number
})
export type CloudToLocalHydrationBundleV1 = typeof CloudToLocalHydrationBundleV1Schema.Type

export const LocalToCloudPromotionVerdictSchema = Schema.Literals([
  "allow",
  "deny_auth",
  "deny_confirm",
  "deny_offline",
  "deny_empty",
  "deny_cap",
  "deny_insufficient",
  "deny_invalid"
])
export type LocalToCloudPromotionVerdict = typeof LocalToCloudPromotionVerdictSchema.Type

export const OptInCloudEscalationVerdictSchema = Schema.Literals([
  "allow",
  "stay_local",
  "deny_disabled",
  "deny_auth",
  "deny_offline",
  "deny_cap",
  "deny_insufficient",
  "deny_invalid"
])
export type OptInCloudEscalationVerdict = typeof OptInCloudEscalationVerdictSchema.Type

export function formatHandoffUsdMicros(micros: number): string {
  const safe = Number.isFinite(micros) && micros > 0 ? micros : 0
  return `$${(safe / 1_000_000).toFixed(2)}`
}

const isNonNegativeInt = (v: number): boolean =>
  typeof v === "number" && Number.isFinite(v) && Number.isInteger(v) && v >= 0

const EXTRA_HANDOFF_SECRET_PATTERNS: ReadonlyArray<{
  readonly re: RegExp
  readonly replacement: string
}> = [
  { re: /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g, replacement: "[REDACTED_AWS_KEY]" },
  { re: /\bpfct_[A-Za-z0-9._~+=-]{6,}/gi, replacement: "[REDACTED_PASSKEY]" },
  {
    re: /(\b(?:[A-Z0-9_]*?(?:PRIVATE_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN|API_TOKEN|CLIENT_SECRET|SIGNING_KEY))\s*[:=]\s*["']?)([^\s"'`;,\r\n]{6,})(["']?)/gi,
    replacement: "$1[REDACTED]$3"
  }
]

export interface HandoffTextScrubResult {
  readonly text: string
  readonly redactedCount: number
}

/**
 * Browser-safe outbound secret scrubber for Local -> Cloud handoff previews & payloads.
 * Complements server/desktop `scrubSplitEgressText` (`packages/agent/src/q/secretScrubber.ts`).
 */
export function scrubHandoffText(input: string): HandoffTextScrubResult {
  if (!input || input.length === 0) {
    return { text: input, redactedCount: 0 }
  }
  let redactedCount = 0
  let out = redactFleetSecrets(input)
  if (out !== input) {
    const matches = out.match(/\[REDACTED(?:_PEM_KEY)?\]/g)
    redactedCount += matches ? matches.length : 1
  }
  for (const pat of EXTRA_HANDOFF_SECRET_PATTERNS) {
    out = out.replace(pat.re, (...args) => {
      redactedCount += 1
      if (pat.replacement.includes("$1")) {
        const g1 = String(args[1] ?? "")
        const g3 = String(args[3] ?? "")
        return `${g1}[REDACTED]${g3}`
      }
      return pat.replacement
    })
  }
  return { text: out, redactedCount }
}

export function scrubHandoffSymbolicLedger(
  ledger: HandoffSymbolicStateLedger,
  scrubFn: (input: string) => HandoffTextScrubResult = scrubHandoffText
): { readonly ledger: HandoffSymbolicStateLedger; readonly redactedCount: number } {
  let total = 0
  const scrub = (s: string): string => {
    const res = scrubFn(s)
    total += res.redactedCount
    return res.text
  }
  const scrubbed: HandoffSymbolicStateLedger = {
    goalContract: {
      verbatimPrompt: scrub(ledger.goalContract.verbatimPrompt),
      acceptanceChecks: ledger.goalContract.acceptanceChecks.map(scrub)
    },
    compactionImmuneConstraints: ledger.compactionImmuneConstraints.map((c) => ({
      scopePath: scrub(c.scopePath),
      rule: scrub(c.rule)
    })),
    confirmedInvariants: ledger.confirmedInvariants.map((inv) => ({
      id: inv.id,
      fact: scrub(inv.fact),
      witnessSeq: inv.witnessSeq
    })),
    activeHypotheses: ledger.activeHypotheses.map((h) => ({
      id: h.id,
      claim: scrub(h.claim),
      ...(h.distinguishingProbe !== undefined
        ? { distinguishingProbe: scrub(h.distinguishingProbe) }
        : {})
    })),
    falsifiedDeadEnds: ledger.falsifiedDeadEnds.map((d) => ({
      approachSignature: scrub(d.approachSignature),
      counterexampleSummary: scrub(d.counterexampleSummary),
      witnessSeq: d.witnessSeq
    })),
    subgoals: ledger.subgoals.map((sg) => ({
      id: sg.id,
      title: scrub(sg.title),
      verifyCommand: scrub(sg.verifyCommand),
      status: sg.status,
      ...(sg.lockedAtSeq !== undefined ? { lockedAtSeq: sg.lockedAtSeq } : {})
    }))
  }
  return { ledger: scrubbed, redactedCount: total }
}

export function scrubHandoffProjectContext(
  ctx: HandoffProjectContext,
  scrubFn: (input: string) => HandoffTextScrubResult = scrubHandoffText
): { readonly projectContext: HandoffProjectContext; readonly redactedCount: number } {
  let total = 0
  const scrub = (s: string): string => {
    const res = scrubFn(s)
    total += res.redactedCount
    return res.text
  }
  return {
    projectContext: {
      ...(ctx.projectId !== undefined ? { projectId: ctx.projectId } : {}),
      name: scrub(ctx.name),
      ...(ctx.instructions !== undefined ? { instructions: scrub(ctx.instructions) } : {}),
      ...(ctx.cwd !== undefined ? { cwd: scrub(ctx.cwd) } : {}),
      ...(ctx.branch !== undefined ? { branch: scrub(ctx.branch) } : {})
    },
    redactedCount: total
  }
}

export interface BuildLocalToCloudPreviewResult {
  readonly selectedMessages: ReadonlyArray<HandoffMessage>
  readonly symbolicLedger: HandoffSymbolicStateLedger | undefined
  readonly projectContext: HandoffProjectContext | undefined
  readonly previewSummary: HandoffPreviewSummary
  readonly redactedSecretCount: number
}

/**
 * Selects only the explicitly chosen `messageIds`, scrubs all secrets from messages,
 * optional `QSymbolicStateLedger`, and optional project context, and produces a
 * deterministic user-facing confirmation preview summary before any cloud egress.
 */
export function buildLocalToCloudPreview(
  input: {
    readonly messageIds: ReadonlyArray<string>
    readonly messages: ReadonlyArray<HandoffMessage>
    readonly includeSymbolicLedger: boolean
    readonly symbolicLedger?: HandoffSymbolicStateLedger | undefined
    readonly includeProjectContext: boolean
    readonly projectContext?: HandoffProjectContext | undefined
  },
  scrubFn: (text: string) => HandoffTextScrubResult = scrubHandoffText
): BuildLocalToCloudPreviewResult {
  const wanted = new Set(input.messageIds.map((id) => id.trim()).filter(Boolean))
  let totalRedacted = 0
  let totalChars = 0
  const selectedMessages: Array<HandoffMessage> = []
  const previewLines: Array<string> = []

  for (const msg of input.messages) {
    if (!wanted.has(msg.id)) continue
    const scrubbed = scrubFn(msg.content)
    totalRedacted += scrubbed.redactedCount
    totalChars += scrubbed.text.length
    selectedMessages.push({
      id: msg.id,
      role: msg.role,
      content: scrubbed.text,
      createdAtMs: msg.createdAtMs
    })
    if (previewLines.length < 6) {
      const compact = scrubbed.text.replace(/\s+/g, " ").trim()
      const snippet = compact.length <= 120 ? compact : `${compact.slice(0, 117)}...`
      previewLines.push(`[${msg.role}] ${snippet}`)
    }
  }

  let symbolicLedger: HandoffSymbolicStateLedger | undefined
  if (input.includeSymbolicLedger && input.symbolicLedger) {
    const res = scrubHandoffSymbolicLedger(input.symbolicLedger, scrubFn)
    symbolicLedger = res.ledger
    totalRedacted += res.redactedCount
  }

  let projectContext: HandoffProjectContext | undefined
  if (input.includeProjectContext && input.projectContext) {
    const res = scrubHandoffProjectContext(input.projectContext, scrubFn)
    projectContext = res.projectContext
    totalRedacted += res.redactedCount
  }

  const previewSummary: HandoffPreviewSummary = {
    selectedMessageCount: selectedMessages.length,
    totalChars,
    redactedSecretCount: totalRedacted,
    includesSymbolicLedger: symbolicLedger !== undefined,
    includesProjectContext: projectContext !== undefined,
    previewLines
  }

  return {
    selectedMessages,
    symbolicLedger,
    projectContext,
    previewSummary,
    redactedSecretCount: totalRedacted
  }
}

export interface LocalToCloudPromotionAdmissionInput {
  readonly hasAuthenticatedSession: boolean
  readonly explicitUserConfirmed: boolean
  readonly offlineForced?: boolean | undefined
  readonly selectedMessageCount: number
  readonly balanceUsdMicros: number
  readonly estimatedCostUsdMicros: number
  readonly maxUsdCostMicros: number
}

export interface LocalToCloudPromotionAdmissionDecision {
  readonly allowed: boolean
  readonly verdict: LocalToCloudPromotionVerdict
  readonly httpStatus: 200 | 400 | 401 | 402 | 403
  readonly reason: string
  readonly balanceUsdFormatted: string
  readonly estimatedCostUsdFormatted: string
  readonly maxUsdCostFormatted: string
}

/**
 * Pure fail-closed admission check mirroring `#authority runtime/agent/mode-authority.coax`
 * (`oa_mode_admit_local_to_cloud_promote` + `oa_mode_admit_local_to_cloud_promotion_v1`).
 */
export function admitLocalToCloudPromotion(
  input: LocalToCloudPromotionAdmissionInput
): LocalToCloudPromotionAdmissionDecision {
  const balanceUsdFormatted = formatHandoffUsdMicros(input.balanceUsdMicros)
  const estimatedCostUsdFormatted = formatHandoffUsdMicros(input.estimatedCostUsdMicros)
  const maxUsdCostFormatted = formatHandoffUsdMicros(input.maxUsdCostMicros)

  if (
    !isNonNegativeInt(input.selectedMessageCount) ||
    !isNonNegativeInt(input.balanceUsdMicros) ||
    !isNonNegativeInt(input.estimatedCostUsdMicros) ||
    !isNonNegativeInt(input.maxUsdCostMicros)
  ) {
    return {
      allowed: false,
      verdict: "deny_invalid",
      httpStatus: 400,
      reason: "invalid_promotion_parameters",
      balanceUsdFormatted,
      estimatedCostUsdFormatted,
      maxUsdCostFormatted
    }
  }
  if (input.offlineForced === true) {
    return {
      allowed: false,
      verdict: "deny_offline",
      httpStatus: 403,
      reason: "offline_forced",
      balanceUsdFormatted,
      estimatedCostUsdFormatted,
      maxUsdCostFormatted
    }
  }
  if (input.hasAuthenticatedSession !== true) {
    return {
      allowed: false,
      verdict: "deny_auth",
      httpStatus: 401,
      reason: "authenticated_session_required",
      balanceUsdFormatted,
      estimatedCostUsdFormatted,
      maxUsdCostFormatted
    }
  }
  if (input.explicitUserConfirmed !== true) {
    return {
      allowed: false,
      verdict: "deny_confirm",
      httpStatus: 403,
      reason: "explicit_user_confirmation_required",
      balanceUsdFormatted,
      estimatedCostUsdFormatted,
      maxUsdCostFormatted
    }
  }
  if (input.selectedMessageCount === 0) {
    return {
      allowed: false,
      verdict: "deny_empty",
      httpStatus: 400,
      reason: "at_least_one_message_required",
      balanceUsdFormatted,
      estimatedCostUsdFormatted,
      maxUsdCostFormatted
    }
  }
  if (input.estimatedCostUsdMicros > input.maxUsdCostMicros) {
    return {
      allowed: false,
      verdict: "deny_cap",
      httpStatus: 402,
      reason: "usd_spend_cap_exceeded",
      balanceUsdFormatted,
      estimatedCostUsdFormatted,
      maxUsdCostFormatted
    }
  }
  if (input.balanceUsdMicros < input.estimatedCostUsdMicros) {
    return {
      allowed: false,
      verdict: "deny_insufficient",
      httpStatus: 402,
      reason: "insufficient_usd_credits",
      balanceUsdFormatted,
      estimatedCostUsdFormatted,
      maxUsdCostFormatted
    }
  }
  return {
    allowed: true,
    verdict: "allow",
    httpStatus: 200,
    reason: "local_to_cloud_promotion_admitted",
    balanceUsdFormatted,
    estimatedCostUsdFormatted,
    maxUsdCostFormatted
  }
}

export interface OptInCloudEscalationInput {
  readonly mode: OpenAgentsMode | string
  readonly explicitEscalationEnabled: boolean
  readonly hasAuth: boolean
  readonly localConfidenceBps: number
  readonly minLocalConfidenceBps: number
  readonly expectedLossLocalMicros: number
  readonly expectedLossCloudMicros: number
  readonly balanceUsdMicros: number
  readonly estimatedCostUsdMicros: number
  readonly maxUsdCostMicros?: number | undefined
  readonly offlineForced?: boolean | undefined
}

export interface OptInCloudEscalationDecision {
  readonly allowed: boolean
  readonly shouldEscalate: boolean
  readonly verdict: OptInCloudEscalationVerdict
  readonly reason: string
  readonly balanceUsdFormatted: string
  readonly estimatedCostUsdFormatted: string
}

/**
 * Pure opt-in `Local -> Cloud` escalation evaluator mirroring
 * `#authority runtime/agent/mode-authority.coax` (`oa_mode_admit_opt_in_cloud_escalation`).
 *
 * Guarantees:
 * - Zero silent egress in `local` mode (`explicitEscalationEnabled` MUST be `true`).
 * - Escalates from `local` ONLY when `localConfidenceBps < minLocalConfidenceBps` AND
 *   calibrated expected total loss `L(cloud) < L(local)`.
 * - Enforces USD-credits-only spend cap and balance floor (`costUsdMicros`).
 */
export function admitOptInCloudEscalation(
  input: OptInCloudEscalationInput
): OptInCloudEscalationDecision {
  const balanceUsdFormatted = formatHandoffUsdMicros(input.balanceUsdMicros)
  const estimatedCostUsdFormatted = formatHandoffUsdMicros(input.estimatedCostUsdMicros)
  const hasSpendCap = input.maxUsdCostMicros !== undefined
  const capVal = input.maxUsdCostMicros ?? 0

  if (
    (input.mode !== "local" && input.mode !== "cloud") ||
    !isNonNegativeInt(input.localConfidenceBps) ||
    input.localConfidenceBps > HANDOFF_CONFIDENCE_BPS_MAX ||
    !isNonNegativeInt(input.minLocalConfidenceBps) ||
    input.minLocalConfidenceBps > HANDOFF_CONFIDENCE_BPS_MAX ||
    !isNonNegativeInt(input.expectedLossLocalMicros) ||
    !isNonNegativeInt(input.expectedLossCloudMicros) ||
    !isNonNegativeInt(input.balanceUsdMicros) ||
    !isNonNegativeInt(input.estimatedCostUsdMicros) ||
    (hasSpendCap && !isNonNegativeInt(capVal))
  ) {
    return {
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_invalid",
      reason: "invalid_escalation_parameters",
      balanceUsdFormatted,
      estimatedCostUsdFormatted
    }
  }
  if (input.offlineForced === true) {
    return {
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_offline",
      reason: "offline_forced",
      balanceUsdFormatted,
      estimatedCostUsdFormatted
    }
  }
  if (input.mode === "local" && input.explicitEscalationEnabled !== true) {
    return {
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_disabled",
      reason: "local_escalation_disabled",
      balanceUsdFormatted,
      estimatedCostUsdFormatted
    }
  }
  if (input.hasAuth !== true) {
    return {
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_auth",
      reason: "authenticated_session_required",
      balanceUsdFormatted,
      estimatedCostUsdFormatted
    }
  }
  if (input.mode === "local") {
    if (input.localConfidenceBps >= input.minLocalConfidenceBps) {
      return {
        allowed: false,
        shouldEscalate: false,
        verdict: "stay_local",
        reason: "local_confidence_sufficient",
        balanceUsdFormatted,
        estimatedCostUsdFormatted
      }
    }
    if (input.expectedLossCloudMicros >= input.expectedLossLocalMicros) {
      return {
        allowed: false,
        shouldEscalate: false,
        verdict: "stay_local",
        reason: "cloud_expected_loss_not_lower",
        balanceUsdFormatted,
        estimatedCostUsdFormatted
      }
    }
  }
  if (hasSpendCap && input.estimatedCostUsdMicros > capVal) {
    return {
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_cap",
      reason: "usd_spend_cap_exceeded",
      balanceUsdFormatted,
      estimatedCostUsdFormatted
    }
  }
  if (input.balanceUsdMicros < input.estimatedCostUsdMicros) {
    return {
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_insufficient",
      reason: "insufficient_usd_credits",
      balanceUsdFormatted,
      estimatedCostUsdFormatted
    }
  }
  return {
    allowed: true,
    shouldEscalate: true,
    verdict: "allow",
    reason: input.mode === "cloud" ? "cloud_mode_admitted" : "opt_in_cloud_escalation_admitted",
    balanceUsdFormatted,
    estimatedCostUsdFormatted
  }
}
