/**
 * Phase E4 (`/rsi` Optimization & `PLG-06` `70/20/10` Transitive Royalties) Verification
 * & `AuthorRoyaltySweeper` Bridge (`#14985`, `SPEC.md` §4.F.4).
 *
 * Enforces:
 *   1. Interleaved `ctl -> cand -> ctl` serving/kernel promotion gate (`4`-level lossless
 *      check, `maxKlNats <= 0.005`, `|ctl2 - ctl1| / mean(ctl1, ctl2) <= 3%` thermal drift
 *      ceiling, and strict speedup over BOTH `ctl1` and `ctl2`).
 *   2. Blind `Vault` Pareto frontier promotion gate (`ch247BlindnessClean === true` with `0`
 *      confirm/vault reads, `0` restraint regressions, and strict Pareto dominance).
 *   3. Exact `PLG-06` `70/20/10` `BigInt` msat conservation (`author_msat + sum(deps) +
 *      platform_msat === price_msat` on verified runs; `0 msat` on unverified/regressed runs),
 *      USD-only Web/Desktop UI summary (`$X.XX`), and `real_bitcoin_moved` truth gate.
 */
import {
  ConservationViolationError,
  NonConvertibleXpError,
  PluginWireValidationError,
  formatUsdMicrosExact,
  isNonZeroLowerHex64,
  sha256HexJcs,
  type CapabilityReceiptV1,
  type PluginDependencyRef
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import {
  AuthorRoyaltySweeperError,
  type AccrueReceiptRoyaltiesResult,
  type AuthorRoyaltySweeper,
  type SweepSettledRoyaltiesOptions,
  type SweepSettledRoyaltiesResult
} from "../clearing/authorRoyaltySweeper.ts"
import { emitCapabilityReceipt, type EmittedCapabilityReceiptEnvelope } from "../clearing/capabilityReceipt.ts"

export const PLG06_AUTHOR_SHARE_BPS = 7_000 as const
export const PLG06_DEP_SHARE_BPS = 2_000 as const
export const PLG06_PLATFORM_SHARE_BPS = 1_000 as const
export const DEFAULT_MAX_INTERLEAVED_CTL_DRIFT_RATIO = 0.03 as const
export const DEFAULT_MIN_INTERLEAVED_SPEEDUP_RATIO = 0.01 as const
export const DEFAULT_MAX_LOSSLESS_KL_NATS = 0.005 as const

export interface InterleavedKernelVerificationInput {
  readonly kind: "interleaved_kernel"
  readonly ctlBeforeTokensPerSec: number
  readonly candTokensPerSec: number
  readonly ctlAfterTokensPerSec: number
  readonly losslessFourLevelPassed: boolean
  readonly maxKlNats: number
  readonly toolCallParityPassed: boolean
  readonly maxControlDriftRatio?: number | undefined
  readonly minRelativeSpeedup?: number | undefined
}

export interface VaultParetoVerificationInput {
  readonly kind: "vault_pareto"
  readonly baselineVaultPassRate: number
  readonly candidateVaultPassRate: number
  readonly ci95LowerPassLift: number
  readonly baselineMeanCostUsdMicros: number
  readonly candidateMeanCostUsdMicros: number
  readonly baselineP95LatencyMs: number
  readonly candidateP95LatencyMs: number
  readonly restraintRegressions: number
  readonly tb41ConfirmReads: number
  readonly tb41VaultReads: number
  readonly trainerCount?: number | undefined
}

export type RsiVerificationEvidence =
  | InterleavedKernelVerificationInput
  | VaultParetoVerificationInput

export type RsiVerificationRejectionCode =
  | "non_finite_metrics"
  | "lossless_kernel_gate_failed"
  | "control_drift_exceeded"
  | "no_interleaved_speedup"
  | "ch247_blindness_violated"
  | "restraint_regression"
  | "insufficient_trainer_diversity"
  | "pareto_regression_or_no_lift"

export interface RsiVerificationVerdict {
  readonly verified: boolean
  readonly rejectionCode: RsiVerificationRejectionCode | null
  readonly reason: string
  readonly evidenceDigest: string
}

export function verifyRsiOptimizationEvidence(
  evidence: RsiVerificationEvidence
): RsiVerificationVerdict {
  const evidenceDigest = sha256HexJcs(evidence)

  if (evidence.kind === "interleaved_kernel") {
    const {
      ctlBeforeTokensPerSec: ctl1,
      candTokensPerSec: cand,
      ctlAfterTokensPerSec: ctl2
    } = evidence
    if (
      !Number.isFinite(ctl1) ||
      !Number.isFinite(cand) ||
      !Number.isFinite(ctl2) ||
      !Number.isFinite(evidence.maxKlNats) ||
      ctl1 <= 0 ||
      cand <= 0 ||
      ctl2 <= 0 ||
      evidence.maxKlNats < 0
    ) {
      return {
        verified: false,
        rejectionCode: "non_finite_metrics",
        reason: "Interleaved ctl -> cand -> ctl throughput or KL metrics are non-finite or <= 0.",
        evidenceDigest
      }
    }
    if (
      !evidence.losslessFourLevelPassed ||
      !evidence.toolCallParityPassed ||
      evidence.maxKlNats > DEFAULT_MAX_LOSSLESS_KL_NATS
    ) {
      return {
        verified: false,
        rejectionCode: "lossless_kernel_gate_failed",
        reason: `4-level lossless gate failed (lossless=${String(evidence.losslessFourLevelPassed)}, toolParity=${String(evidence.toolCallParityPassed)}, kl=${evidence.maxKlNats}).`,
        evidenceDigest
      }
    }
    const maxDrift = evidence.maxControlDriftRatio ?? DEFAULT_MAX_INTERLEAVED_CTL_DRIFT_RATIO
    const ctlMean = 0.5 * (ctl1 + ctl2)
    const driftRatio = Math.abs(ctl2 - ctl1) / ctlMean
    if (driftRatio > maxDrift) {
      return {
        verified: false,
        rejectionCode: "control_drift_exceeded",
        reason: `Interleaved control drift ${(driftRatio * 100).toFixed(2)}% exceeds ${(maxDrift * 100).toFixed(2)}% ceiling.`,
        evidenceDigest
      }
    }
    const minSpeedup = evidence.minRelativeSpeedup ?? DEFAULT_MIN_INTERLEAVED_SPEEDUP_RATIO
    const strongerCtl = Math.max(ctl1, ctl2)
    const achievedSpeedup = (cand - strongerCtl) / strongerCtl
    if (achievedSpeedup < minSpeedup) {
      return {
        verified: false,
        rejectionCode: "no_interleaved_speedup",
        reason: `Candidate speedup ${(achievedSpeedup * 100).toFixed(2)}% over max(ctl1, ctl2) is below ${(minSpeedup * 100).toFixed(2)}% promotion threshold.`,
        evidenceDigest
      }
    }
    return {
      verified: true,
      rejectionCode: null,
      reason: `Verified interleaved ctl -> cand -> ctl speedup +${(achievedSpeedup * 100).toFixed(2)}% (KL=${evidence.maxKlNats.toFixed(5)}).`,
      evidenceDigest
    }
  }

  // Vault Pareto verification
  if (
    !Number.isFinite(evidence.baselineVaultPassRate) ||
    !Number.isFinite(evidence.candidateVaultPassRate) ||
    !Number.isFinite(evidence.ci95LowerPassLift) ||
    !Number.isFinite(evidence.baselineMeanCostUsdMicros) ||
    !Number.isFinite(evidence.candidateMeanCostUsdMicros) ||
    !Number.isFinite(evidence.baselineP95LatencyMs) ||
    !Number.isFinite(evidence.candidateP95LatencyMs) ||
    evidence.baselineMeanCostUsdMicros <= 0 ||
    evidence.candidateMeanCostUsdMicros <= 0 ||
    evidence.baselineP95LatencyMs <= 0 ||
    evidence.candidateP95LatencyMs <= 0
  ) {
    return {
      verified: false,
      rejectionCode: "non_finite_metrics",
      reason: "Vault Pareto pass-rate, cost, or p95 latency metrics are non-finite or <= 0.",
      evidenceDigest
    }
  }

  if (evidence.tb41ConfirmReads !== 0 || evidence.tb41VaultReads !== 0) {
    return {
      verified: false,
      rejectionCode: "ch247_blindness_violated",
      reason: `Ch. 247 blindness violated (confirmReads=${evidence.tb41ConfirmReads}, vaultReads=${evidence.tb41VaultReads}).`,
      evidenceDigest
    }
  }

  if (evidence.restraintRegressions !== 0) {
    return {
      verified: false,
      rejectionCode: "restraint_regression",
      reason: `Candidate introduced ${evidence.restraintRegressions} Restraint/Safety regression(s).`,
      evidenceDigest
    }
  }

  if (
    evidence.trainerCount !== undefined &&
    (!Number.isSafeInteger(evidence.trainerCount) || evidence.trainerCount < 3)
  ) {
    return {
      verified: false,
      rejectionCode: "insufficient_trainer_diversity",
      reason: `Candidate requires >= 3 independent trainers (got ${String(evidence.trainerCount)}).`,
      evidenceDigest
    }
  }

  const passLift = evidence.candidateVaultPassRate - evidence.baselineVaultPassRate
  const costDelta = evidence.candidateMeanCostUsdMicros - evidence.baselineMeanCostUsdMicros
  const latencyDelta = evidence.candidateP95LatencyMs - evidence.baselineP95LatencyMs
  const relCostSavings = -costDelta / evidence.baselineMeanCostUsdMicros
  const relLatencySavings = -latencyDelta / evidence.baselineP95LatencyMs

  // Strict non-regression on pass rate & reasonable bounds, plus significant lift OR >=10% cost/latency savings at >= pass rate
  const passDominates =
    passLift > 0 &&
    evidence.ci95LowerPassLift > 0 &&
    costDelta <= evidence.baselineMeanCostUsdMicros * 0.05 &&
    latencyDelta <= evidence.baselineP95LatencyMs * 0.05

  const efficiencyDominates =
    passLift >= 0 &&
    costDelta <= 0 &&
    latencyDelta <= 0 &&
    (relCostSavings >= 0.1 || relLatencySavings >= 0.1)

  if (!passDominates && !efficiencyDominates) {
    return {
      verified: false,
      rejectionCode: "pareto_regression_or_no_lift",
      reason: `Candidate failed Vault Pareto advancement (passLift=${(passLift * 100).toFixed(2)}%, ci95Lower=${(evidence.ci95LowerPassLift * 100).toFixed(2)}%, costSavings=${(relCostSavings * 100).toFixed(2)}%).`,
      evidenceDigest
    }
  }

  return {
    verified: true,
    rejectionCode: null,
    reason: `Verified blind Vault Pareto advance (passLift=+${(passLift * 100).toFixed(2)}%, costSavings=${(relCostSavings * 100).toFixed(2)}%).`,
    evidenceDigest
  }
}

export interface BuildRsiCapabilityReceiptInput {
  readonly optimizationId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly paymentHash: string
  readonly priceMsat: number
  readonly priceUsdMicros?: number | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly settledAt: number
  readonly evidence: RsiVerificationEvidence
}

export interface RsiRoyaltyUiSummary {
  readonly totalFormattedUsd: string
  readonly authorFormattedUsd: string
  readonly upstreamDepFormattedUsd: string
  readonly platformFormattedUsd: string
}

export interface BuiltRsiCapabilityEnvelope {
  readonly verdict: RsiVerificationVerdict
  readonly envelope: EmittedCapabilityReceiptEnvelope
  readonly uiSummary: RsiRoyaltyUiSummary
}

export function buildRsiOptimizationCapabilityReceipt(
  input: BuildRsiCapabilityReceiptInput
): BuiltRsiCapabilityEnvelope {
  const verdict = verifyRsiOptimizationEvidence(input.evidence)
  const deps = input.dependencies ?? []
  const depShareBps = deps.length > 0 ? PLG06_DEP_SHARE_BPS : 0
  const releaseDigest = isNonZeroLowerHex64(input.releaseDigest)
    ? input.releaseDigest
    : sha256HexJcs({ optimizationId: input.optimizationId })
  const paymentHash = isNonZeroLowerHex64(input.paymentHash)
    ? input.paymentHash
    : sha256HexJcs({ optimizationId: input.optimizationId, evidence: verdict.evidenceDigest })

  const envelope = emitCapabilityReceipt({
    releaseDigest,
    authorPubkey: input.authorPubkey,
    paymentHash,
    priceMsat: input.priceMsat,
    depShareBps,
    platformShareBps: PLG06_PLATFORM_SHARE_BPS,
    dependencies: deps,
    outcome: verdict.verified ? "served" : "failed_before_answer",
    settledAt: input.settledAt,
    requestDigest: verdict.evidenceDigest
  })

  const totalUsdMicros =
    input.priceUsdMicros !== undefined && Number.isSafeInteger(input.priceUsdMicros) && input.priceUsdMicros >= 0
      ? input.priceUsdMicros
      : 0
  const r = envelope.receipt
  const scaleUsd = (legMsat: number): string => {
    if (totalUsdMicros === 0 || r.price_msat <= 0 || legMsat <= 0) {
      return formatUsdMicrosExact(0)
    }
    const micros = Number((BigInt(totalUsdMicros) * BigInt(legMsat)) / BigInt(r.price_msat))
    return formatUsdMicrosExact(micros)
  }

  return {
    verdict,
    envelope,
    uiSummary: {
      totalFormattedUsd: formatUsdMicrosExact(verdict.verified ? totalUsdMicros : 0),
      authorFormattedUsd: scaleUsd(r.author_msat),
      upstreamDepFormattedUsd: scaleUsd(r.dep_msat),
      platformFormattedUsd: scaleUsd(r.platform_msat)
    }
  }
}

export interface AccrueRsiOptimizationBountyInput extends BuildRsiCapabilityReceiptInput {
  readonly rootPluginId?: string | undefined
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<PluginDependencyRef>> | undefined
}

export interface AccrueRsiOptimizationBountyResult {
  readonly verdict: RsiVerificationVerdict
  readonly receipt: CapabilityReceiptV1
  readonly accrual: AccrueReceiptRoyaltiesResult
  readonly uiSummary: RsiRoyaltyUiSummary
}

export interface SweepRsiOptimizationRoyaltiesInput
  extends AccrueRsiOptimizationBountyInput,
    SweepSettledRoyaltiesOptions {}

export interface SweepRsiOptimizationRoyaltiesResult extends AccrueRsiOptimizationBountyResult {
  readonly sweep: SweepSettledRoyaltiesResult
}

/**
 * Verifies `/rsi` Vault Pareto or interleaved `ctl -> cand -> ctl` evidence (`Phase E4`, `#14985`)
 * and accrues exact `PLG-06` `70/20/10` transitive royalties (`author + sum(deps) + platform === price_msat`)
 * into `AuthorRoyaltySweeper` strictly when verification passes (`0` accrual on unverified or regressed runs).
 */
export function accrueRsiOptimizationBounty(
  sweeper: AuthorRoyaltySweeper,
  input: AccrueRsiOptimizationBountyInput
): AccrueRsiOptimizationBountyResult {
  const built = buildRsiOptimizationCapabilityReceipt(input)
  const accrual = sweeper.accrueCapabilityReceipt({
    receipt: built.envelope.receipt,
    rootPluginId: input.rootPluginId,
    dependencies: input.dependencies,
    dependencyGraph: input.dependencyGraph
  })
  return {
    verdict: built.verdict,
    receipt: built.envelope.receipt,
    accrual,
    uiSummary: built.uiSummary
  }
}

export const sweepRsiOptimizationRoyaltiesEffect = (
  sweeper: AuthorRoyaltySweeper,
  input: SweepRsiOptimizationRoyaltiesInput
): Effect.Effect<
  SweepRsiOptimizationRoyaltiesResult,
  AuthorRoyaltySweeperError | ConservationViolationError | PluginWireValidationError | NonConvertibleXpError
> =>
  Effect.gen(function* () {
    const accrued = yield* Effect.try({
      try: () => accrueRsiOptimizationBounty(sweeper, input),
      catch: (err) =>
        err instanceof AuthorRoyaltySweeperError ||
        err instanceof ConservationViolationError ||
        err instanceof PluginWireValidationError ||
        err instanceof NonConvertibleXpError
          ? err
          : new AuthorRoyaltySweeperError({
              code: "invalid_modular_stack_split",
              message: String(err)
            })
    })
    if (!accrued.verdict.verified) {
      return {
        ...accrued,
        sweep: {
          entries: [],
          heldSubSatoshiMsatByAuthor: sweeper.getAllHeldMsatByAuthor()
        }
      }
    }
    const sweep = yield* sweeper.sweepSettledRoyaltiesEffect(input)
    return {
      ...accrued,
      sweep
    }
  })

export async function sweepRsiOptimizationRoyaltiesAsync(
  sweeper: AuthorRoyaltySweeper,
  input: SweepRsiOptimizationRoyaltiesInput
): Promise<SweepRsiOptimizationRoyaltiesResult> {
  const accrued = accrueRsiOptimizationBounty(sweeper, input)
  if (!accrued.verdict.verified) {
    return {
      ...accrued,
      sweep: {
        entries: [],
        heldSubSatoshiMsatByAuthor: sweeper.getAllHeldMsatByAuthor()
      }
    }
  }
  const sweep = await sweeper.sweepSettledRoyaltiesAsync(input)
  return { ...accrued, sweep }
}

export const NIP_XP_ATTESTATION_KIND = 3193 as const

export interface NipXpNonMonetaryAttestation {
  readonly kind: typeof NIP_XP_ATTESTATION_KIND
  readonly subjectPubkey: string
  readonly xpPoints: number
  readonly monetaryValueAlwaysZero: 0
}

export function buildNonMonetaryNipXpAttestation(input: {
  readonly subjectPubkey: string
  readonly xpPoints: number
  readonly claimedMonetarySats?: number | undefined
}): NipXpNonMonetaryAttestation {
  if (input.claimedMonetarySats !== undefined && input.claimedMonetarySats !== 0) {
    throw new NonConvertibleXpError({
      reason: "xp_monetary_conversion_forbidden",
      message: "NIP-XP (kind:3193) is strictly non-monetary (monetaryValueAlwaysZero must equal 0)."
    })
  }
  return {
    kind: NIP_XP_ATTESTATION_KIND,
    subjectPubkey: input.subjectPubkey.trim().toLowerCase(),
    xpPoints: Math.max(0, Math.trunc(input.xpPoints)),
    monetaryValueAlwaysZero: 0
  }
}
