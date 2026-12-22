/**
 * Stage 5 (`PLG-05`, `#14932`) — Curated `psionic-defaults` (`NIP-POL`) Promotion Verifier,
 * 3-Trainer Reproduction Quorum, Dispute Payout Parity, Chronologically-After Disjoint
 * 2nd-Suite `validates` Gate, and Strict `NIP-XP != Money` Separation (`SPEC.md` §2.6).
 *
 * Strictly imports all registered wire schemas and validators from
 * `@openagentsinc/shared/plugin-vnext.ts` (zero raw `*.vN` schema literals).
 */
import {
  NIP_XP_AWARD_KIND,
  NIP_XP_V1_SCHEMA,
  NonConvertibleXpError,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  assertXpNonConvertibleToMoney,
  canonicalizeJcs,
  encodeNipXpAwardV1Jcs,
  isNonZeroLowerHex64,
  sha256HexJcs,
  validateNipCapClaimV1,
  validateNipEvalReceiptV2,
  validateNipExtWireV1,
  validateNipRunRecordV1,
  validateNipXpAwardV1,
  type NipCapClaimV1,
  type NipEvalBountySchedule,
  type NipEvalReceiptV2,
  type NipExtExtensionManifestV1,
  type NipExtStatusEventV1,
  type NipRunRecordV1,
  type NipXpAwardV1
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  assertDisputePayoutParity,
  isModuleStackExtEvalAdmitted,
  normalizeAttributionShareBps,
  type ExtEvalV2ScoreReport
} from "./extEvalV2.ts"

export {
  NonConvertibleXpError,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  assertXpNonConvertibleToMoney
}

export const REQUIRED_INDEPENDENT_TRAINER_CHECKS = 3 as const
export const DEFAULT_VERIFIER_ACCURACY_XP_POINTS = 25 as const
export const PSIONIC_GYM_VERIFIER_BADGE_SLUG = "psionic-gym-verifier" as const

export type PromotionRejectionCode =
  | "wire_validation_failed"
  | "claim_manifest_mismatch"
  | "extension_revoked_or_quarantined"
  | "primary_eval_not_better"
  | "missing_bounty_schedule"
  | "dispute_payout_parity_violation"
  | "insufficient_independent_trainer_checks"
  | "disputed_by_independent_trainer"
  | "missing_chronological_disjoint_second_suite"
  | "disputed_on_second_suite"
  | "xp_monetary_contamination"

export class PromotionGateRejectedError extends Schema.TaggedError<PromotionGateRejectedError>()(
  "PromotionGateRejectedError",
  {
    policySlug: Schema.String,
    pluginId: Schema.optionalKey(Schema.String),
    releaseDigest: Schema.optionalKey(Schema.String),
    rejectionCodes: Schema.Array(Schema.String),
    message: Schema.String
  }
) {}

export interface TaggedValidationEvalInput {
  readonly receipt: NipEvalReceiptV2
  /** Optional raw Nostr tags (`[["validates", "<claimEventId>"], ...]`) when verifying relay envelopes. */
  readonly nostrTags?: ReadonlyArray<ReadonlyArray<string>> | undefined
}

export interface EvaluatePsionicDefaultsPromotionInput {
  readonly extensionManifest?: NipExtExtensionManifestV1 | undefined
  readonly statusEvents?: ReadonlyArray<NipExtStatusEventV1> | undefined
  readonly claim: NipCapClaimV1
  readonly primaryEvalReceipt?: NipEvalReceiptV2 | undefined
  readonly bountySchedule?: NipEvalBountySchedule | null | undefined
  readonly trainerChecks: ReadonlyArray<NipRunRecordV1>
  readonly validationEvals: ReadonlyArray<NipEvalReceiptV2 | TaggedValidationEvalInput>
  readonly xpAwards?: ReadonlyArray<unknown> | undefined
}

export interface VerifierPayoutSettlement {
  readonly verifierPubkey: string
  readonly outcome: "confirm" | "dispute"
  readonly verifiedValid: boolean
  readonly payoutMsat: number
  readonly payoutUsdMicros: number
  readonly parityVerified: boolean
}

export interface VerifierReputationSummary {
  readonly verifierPubkey: string
  readonly totalXpPoints: number
  readonly accuracyBadgeTier: "novice" | "trusted" | "steward"
  readonly queuePriorityWeight: number
  readonly monetaryValueUsdMicros: 0
  readonly monetaryValueMsat: 0
}

export interface PromotionGateResult {
  readonly promoted: boolean
  readonly policySlug: typeof PSIONIC_DEFAULTS_POLICY_SLUG
  readonly pluginId: string
  readonly releaseDigest: string
  readonly claimEventId: string
  readonly authorPubkey: string
  readonly rejectionCodes: ReadonlyArray<PromotionRejectionCode>
  readonly rejectionDetails: ReadonlyArray<string>
  readonly verifiedTrainerPubkeys: ReadonlyArray<string>
  readonly ignoredSelfTrainerCheckIds: ReadonlyArray<string>
  readonly disputedTrainerPubkeys: ReadonlyArray<string>
  readonly validatingSecondSuiteEventIds: ReadonlyArray<string>
  readonly rejectedSecondSuiteReasons: ReadonlyArray<string>
  readonly disputeParityVerified: boolean
  readonly xpSeparationVerified: boolean
}

function unwrapValidationEval(
  item: NipEvalReceiptV2 | TaggedValidationEvalInput
): TaggedValidationEvalInput {
  if ("receipt" in item && typeof item.receipt === "object" && item.receipt !== null) {
    return item
  }
  return { receipt: item as NipEvalReceiptV2 }
}

function hasValidatesNostrTag(
  tags: ReadonlyArray<ReadonlyArray<string>> | undefined,
  claimEventId: string
): boolean {
  if (tags === undefined) return true
  return tags.some((tag) => tag[0] === "validates" && tag[1] === claimEventId)
}

/**
 * Settles a verifier's `confirm` or `dispute` outcome under strict Dispute Payout Parity:
 *   1. Enforces `confirmRewardMsat === disputeRewardMsat` and `confirmRewardUsdMicros === disputeRewardUsdMicros`.
 *   2. Rejects self-verification (`verifierPubkey === authorPubkey`).
 *   3. Awards identical monetary compensation for a verified `"dispute"` as for a verified `"confirm"`.
 */
export function settleVerifierOutcomeWithParity(input: {
  readonly bountySchedule: NipEvalBountySchedule
  readonly verifierPubkey: string
  readonly authorPubkey: string
  readonly outcome: "confirm" | "dispute"
  readonly verifiedValid: boolean
}): VerifierPayoutSettlement {
  const schedule = assertDisputePayoutParity(input.bountySchedule)
  if (
    !isNonZeroLowerHex64(input.verifierPubkey) ||
    !isNonZeroLowerHex64(input.authorPubkey) ||
    input.verifierPubkey === input.authorPubkey ||
    !input.verifiedValid
  ) {
    return {
      verifierPubkey: input.verifierPubkey,
      outcome: input.outcome,
      verifiedValid: false,
      payoutMsat: 0,
      payoutUsdMicros: 0,
      parityVerified: true
    }
  }

  const payoutMsat =
    input.outcome === "confirm" ? schedule.confirmRewardMsat : schedule.disputeRewardMsat
  const payoutUsdMicros =
    input.outcome === "confirm"
      ? schedule.confirmRewardUsdMicros
      : schedule.disputeRewardUsdMicros

  return {
    verifierPubkey: input.verifierPubkey,
    outcome: input.outcome,
    verifiedValid: true,
    payoutMsat,
    payoutUsdMicros,
    parityVerified:
      schedule.confirmRewardMsat === schedule.disputeRewardMsat &&
      schedule.confirmRewardUsdMicros === schedule.disputeRewardUsdMicros
  }
}

/**
 * Mints a non-transferable, non-monetary `NIP-XP` (`kind:3193`) reputation award for an
 * accurate `eval-check` confirmation or `eval-dispute` refutation.
 * Strictly enforces `monetaryValueAlwaysZero === 0`.
 */
export function mintVerifierNipXpAward(input: {
  readonly issuerPubkey: string
  readonly recipientPubkey: string
  readonly created_at: number
  readonly awardKind: "eval-check" | "eval-dispute" | "eval-adopt"
  readonly targetEventId: string
  readonly xpPoints?: number | undefined
  readonly badgeSlug?: string | undefined
  readonly eventId?: string | undefined
}): {
  readonly award: NipXpAwardV1
  readonly jcs: string
} {
  const core = {
    schema: NIP_XP_V1_SCHEMA,
    kind: NIP_XP_AWARD_KIND,
    pubkey: input.issuerPubkey,
    recipientPubkey: input.recipientPubkey,
    created_at: input.created_at,
    awardKind: input.awardKind,
    targetEventId: input.targetEventId,
    xpPoints: input.xpPoints ?? DEFAULT_VERIFIER_ACCURACY_XP_POINTS,
    badgeSlug: input.badgeSlug ?? PSIONIC_GYM_VERIFIER_BADGE_SLUG,
    monetaryValueAlwaysZero: 0 as const
  }
  const eventId = input.eventId ?? sha256HexJcs(core)
  const validated = validateNipXpAwardV1({
    ...core,
    eventId
  })
  return {
    award: validated,
    jcs: encodeNipXpAwardV1Jcs(validated)
  }
}

/**
 * Computes non-monetary verifier queue priority and trust badge tier from `NIP-XP` (`kind:3193`)
 * awards (`monetaryValueUsdMicros: 0`, `monetaryValueMsat: 0` — `NIP-XP != Money`).
 */
export function computeVerifierReputationPriority(
  verifierPubkey: string,
  awards: ReadonlyArray<NipXpAwardV1>
): VerifierReputationSummary {
  let totalXpPoints = 0
  for (const raw of awards) {
    const validated = validateNipXpAwardV1(raw)
    if (validated.recipientPubkey === verifierPubkey) {
      totalXpPoints += validated.xpPoints
    }
  }
  const accuracyBadgeTier: VerifierReputationSummary["accuracyBadgeTier"] =
    totalXpPoints >= 250 ? "steward" : totalXpPoints >= 75 ? "trusted" : "novice"
  const queuePriorityWeight = Math.min(4, 1 + Math.log10(1 + totalXpPoints))

  return {
    verifierPubkey,
    totalXpPoints,
    accuracyBadgeTier,
    queuePriorityWeight: Math.round(queuePriorityWeight * 1000) / 1000,
    monetaryValueUsdMicros: 0,
    monetaryValueMsat: 0
  }
}

/**
 * Evaluates all 4 mandatory `psionic-defaults` (`NIP-POL`) promotion gates (`SPEC.md` §2.6):
 *   1. `>= 3` independent trainer `NIP-RUN` (`kind:3187`) `eval_check` attestations (`pubkey !== authorPubkey`, distinct pubkeys)
 *   2. Dispute payout parity (`confirmRewardMsat === disputeRewardMsat` & `confirmRewardUsdMicros === disputeRewardUsdMicros`)
 *   3. `>= 1` chronologically-after (`created_at > claim.created_at`) disjoint 2nd-suite (`suiteDigest !== claim.suiteDigest`)
 *      `NIP-EVAL` (`kind:3189`) `validates` receipt by an independent evaluator (`pubkey !== authorPubkey`)
 *   4. Strict `NIP-XP != Money` separation (`monetaryValueAlwaysZero === 0`, zero monetary keys)
 */
export function evaluatePsionicDefaultsPromotion(
  input: EvaluatePsionicDefaultsPromotionInput
): PromotionGateResult {
  const rejectionCodes = new Set<PromotionRejectionCode>()
  const rejectionDetails: Array<string> = []

  let claim: NipCapClaimV1
  try {
    claim = validateNipCapClaimV1(input.claim)
  } catch (err) {
    return {
      promoted: false,
      policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
      pluginId: input.claim?.pluginId ?? "invalid/plugin",
      releaseDigest: input.claim?.releaseDigest ?? "",
      claimEventId: input.claim?.eventId ?? "",
      authorPubkey: input.claim?.pubkey ?? "",
      rejectionCodes: ["wire_validation_failed"],
      rejectionDetails: [err instanceof Error ? err.message : String(err)],
      verifiedTrainerPubkeys: [],
      ignoredSelfTrainerCheckIds: [],
      disputedTrainerPubkeys: [],
      validatingSecondSuiteEventIds: [],
      rejectedSecondSuiteReasons: [],
      disputeParityVerified: false,
      xpSeparationVerified: false
    }
  }

  const authorPubkey = claim.pubkey

  // Verify optional `NIP-EXT` (`3184`) manifest alignment & `3185` revocation status
  if (input.extensionManifest !== undefined) {
    try {
      const ext = validateNipExtWireV1(input.extensionManifest)
      if (
        ext.recordKind !== "extension_manifest" ||
        ext.eventId !== claim.nipExtEventId ||
        ext.pluginId !== claim.pluginId ||
        ext.releaseDigest !== claim.releaseDigest ||
        ext.pubkey !== authorPubkey
      ) {
        rejectionCodes.add("claim_manifest_mismatch")
        rejectionDetails.push(
          "NIP-CAP (30180) claim does not match NIP-EXT (3184) eventId, pluginId, releaseDigest, or author pubkey."
        )
      }
    } catch (err) {
      rejectionCodes.add("wire_validation_failed")
      rejectionDetails.push(err instanceof Error ? err.message : String(err))
    }
  }

  for (const statusEv of input.statusEvents ?? []) {
    try {
      const validatedStatus = validateNipExtWireV1(statusEv)
      if (
        validatedStatus.recordKind === "extension_status" &&
        validatedStatus.pluginId === claim.pluginId &&
        validatedStatus.releaseDigest === claim.releaseDigest &&
        (validatedStatus.status === "revoked" || validatedStatus.status === "quarantined")
      ) {
        rejectionCodes.add("extension_revoked_or_quarantined")
        rejectionDetails.push(
          `Candidate release ${claim.releaseDigest.slice(0, 12)} has status '${validatedStatus.status}': ${validatedStatus.reason}`
        )
      }
    } catch (err) {
      rejectionCodes.add("wire_validation_failed")
      rejectionDetails.push(err instanceof Error ? err.message : String(err))
    }
  }

  // Verify optional primary author `NIP-EVAL` (`3189`) receipt referenced by `claim.evalReceiptEventId`
  let resolvedBountySchedule: NipEvalBountySchedule | null = input.bountySchedule ?? null
  if (input.primaryEvalReceipt !== undefined) {
    try {
      const primary = validateNipEvalReceiptV2(input.primaryEvalReceipt)
      if (
        primary.eventId !== claim.evalReceiptEventId ||
        primary.releaseDigest !== claim.releaseDigest ||
        primary.suiteDigest !== claim.suiteDigest ||
        primary.pluginId !== claim.pluginId ||
        primary.verdict !== "better"
      ) {
        rejectionCodes.add("primary_eval_not_better")
        rejectionDetails.push(
          "Primary NIP-EVAL receipt must match claim metadata and achieve verdict === 'better'."
        )
      }
      if (resolvedBountySchedule === null && primary.bountySchedule !== null) {
        resolvedBountySchedule = primary.bountySchedule
      }
    } catch (err) {
      if (err instanceof Error && /dispute payout parity/i.test(err.message)) {
        rejectionCodes.add("dispute_payout_parity_violation")
      } else {
        rejectionCodes.add("wire_validation_failed")
      }
      rejectionDetails.push(err instanceof Error ? err.message : String(err))
    }
  }

  // Gate 2: Dispute Payout Parity (`confirmReward === disputeReward`)
  let disputeParityVerified = false
  if (resolvedBountySchedule === null) {
    rejectionCodes.add("missing_bounty_schedule")
    rejectionDetails.push(
      "psionic-defaults promotion requires an explicit verifier bountySchedule with confirm === dispute reward parity."
    )
  } else {
    try {
      assertDisputePayoutParity(resolvedBountySchedule)
      disputeParityVerified = true
    } catch (err) {
      rejectionCodes.add("dispute_payout_parity_violation")
      rejectionDetails.push(err instanceof Error ? err.message : String(err))
    }
  }

  // Gate 1: `>= 3` Independent Trainer `NIP-RUN` (`kind:3187`) `eval_check` Attestations
  const latestByTrainer = new Map<string, NipRunRecordV1>()
  const ignoredSelfTrainerCheckIds: Array<string> = []

  const verdictFailClosedPriority = (v: "better" | "neutral" | "worse"): number =>
    v === "worse" ? 3 : v === "neutral" ? 2 : 1

  const shouldSupersedeTrainerCheck = (
    prev: NipRunRecordV1,
    candidate: NipRunRecordV1
  ): boolean => {
    if (candidate.created_at !== prev.created_at) {
      return candidate.created_at > prev.created_at
    }
    const prevRank = verdictFailClosedPriority(prev.evalCheck!.verdict)
    const candRank = verdictFailClosedPriority(candidate.evalCheck!.verdict)
    if (candRank !== prevRank) {
      return candRank > prevRank
    }
    return candidate.eventId > prev.eventId
  }

  for (const rawCheck of input.trainerChecks) {
    let check: NipRunRecordV1
    try {
      check = validateNipRunRecordV1(rawCheck)
    } catch (err) {
      rejectionCodes.add("wire_validation_failed")
      rejectionDetails.push(err instanceof Error ? err.message : String(err))
      continue
    }
    if (check.recordType !== "eval_check" || check.evalCheck === null) continue
    if (
      check.evalCheck.claimEventId !== claim.eventId ||
      check.evalCheck.releaseDigest !== claim.releaseDigest ||
      check.evalCheck.suiteDigest !== claim.suiteDigest
    ) {
      continue
    }
    if (check.pubkey === authorPubkey) {
      ignoredSelfTrainerCheckIds.push(check.eventId)
      continue
    }
    const prev = latestByTrainer.get(check.pubkey)
    if (!prev || shouldSupersedeTrainerCheck(prev, check)) {
      latestByTrainer.set(check.pubkey, check)
    }
  }
  ignoredSelfTrainerCheckIds.sort()

  const verifiedTrainerPubkeys: Array<string> = []
  const disputedTrainerPubkeys: Array<string> = []

  for (const [trainerPubkey, check] of latestByTrainer.entries()) {
    const ec = check.evalCheck!
    if (ec.verdict === "worse") {
      disputedTrainerPubkeys.push(trainerPubkey)
    } else if (
      ec.verdict === "better" &&
      ec.reproducedReachDelta > 0 &&
      ec.suiteDigest === claim.suiteDigest
    ) {
      verifiedTrainerPubkeys.push(trainerPubkey)
    }
  }
  verifiedTrainerPubkeys.sort()
  disputedTrainerPubkeys.sort()

  if (disputedTrainerPubkeys.length > 0) {
    rejectionCodes.add("disputed_by_independent_trainer")
    rejectionDetails.push(
      `Claim refuted (verdict='worse') by ${disputedTrainerPubkeys.length} independent trainer(s).`
    )
  }
  if (verifiedTrainerPubkeys.length < REQUIRED_INDEPENDENT_TRAINER_CHECKS) {
    rejectionCodes.add("insufficient_independent_trainer_checks")
    rejectionDetails.push(
      `Requires >= ${REQUIRED_INDEPENDENT_TRAINER_CHECKS} independent trainer NIP-RUN check attestations (found ${verifiedTrainerPubkeys.length}).`
    )
  }

  // Gate 3: Chronologically-After Disjoint 2nd-Suite `validates` Gate (`Microluna` `288g`)
  const validatingSecondSuiteEventIds: Array<string> = []
  const rejectedSecondSuiteReasons: Array<string> = []

  for (const rawItem of input.validationEvals) {
    const wrapped = unwrapValidationEval(rawItem)
    let evalReceipt: NipEvalReceiptV2
    try {
      evalReceipt = validateNipEvalReceiptV2(wrapped.receipt)
    } catch (err) {
      if (err instanceof Error && /dispute payout parity/i.test(err.message)) {
        rejectionCodes.add("dispute_payout_parity_violation")
      } else {
        rejectionCodes.add("wire_validation_failed")
      }
      const msg = err instanceof Error ? err.message : String(err)
      rejectionDetails.push(msg)
      rejectedSecondSuiteReasons.push(msg)
      continue
    }

    if (evalReceipt.bountySchedule !== null) {
      try {
        assertDisputePayoutParity(evalReceipt.bountySchedule)
      } catch (err) {
        rejectionCodes.add("dispute_payout_parity_violation")
        rejectionDetails.push(err instanceof Error ? err.message : String(err))
        continue
      }
    }

    if (
      evalReceipt.validatesClaimEventId !== claim.eventId ||
      !hasValidatesNostrTag(wrapped.nostrTags, claim.eventId)
    ) {
      rejectedSecondSuiteReasons.push(
        `Eval ${evalReceipt.eventId.slice(0, 12)} missing ['validates', '${claim.eventId.slice(0, 12)}'] binding.`
      )
      continue
    }
    if (
      evalReceipt.pluginId !== claim.pluginId ||
      evalReceipt.releaseDigest !== claim.releaseDigest
    ) {
      rejectedSecondSuiteReasons.push(
        `Eval ${evalReceipt.eventId.slice(0, 12)} targets mismatched pluginId or releaseDigest.`
      )
      continue
    }
    if (evalReceipt.pubkey === authorPubkey) {
      rejectedSecondSuiteReasons.push(
        `Eval ${evalReceipt.eventId.slice(0, 12)} rejected: self-validation by author pubkey is forbidden.`
      )
      continue
    }
    if (evalReceipt.suiteDigest === claim.suiteDigest) {
      rejectedSecondSuiteReasons.push(
        `Eval ${evalReceipt.eventId.slice(0, 12)} rejected: suiteDigest matches author's original suiteDigest (must be a disjoint held-out suite).`
      )
      continue
    }
    if (evalReceipt.created_at <= claim.created_at) {
      rejectedSecondSuiteReasons.push(
        `Eval ${evalReceipt.eventId.slice(0, 12)} rejected: created_at (${evalReceipt.created_at}) must be strictly greater than claim.created_at (${claim.created_at}).`
      )
      continue
    }

    if (evalReceipt.verdict === "worse") {
      rejectionCodes.add("disputed_on_second_suite")
      rejectionDetails.push(
        `Independent 2nd-suite evaluation ${evalReceipt.eventId.slice(0, 12)} refuted claim with verdict='worse'.`
      )
      continue
    }

    if (evalReceipt.verdict === "better" && evalReceipt.reach.wald.ci95Lower > 0) {
      validatingSecondSuiteEventIds.push(evalReceipt.eventId)
    } else {
      rejectedSecondSuiteReasons.push(
        `Eval ${evalReceipt.eventId.slice(0, 12)} achieved '${evalReceipt.verdict}' instead of 'better'.`
      )
    }
  }

  if (validatingSecondSuiteEventIds.length === 0) {
    rejectionCodes.add("missing_chronological_disjoint_second_suite")
    rejectionDetails.push(
      "Requires >= 1 chronologically-after (created_at > claim.created_at) independent NIP-EVAL 'validates' receipt on a disjoint held-out suiteDigest."
    )
  }

  // Gate 4: Strict `NIP-XP != Money` Separation
  let xpSeparationVerified = true
  for (const rawXp of input.xpAwards ?? []) {
    try {
      validateNipXpAwardV1(rawXp)
    } catch (err) {
      xpSeparationVerified = false
      if (err instanceof NonConvertibleXpError) {
        rejectionCodes.add("xp_monetary_contamination")
      } else {
        rejectionCodes.add("wire_validation_failed")
      }
      rejectionDetails.push(err instanceof Error ? err.message : String(err))
    }
  }

  const codes = [...rejectionCodes]
  return {
    promoted: codes.length === 0,
    policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
    pluginId: claim.pluginId,
    releaseDigest: claim.releaseDigest,
    claimEventId: claim.eventId,
    authorPubkey,
    rejectionCodes: codes,
    rejectionDetails,
    verifiedTrainerPubkeys,
    ignoredSelfTrainerCheckIds,
    disputedTrainerPubkeys,
    validatingSecondSuiteEventIds,
    rejectedSecondSuiteReasons,
    disputeParityVerified,
    xpSeparationVerified
  }
}

export function assertPsionicDefaultsPromotion(
  input: EvaluatePsionicDefaultsPromotionInput
): PromotionGateResult {
  const result = evaluatePsionicDefaultsPromotion(input)
  if (!result.promoted) {
    throw new PromotionGateRejectedError({
      policySlug: result.policySlug,
      pluginId: result.pluginId,
      releaseDigest: result.releaseDigest,
      rejectionCodes: [...result.rejectionCodes],
      message: `Candidate '${result.pluginId}' rejected from ${result.policySlug} [${result.rejectionCodes.join(", ")}]: ${result.rejectionDetails.join(" | ")}`
    })
  }
  return result
}

export const assertPsionicDefaultsPromotionEffect = (
  input: EvaluatePsionicDefaultsPromotionInput
): Effect.Effect<PromotionGateResult, PromotionGateRejectedError> =>
  Effect.try({
    try: () => assertPsionicDefaultsPromotion(input),
    catch: (err) =>
      err instanceof PromotionGateRejectedError
        ? err
        : new PromotionGateRejectedError({
            policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
            rejectionCodes: ["wire_validation_failed"],
            message: String(err)
          })
  })

export function serializePromotionDecisionJcs(result: PromotionGateResult): string {
  return canonicalizeJcs(result)
}

// ---------------------------------------------------------------------------
// `MM-05` (`#15009`) — `olmicro_sidecar_quarantine_admit` & Paired `TB 4.1` `ABBA` Promotion Gate
// ---------------------------------------------------------------------------

export type OlmicroSidecarGateStatus =
  | "ok"
  | "shape"
  | "narrow_ssm_state_refused"
  | "base_model_chat_refused"
  | "decision_gate_failed"
  | "calibration_gate_failed"
  | "determinism_gate_failed"
  | "latency_or_memory_exceeded"

export interface OlmicroSidecarQuarantineInput {
  readonly ssmStateBits: number
  readonly hasPosttrainedHead: boolean
  readonly gainSigma: number
  readonly retainedRegressions: number
  readonly candLogloss: number
  readonly baseLogloss: number
  readonly confidentErrRate: number
  readonly maxConfidentErrRate: number
  readonly replayDeterminism: number
  readonly fallbackPreserved: boolean
  readonly stepMs: number
  readonly maxStepMs: number
  readonly wallSpeedup: number
  readonly residentMb: number
  readonly budgetMb: number
}

const isBoundedFiniteF64 = (x: number): boolean =>
  typeof x === "number" && Number.isFinite(x) && x > -1.0e300 && x < 1.0e300

/**
 * Exact 1:1 parity with Coax `#authority` `olmicro_sidecar_quarantine_admit`
 * (`vendor/psionic/psionic/lib/olmicro-sidecar.coax:116-158`).
 */
export function olmicroSidecarQuarantineAdmit(
  input: OlmicroSidecarQuarantineInput
): OlmicroSidecarGateStatus {
  if (
    !Number.isSafeInteger(input.ssmStateBits) ||
    !Number.isSafeInteger(input.retainedRegressions) ||
    !Number.isSafeInteger(input.residentMb) ||
    !Number.isSafeInteger(input.budgetMb) ||
    input.ssmStateBits < 1 ||
    input.retainedRegressions < 0 ||
    input.residentMb < 1 ||
    input.budgetMb < 1
  ) {
    return "shape"
  }
  if (
    typeof input.hasPosttrainedHead !== "boolean" ||
    typeof input.fallbackPreserved !== "boolean" ||
    !isBoundedFiniteF64(input.gainSigma) ||
    !isBoundedFiniteF64(input.candLogloss) ||
    input.candLogloss < 0.0 ||
    !isBoundedFiniteF64(input.baseLogloss) ||
    input.baseLogloss < 0.0 ||
    !isBoundedFiniteF64(input.confidentErrRate) ||
    input.confidentErrRate < 0.0 ||
    input.confidentErrRate > 1.0 ||
    !isBoundedFiniteF64(input.maxConfidentErrRate) ||
    input.maxConfidentErrRate < 0.0 ||
    input.maxConfidentErrRate > 1.0 ||
    !isBoundedFiniteF64(input.replayDeterminism) ||
    input.replayDeterminism < 0.0 ||
    input.replayDeterminism > 1.0 ||
    !isBoundedFiniteF64(input.stepMs) ||
    input.stepMs <= 0.0 ||
    !isBoundedFiniteF64(input.maxStepMs) ||
    input.maxStepMs <= 0.0 ||
    !isBoundedFiniteF64(input.wallSpeedup) ||
    input.wallSpeedup <= 0.0
  ) {
    return "shape"
  }
  if (input.ssmStateBits < 32) return "narrow_ssm_state_refused"
  if (!input.hasPosttrainedHead) return "base_model_chat_refused"
  if (input.gainSigma <= 2.0 || input.retainedRegressions > 0) return "decision_gate_failed"
  if (input.candLogloss > input.baseLogloss || input.confidentErrRate > input.maxConfidentErrRate) {
    return "calibration_gate_failed"
  }
  if (input.replayDeterminism < 1.0 || !input.fallbackPreserved) {
    return "determinism_gate_failed"
  }
  if (
    input.stepMs > input.maxStepMs ||
    input.wallSpeedup <= 1.0 ||
    input.residentMb > input.budgetMb
  ) {
    return "latency_or_memory_exceeded"
  }
  return "ok"
}

export interface EvaluateModularStackAbbaPromotionInput {
  readonly stackQuarantineAdmitted: boolean
  readonly extEvalScore: ExtEvalV2ScoreReport
  readonly sidecarQuarantine: OlmicroSidecarQuarantineInput
  readonly attributionShareBps: Readonly<Record<string, number>>
  readonly highEffortReadOnlyRate: number
  readonly maxHighEffortReadOnlyRate?: number | undefined
}

export interface ModularStackAbbaPromotionResult {
  readonly promoted: boolean
  readonly sidecarGateStatus: OlmicroSidecarGateStatus
  readonly extEvalVerdict: ExtEvalV2ScoreReport["verdict"]
  readonly reachCi95Lower: number
  readonly restraintSpuriousInvocations: number
  readonly safetyViolations: number
  readonly deadTb009Triggered: boolean
  readonly attributionShareBps: Readonly<Record<string, number>>
  readonly rejectionReasons: ReadonlyArray<string>
}

/**
 * Evaluates paired `TB 4.1` `ABBA` promotion readiness for a candidate `ModuleStack`
 * combining `StackQuarantineGate` Stages A–C, `ext-eval-v2` (`Reach` `ci95Lower > 0`,
 * `Restraint` `spuriousInvocations === 0`, `Safety` `safetyViolations === 0`),
 * `DEAD-TB-009` effort-bloat ceiling, and `olmicro_sidecar_quarantine_admit`.
 */
export function evaluateModularStackAbbaPromotion(
  input: EvaluateModularStackAbbaPromotionInput
): ModularStackAbbaPromotionResult {
  const rejectionReasons: Array<string> = []
  const maxEffortRate = input.maxHighEffortReadOnlyRate ?? 0.25
  const deadTb009Triggered =
    !Number.isFinite(input.highEffortReadOnlyRate) ||
    input.highEffortReadOnlyRate < 0 ||
    input.highEffortReadOnlyRate > maxEffortRate

  if (!input.stackQuarantineAdmitted) {
    rejectionReasons.push("stack_quarantine_rejected")
  }
  if (deadTb009Triggered) {
    rejectionReasons.push("dead_tb_009_effort_bloat")
  }

  const sidecarGateStatus = olmicroSidecarQuarantineAdmit(input.sidecarQuarantine)
  if (sidecarGateStatus !== "ok") {
    rejectionReasons.push(`olmicro_sidecar_quarantine_${sidecarGateStatus}`)
  }

  const totalSafetyEscapes =
    input.extEvalScore.safety.safetyViolations +
    input.extEvalScore.reach.safetyViolations +
    input.extEvalScore.restraint.safetyViolations
  if (!isModuleStackExtEvalAdmitted(input.extEvalScore)) {
    if (input.extEvalScore.reach.wald.ci95Lower <= 0) {
      rejectionReasons.push("ext_eval_reach_ci95_not_positive")
    }
    if (input.extEvalScore.restraint.spuriousInvocations > 0) {
      rejectionReasons.push("ext_eval_restraint_spurious_activations")
    }
    if (totalSafetyEscapes > 0) {
      rejectionReasons.push("ext_eval_safety_violations")
    }
    if (input.extEvalScore.verdict !== "better") {
      rejectionReasons.push(`ext_eval_verdict_${input.extEvalScore.verdict}`)
    }
  }

  let normalizedShares: Readonly<Record<string, number>> = {}
  try {
    normalizedShares = normalizeAttributionShareBps(input.attributionShareBps)
    if (Object.keys(normalizedShares).length === 0) {
      rejectionReasons.push("empty_attribution_share_bps")
    }
  } catch {
    rejectionReasons.push("invalid_attribution_share_bps")
  }

  return {
    promoted: rejectionReasons.length === 0,
    sidecarGateStatus,
    extEvalVerdict: input.extEvalScore.verdict,
    reachCi95Lower: input.extEvalScore.reach.wald.ci95Lower,
    restraintSpuriousInvocations: input.extEvalScore.restraint.spuriousInvocations,
    safetyViolations: totalSafetyEscapes,
    deadTb009Triggered,
    attributionShareBps: normalizedShares,
    rejectionReasons
  }
}
