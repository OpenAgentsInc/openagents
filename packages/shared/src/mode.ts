import * as Schema from "effect/Schema"

/**
 * Canonical Two-Track (`Local` vs. `Pro`) mode, egress policy, USD-credit, and
 * selective-sync schemas + pure TS parity evaluators matching:
 *   - `runtime/agent/mode-authority.coax` (`openagents.mode.state.v1`, `openagents.mode.capability.v1`)
 *   - `runtime/pay/usd-credit-policy.coax` (`openagents.pay.usd-credit.v1`)
 *   - `runtime/convex-sync/sync-egress-gate.coax` (`openagents.sync.promote.v1`)
 *
 * (#14459 Wave T1; audited in docs/audits/2026-12-07-local-vs-pro-two-track-architecture-audit.md)
 */

export const OA_SCHEMA_MODE_STATE = "openagents.mode.state.v1" as const
export const OA_SCHEMA_MODE_CAPABILITY = "openagents.mode.capability.v1" as const
export const OA_SCHEMA_USD_CREDIT = "openagents.pay.usd-credit.v1" as const
export const OA_SCHEMA_SYNC_PROMOTE = "openagents.sync.promote.v1" as const
export const OA_SCHEMA_AUDIO_TRANSCRIPT = "openagents.audio.transcript.v1" as const
export const OA_SCHEMA_AUDIO_JOB = "openagents.audio.job.v1" as const

export const USD_MICROS_PER_DOLLAR = 1_000_000 as const
export const USD_MS_PER_MINUTE = 60_000 as const
export const USD_CREDIT_TOPUP_PRESETS_USD = [10, 25, 50, 100] as const

import {
  AccountPlanSchema,
  isRecurringSubscriptionTier,
  normalizeAccountPlan,
  normalizeSubscriptionPlanId,
  RecurringSubscriptionTierSchema,
  SubscriptionPausedReasonSchema,
  SubscriptionPlanIdSchema,
  type AccountPlan,
  type RecurringSubscriptionTier,
  type SubscriptionPausedReason,
  type SubscriptionPlanId
} from "./subscriptionPlans.ts"

export const RuntimeTrackSchema = Schema.Literals(["local", "pro"])
export type RuntimeTrack = typeof RuntimeTrackSchema.Type

export {
  AccountPlanSchema,
  isRecurringSubscriptionTier,
  normalizeAccountPlan,
  normalizeSubscriptionPlanId,
  RecurringSubscriptionTierSchema,
  SubscriptionPausedReasonSchema,
  SubscriptionPlanIdSchema,
  type AccountPlan,
  type RecurringSubscriptionTier,
  type SubscriptionPausedReason,
  type SubscriptionPlanId
}

export const EgressPolicySchema = Schema.Literals([
  "strict_local",
  "local_with_byo",
  "pro_cloud"
])
export type EgressPolicy = typeof EgressPolicySchema.Type

export const OfflineSyncPreferenceSchema = Schema.Literals([
  "local_only",
  "selective",
  "all"
])
export type OfflineSyncPreference = typeof OfflineSyncPreferenceSchema.Type

export const ModeDecisionSchema = Schema.Literals(["allow", "ask", "deny"])
export type ModeDecision = typeof ModeDecisionSchema.Type

export const ModeCapabilitySchema = Schema.Literals([
  // Local capabilities (0..7)
  "local_inference",
  "local_audio",
  "local_project",
  "local_memory",
  "local_vault",
  "local_vm",
  "local_routine",
  "tailnet_owner",
  // Local-with-BYO capabilities (8..9)
  "byo_delegate",
  "byo_tunnel",
  // Pro capabilities (10..18)
  "cloud_inference",
  "cloud_audio",
  "cloud_sandbox",
  "cloud_tool",
  "convex_sync",
  "workos_refresh",
  "gcs_vault",
  "cloud_relay",
  "slack_hosted"
])
export type ModeCapability = typeof ModeCapabilitySchema.Type

export const ModeStateSchema = Schema.Struct({
  schema: Schema.optional(Schema.Literal(OA_SCHEMA_MODE_STATE)),
  track: RuntimeTrackSchema,
  egressPolicy: EgressPolicySchema,
  accountPlan: AccountPlanSchema,
  syncEnabled: Schema.Boolean,
  usdBalanceMicros: Schema.Number,
  offlineForced: Schema.Boolean
})
export type ModeState = typeof ModeStateSchema.Type

export const UsdWorkKindSchema = Schema.Literals([
  "inference",
  "sandbox",
  "audio",
  "voice_live",
  "slack"
])
export type UsdWorkKind = typeof UsdWorkKindSchema.Type

export const UsdCreditAdmissionSchema = Schema.Literals([
  "allow",
  "zero_local",
  "deny_insufficient",
  "deny_cap",
  "deny_invalid"
])
export type UsdCreditAdmission = typeof UsdCreditAdmissionSchema.Type

export const SyncScopeKindSchema = Schema.Literals([
  "conversation",
  "project",
  "memory",
  "transcript",
  "vault"
])
export type SyncScopeKind = typeof SyncScopeKindSchema.Type

export const SyncPromotionVerdictSchema = Schema.Literals([
  "allow",
  "deny_mode",
  "deny_consent",
  "deny_local_only",
  "deny_secret",
  "deny_scope"
])
export type SyncPromotionVerdict = typeof SyncPromotionVerdictSchema.Type

export const EncryptionTierSchema = Schema.Literals([
  "e2ee_pq",
  "pro_cloud_cmek",
  "pro_tee"
])
export type EncryptionTier = typeof EncryptionTierSchema.Type

export const EncryptionTierTransitionVerdictSchema = Schema.Literals([
  "allow",
  "deny_invalid_tier",
  "deny_downgrade_consent",
  "deny_tee_unattested"
])
export type EncryptionTierTransitionVerdict = typeof EncryptionTierTransitionVerdictSchema.Type

export const E2eeWriteVerdictSchema = Schema.Literals([
  "allow",
  "deny_invalid_tier",
  "deny_device_revoked",
  "deny_epoch_stale",
  "deny_plaintext_on_e2ee",
  "deny_secret"
])
export type E2eeWriteVerdict = typeof E2eeWriteVerdictSchema.Type

export const AudioModelTierSchema = Schema.Literals([
  "cohere-transcribe-2-nano",
  "cohere-transcribe-2-2b",
  "parakeet-tdt-0.6b-v3",
  "on-device",
  "gemini-4-live"
])
export type AudioModelTier = typeof AudioModelTierSchema.Type

export const AudioTranscriptSegmentSchema = Schema.Struct({
  startMs: Schema.Number,
  endMs: Schema.Number,
  text: Schema.String,
  speaker: Schema.optional(Schema.String)
})
export type AudioTranscriptSegment = typeof AudioTranscriptSegmentSchema.Type

export const AudioTranscriptRecordSchema = Schema.Struct({
  schema: Schema.optional(Schema.Literal(OA_SCHEMA_AUDIO_TRANSCRIPT)),
  transcriptId: Schema.String,
  mode: RuntimeTrackSchema,
  source: Schema.Literals(["dictation", "file", "meeting", "voice_live"]),
  modelTier: AudioModelTierSchema,
  language: Schema.String,
  text: Schema.String,
  segments: Schema.Array(AudioTranscriptSegmentSchema),
  durationMs: Schema.Number,
  costUsdMicros: Schema.Number,
  syncState: Schema.Literals(["local_only", "pending_sync", "synced"]),
  createdMs: Schema.Number
})
export type AudioTranscriptRecord = typeof AudioTranscriptRecordSchema.Type

export const SyncPromoteRequestSchema = Schema.Struct({
  schema: Schema.optional(Schema.Literal(OA_SCHEMA_SYNC_PROMOTE)),
  promotionId: Schema.String,
  scopeKind: SyncScopeKindSchema,
  itemIds: Schema.Array(Schema.String),
  explicitUserConsent: Schema.Boolean,
  secretScanClean: Schema.Boolean,
  idempotencyKey: Schema.String,
  createdMs: Schema.Number
})
export type SyncPromoteRequest = typeof SyncPromoteRequestSchema.Type

const LOCAL_CAPABILITIES = new Set<string>([
  "local_inference",
  "local_audio",
  "local_project",
  "local_memory",
  "local_vault",
  "local_vm",
  "local_routine",
  "tailnet_owner"
])

const BYO_CAPABILITIES = new Set<string>(["byo_delegate", "byo_tunnel"])

const METERED_PRO_CAPABILITIES = new Set<string>([
  "cloud_inference",
  "cloud_audio",
  "cloud_sandbox"
])

const ALL_PRO_CAPABILITIES = new Set<string>([
  "cloud_inference",
  "cloud_audio",
  "cloud_sandbox",
  "cloud_tool",
  "convex_sync",
  "workos_refresh",
  "gcs_vault",
  "cloud_relay",
  "slack_hosted"
])

const VALID_SYNC_SCOPES = new Set<string>([
  "conversation",
  "project",
  "memory",
  "transcript",
  "vault"
])

const VALID_USD_WORK_KINDS = new Set<string>([
  "inference",
  "sandbox",
  "audio",
  "voice_live",
  "slack"
])

export const DEFAULT_LOCAL_MODE_STATE: ModeState = {
  schema: OA_SCHEMA_MODE_STATE,
  track: "local",
  egressPolicy: "local_with_byo",
  accountPlan: "local",
  syncEnabled: false,
  usdBalanceMicros: 0,
  offlineForced: false
}

export function normalizeRuntimeTrack(raw: unknown): RuntimeTrack {
  return raw === "pro" ? "pro" : "local"
}

export function normalizeEgressPolicy(raw: unknown, track: RuntimeTrack): EgressPolicy {
  if (raw === "strict_local") return "strict_local"
  if (raw === "local_with_byo") return "local_with_byo"
  if (raw === "pro_cloud" && track === "pro") return "pro_cloud"
  return track === "pro" ? "pro_cloud" : "local_with_byo"
}

export function isMeteredProCapability(cap: ModeCapability): boolean {
  return METERED_PRO_CAPABILITIES.has(cap)
}

/**
 * Exact TS parity with `#authority runtime/agent/mode-authority.coax :: oa_mode_admit_capability`.
 */
export function admitModeCapability(input: {
  readonly track: RuntimeTrack | string
  readonly egressPolicy: EgressPolicy | string
  readonly capability: ModeCapability | string
  readonly hasProSession: boolean
  readonly creditUsdMicros: number
  readonly offlineForced: boolean
}): ModeDecision {
  const { track, egressPolicy, capability, hasProSession, creditUsdMicros, offlineForced } = input
  if (track !== "local" && track !== "pro") return "deny"
  if (
    egressPolicy !== "strict_local" &&
    egressPolicy !== "local_with_byo" &&
    egressPolicy !== "pro_cloud"
  ) {
    return "deny"
  }
  if (LOCAL_CAPABILITIES.has(capability)) {
    return "allow"
  }
  if (offlineForced) return "deny"
  if (BYO_CAPABILITIES.has(capability)) {
    return egressPolicy === "strict_local" ? "deny" : "allow"
  }
  if (!ALL_PRO_CAPABILITIES.has(capability)) {
    return "deny"
  }
  if (track !== "pro" || egressPolicy !== "pro_cloud" || !hasProSession) {
    return "deny"
  }
  if (
    METERED_PRO_CAPABILITIES.has(capability) &&
    (!Number.isFinite(creditUsdMicros) || creditUsdMicros <= 0)
  ) {
    return "deny"
  }
  return "allow"
}

/**
 * Exact TS parity with `#authority runtime/agent/mode-authority.coax :: oa_mode_allow_cost`.
 */
export function allowModeCost(
  track: RuntimeTrack | string,
  costUsdMicros: number,
  costMsat = 0
): boolean {
  if (!Number.isFinite(costUsdMicros) || !Number.isFinite(costMsat)) return false
  if (costUsdMicros < 0 || costMsat < 0) return false
  if (track !== "pro") {
    return costUsdMicros === 0 && costMsat === 0
  }
  return true
}

/**
 * Exact TS parity with `#authority runtime/pay/usd-credit-policy.coax :: usd_credit_admit`.
 */
export function admitUsdCredit(input: {
  readonly track: RuntimeTrack | string
  readonly workKind: UsdWorkKind | string
  readonly balanceUsdMicros: number
  readonly estimatedCostUsdMicros: number
  readonly monthlyCapUsdMicros?: number | undefined
  readonly spentMonthUsdMicros?: number | undefined
}): UsdCreditAdmission {
  const { track, workKind, balanceUsdMicros, estimatedCostUsdMicros } = input
  const monthlyCapUsdMicros = input.monthlyCapUsdMicros ?? 0
  const spentMonthUsdMicros = input.spentMonthUsdMicros ?? 0
  if (track !== "local" && track !== "pro") return "deny_invalid"
  if (!VALID_USD_WORK_KINDS.has(workKind)) return "deny_invalid"
  if (
    !Number.isFinite(balanceUsdMicros) ||
    !Number.isFinite(estimatedCostUsdMicros) ||
    !Number.isFinite(monthlyCapUsdMicros) ||
    !Number.isFinite(spentMonthUsdMicros) ||
    balanceUsdMicros < 0 ||
    estimatedCostUsdMicros < 0 ||
    monthlyCapUsdMicros < 0 ||
    spentMonthUsdMicros < 0
  ) {
    return "deny_invalid"
  }
  if (track === "local") {
    return estimatedCostUsdMicros === 0 ? "zero_local" : "deny_invalid"
  }
  if (balanceUsdMicros < estimatedCostUsdMicros) {
    return "deny_insufficient"
  }
  if (monthlyCapUsdMicros > 0 && spentMonthUsdMicros + estimatedCostUsdMicros > monthlyCapUsdMicros) {
    return "deny_cap"
  }
  return "allow"
}

export interface UsdSettleResult {
  readonly ok: boolean
  readonly newBalanceUsdMicros: number
  readonly debitUsdMicros: number
  readonly refundUsdMicros: number
}

/**
 * Exact TS parity with `#authority runtime/pay/usd-credit-policy.coax :: usd_credit_settle`.
 */
export function settleUsdCredit(
  balanceUsdMicros: number,
  holdUsdMicros: number,
  actualUsdMicros: number
): UsdSettleResult {
  if (
    !Number.isFinite(balanceUsdMicros) ||
    !Number.isFinite(holdUsdMicros) ||
    !Number.isFinite(actualUsdMicros) ||
    balanceUsdMicros < 0 ||
    holdUsdMicros < 0 ||
    actualUsdMicros < 0 ||
    actualUsdMicros > balanceUsdMicros
  ) {
    return { ok: false, newBalanceUsdMicros: 0, debitUsdMicros: 0, refundUsdMicros: 0 }
  }
  const bal = Math.trunc(balanceUsdMicros)
  const hold = Math.trunc(holdUsdMicros)
  const actual = Math.trunc(actualUsdMicros)
  const refund = actual < hold ? hold - actual : 0
  return {
    ok: true,
    newBalanceUsdMicros: bal - actual,
    debitUsdMicros: actual,
    refundUsdMicros: refund
  }
}

/**
 * Exact TS parity with `#authority runtime/pay/usd-credit-policy.coax :: usd_audio_cost_micros`.
 */
export function computeAudioCostUsdMicros(durationMs: number, rateUsdMicrosPerMin: number): number {
  if (
    !Number.isFinite(durationMs) ||
    !Number.isFinite(rateUsdMicrosPerMin) ||
    durationMs < 0 ||
    rateUsdMicrosPerMin < 0
  ) {
    return -1
  }
  const dur = Math.trunc(durationMs)
  const rate = Math.trunc(rateUsdMicrosPerMin)
  return Math.floor((dur * rate + USD_MS_PER_MINUTE - 1) / USD_MS_PER_MINUTE)
}

/**
 * Exact TS parity with `#authority runtime/convex-sync/sync-egress-gate.coax :: cxs_admit_egress`.
 */
export function admitSyncEgress(input: {
  readonly track: RuntimeTrack | string
  readonly offlineForced: boolean
  readonly syncOptIn: boolean
  readonly tokenValid: boolean
  readonly scopeKind: SyncScopeKind | string
}): boolean {
  if (input.track !== "pro") return false
  if (input.offlineForced || !input.syncOptIn || !input.tokenValid) return false
  return VALID_SYNC_SCOPES.has(input.scopeKind)
}

/**
 * Exact TS parity with `#authority runtime/convex-sync/sync-egress-gate.coax :: cxs_admit_promotion`.
 */
export function admitSyncPromotion(input: {
  readonly track: RuntimeTrack | string
  readonly offlineForced: boolean
  readonly explicitUserConsent: boolean
  readonly itemMarkedLocalOnly: boolean
  readonly secretScanClean: boolean
  readonly scopeKind: SyncScopeKind | string
}): SyncPromotionVerdict {
  if (!VALID_SYNC_SCOPES.has(input.scopeKind)) return "deny_scope"
  if (input.track !== "pro" || input.offlineForced) return "deny_mode"
  if (!input.explicitUserConsent) return "deny_consent"
  if (input.itemMarkedLocalOnly) return "deny_local_only"
  if (!input.secretScanClean) return "deny_secret"
  return "allow"
}

const VALID_ENCRYPTION_TIERS = new Set<string>(["e2ee_pq", "pro_cloud_cmek", "pro_tee"])

export function normalizeEncryptionTier(raw: unknown): EncryptionTier {
  if (raw === "e2ee_pq") return "e2ee_pq"
  if (raw === "pro_tee") return "pro_tee"
  return "pro_cloud_cmek"
}

/**
 * Exact TS parity with `#authority runtime/convex-sync/sync-egress-gate.coax`:
 * admits transitions between encryption tiers (`e2ee_pq`, `pro_cloud_cmek`, `pro_tee`).
 *
 * - Downgrading from zero-knowledge (`e2ee_pq` or `pro_tee`) to `pro_cloud_cmek`
 *   strictly requires `explicitUserConsent === true`.
 * - Transitioning into `pro_tee` strictly requires `teeAttestationVerified === true`.
 */
export function admitEncryptionTierTransition(input: {
  readonly fromTier: EncryptionTier | string
  readonly toTier: EncryptionTier | string
  readonly explicitUserConsent: boolean
  readonly teeAttestationVerified?: boolean | undefined
}): EncryptionTierTransitionVerdict {
  if (!VALID_ENCRYPTION_TIERS.has(input.fromTier) || !VALID_ENCRYPTION_TIERS.has(input.toTier)) {
    return "deny_invalid_tier"
  }
  if (input.fromTier === input.toTier) {
    if (input.toTier === "pro_tee" && input.teeAttestationVerified === false) {
      return "deny_tee_unattested"
    }
    return "allow"
  }
  if (input.toTier === "pro_tee" && input.teeAttestationVerified !== true) {
    return "deny_tee_unattested"
  }
  if (
    (input.fromTier === "e2ee_pq" || input.fromTier === "pro_tee") &&
    input.toTier === "pro_cloud_cmek" &&
    !input.explicitUserConsent
  ) {
    return "deny_downgrade_consent"
  }
  return "allow"
}

/**
 * Exact TS parity with `#authority runtime/convex-sync/sync-egress-gate.coax`:
 * enforces zero-plaintext, non-revoked device, epoch freshness, and secret-scan
 * invariants before admitting a synced write under an encryption tier.
 */
export function admitE2eeWrite(input: {
  readonly encryptionTier: EncryptionTier | string
  readonly deviceRevoked: boolean
  readonly hasCiphertextEnvelope: boolean
  readonly hasPlaintextFields: boolean
  readonly keyEpoch: number
  readonly minWriteEpoch: number
  readonly secretScanClean?: boolean | undefined
}): E2eeWriteVerdict {
  if (!VALID_ENCRYPTION_TIERS.has(input.encryptionTier)) {
    return "deny_invalid_tier"
  }
  if (input.deviceRevoked) {
    return "deny_device_revoked"
  }
  if (input.secretScanClean === false) {
    return "deny_secret"
  }
  if (input.encryptionTier === "e2ee_pq" || input.encryptionTier === "pro_tee") {
    if (!input.hasCiphertextEnvelope || input.hasPlaintextFields) {
      return "deny_plaintext_on_e2ee"
    }
    if (
      !Number.isInteger(input.keyEpoch) ||
      input.keyEpoch < 1 ||
      !Number.isInteger(input.minWriteEpoch) ||
      input.keyEpoch < input.minWriteEpoch
    ) {
      return "deny_epoch_stale"
    }
  }
  return "allow"
}

export interface ProEntitlementResult {
  readonly entitled: boolean
  readonly effectivePlan: AccountPlan
  readonly reason: string
}

/**
 * Determines whether an authenticated account has active Pro entitlement.
 * Self-host / dev auth mode grants Pro locally for development and self-hosted operators.
 */
export function evaluateProEntitlement(input: {
  readonly plan?: AccountPlan | string | null | undefined
  readonly balanceUsdMicros?: number | undefined
  readonly authMode?: "dev" | "required" | string | undefined
  readonly requirePositiveBalance?: boolean | undefined
}): ProEntitlementResult {
  if (input.authMode === "dev") {
    return { entitled: true, effectivePlan: "pro", reason: "dev_or_self_host" }
  }
  const normalized = normalizeAccountPlan(input.plan)
  const balance =
    typeof input.balanceUsdMicros === "number" && Number.isFinite(input.balanceUsdMicros)
      ? Math.max(0, Math.trunc(input.balanceUsdMicros))
      : 0
  const effectivePlan: AccountPlan =
    normalized === "enterprise"
      ? "enterprise"
      : normalized === "pro" || balance > 0
        ? "pro"
        : "local"
  if (input.requirePositiveBalance && balance <= 0) {
    return {
      entitled: false,
      effectivePlan,
      reason: "usd_credits_required"
    }
  }
  if (effectivePlan === "local") {
    return {
      entitled: false,
      effectivePlan: "local",
      reason: "pro_plan_required"
    }
  }
  return {
    entitled: true,
    effectivePlan,
    reason: "pro_entitled"
  }
}
