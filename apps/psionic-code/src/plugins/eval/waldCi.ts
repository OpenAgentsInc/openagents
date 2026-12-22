/**
 * Stage 5 (`PLG-05`, `#14932`) — Psionic Gym Paired & Sequential 95% Wald Confidence Intervals.
 *
 * Computes paired capability ablation differences (`with - without`), standard errors,
 * Wilson/Agresti-Coull boundary stabilization for small-n zero-variance discordant strata,
 * and sequential stopping trajectories (`continue` | `stop_better` | `stop_worse` | `max_pairs_reached`).
 *
 * Strictly obeys `local-psionic` purity (`SPEC.md` §1.3) and `wire-check` (`SPEC.md` §1.5):
 * - Imports `WaldCi95` from `@openagentsinc/shared/plugin-vnext.ts` (zero raw schema literals)
 * - Uses `Schema.TaggedError` exclusively
 */
import { WaldCi95Schema, type WaldCi95 } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Schema from "effect/Schema"

export { WaldCi95Schema, type WaldCi95 }

export const WALD_Z_95 = 1.959964 as const
export const DEFAULT_SEQUENTIAL_MIN_PAIRS = 8 as const
export const DEFAULT_SEQUENTIAL_MAX_PAIRS = 200 as const

const ZERO_VARIANCE_EPSILON = 1e-15

export class WaldCiError extends Schema.TaggedError<WaldCiError>()("WaldCiError", {
  reason: Schema.Literals([
    "empty_pairs",
    "invalid_score_value",
    "invalid_z_value",
    "invalid_sequential_bounds"
  ]),
  message: Schema.String
}) {}

export interface PairedOutcomeObservation {
  readonly caseId?: string | undefined
  readonly withoutScore: number
  readonly withScore: number
}

export interface WaldCiOptions {
  /** Two-sided normal critical value (defaults to `1.959964` for 95% Wald CI). */
  readonly zValue?: number | undefined
  /**
   * When `true` (default), applies Wilson/Agresti-Coull discordant-sign boundary stabilization
   * whenever `sampleVariance === 0` and `mean !== 0` (or `n === 1`), preventing 1–3 trial
   * zero-variance flukes from claiming infinite precision while keeping tied zero-diff strata
   * (`without === with` across all `n >= 2` pairs) at exact `se = 0, ci95 = [0, 0]`.
   */
  readonly boundaryStabilization?: boolean | undefined
  /**
   * Optional flag to also apply boundary stabilization when all `n` pairs tie (`d_i === 0`).
   * Defaults to `false` so deterministic safety strata (`1.0 vs 1.0`) emit exact `[0, 0]`.
   */
  readonly stabilizeTiedZeroStrata?: boolean | undefined
}

export type SequentialWaldDecision =
  | "continue"
  | "stop_better"
  | "stop_worse"
  | "max_pairs_reached"

export interface SequentialWaldStep {
  readonly stepIndex: number
  readonly wald: WaldCi95
  readonly withoutPassRate: number
  readonly withPassRate: number
  readonly decision: SequentialWaldDecision
}

export interface SequentialWaldConfig extends WaldCiOptions {
  readonly minPairs?: number | undefined
  readonly maxPairs?: number | undefined
}

function roundMetric6(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0
  const rounded = Math.round(value * 1_000_000) / 1_000_000
  return Object.is(rounded, -0) ? 0 : rounded
}

function clampPairedDifferenceBound(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value > 1) return 1
  if (value < -1) return -1
  return value
}

function assertValidUnitScore(score: number, label: string, index: number): void {
  if (!Number.isFinite(score) || score < 0 || score > 1) {
    throw new WaldCiError({
      reason: "invalid_score_value",
      message: `Invalid ${label} (${String(score)}) at pair index ${index}; expected finite number in [0, 1].`
    })
  }
}

/**
 * Computes paired difference summary and 95% Wald confidence interval:
 *   `mean = mean(Y_with - Y_without)`
 *   `[mean - 1.959964 * se, mean + 1.959964 * se]`
 *
 * When all `n` paired differences have zero sample variance and `mean !== 0` (e.g., every
 * Reach task went `0 -> 1` on a small suite), applies Wilson score sign-test boundary
 * stabilization `se = (2 * z * |mean|) / (n + z^2)` so `ci95Lower = mean * (n - z^2)/(n + z^2)`
 * requires `n >= 4` concordant pairs before crossing `0`.
 */
export function computePairedWaldCi95(
  pairs: ReadonlyArray<PairedOutcomeObservation>,
  options: WaldCiOptions = {}
): {
  readonly withoutMean: number
  readonly withMean: number
  readonly wald: WaldCi95
  readonly boundaryStabilized: boolean
} {
  const nPairs = pairs.length
  if (nPairs === 0) {
    throw new WaldCiError({
      reason: "empty_pairs",
      message: "Cannot compute paired 95% Wald confidence interval over 0 observations."
    })
  }

  const z = options.zValue ?? WALD_Z_95
  if (!Number.isFinite(z) || z <= 0) {
    throw new WaldCiError({
      reason: "invalid_z_value",
      message: `Wald critical zValue must be a positive finite number (got ${String(z)}).`
    })
  }

  let sumWithout = 0
  let sumWith = 0
  const diffs = new Array<number>(nPairs)

  for (let i = 0; i < nPairs; i += 1) {
    const obs = pairs[i]!
    assertValidUnitScore(obs.withoutScore, "withoutScore", i)
    assertValidUnitScore(obs.withScore, "withScore", i)
    sumWithout += obs.withoutScore
    sumWith += obs.withScore
    diffs[i] = obs.withScore - obs.withoutScore
  }

  const withoutMean = sumWithout / nPairs
  const withMean = sumWith / nPairs
  const rawMean = (sumWith - sumWithout) / nPairs

  let sumSqDev = 0
  if (nPairs >= 2) {
    for (let i = 0; i < nPairs; i += 1) {
      const dev = diffs[i]! - rawMean
      sumSqDev += dev * dev
    }
  }
  const sampleVariance = nPairs >= 2 ? sumSqDev / (nPairs - 1) : 0

  const useBoundaryStabilization = options.boundaryStabilization !== false
  let se: number
  let boundaryStabilized = false

  if (nPairs >= 2 && sampleVariance > ZERO_VARIANCE_EPSILON) {
    se = Math.sqrt(sampleVariance / nPairs)
  } else if (!useBoundaryStabilization) {
    se = 0
  } else if (Math.abs(rawMean) <= ZERO_VARIANCE_EPSILON && nPairs >= 2 && !options.stabilizeTiedZeroStrata) {
    se = 0
  } else {
    const zSq = z * z
    const effectMagnitude = Math.max(Math.abs(rawMean), options.stabilizeTiedZeroStrata ? 0.5 : 1)
    se = (2 * z * effectMagnitude) / (nPairs + zSq)
    boundaryStabilized = true
  }

  const mean = roundMetric6(rawMean)
  const roundedSe = roundMetric6(se)
  const halfWidth = z * se
  const ci95Lower = roundMetric6(clampPairedDifferenceBound(rawMean - halfWidth))
  const ci95Upper = roundMetric6(clampPairedDifferenceBound(rawMean + halfWidth))

  return {
    withoutMean: roundMetric6(withoutMean),
    withMean: roundMetric6(withMean),
    wald: {
      mean,
      se: roundedSe,
      ci95Lower: Math.min(ci95Lower, ci95Upper),
      ci95Upper: Math.max(ci95Lower, ci95Upper),
      nPairs
    },
    boundaryStabilized
  }
}

/**
 * Stateful sequential paired-trial tracker (`claude plugin eval` sequential Wald pattern).
 * Evaluates 95% Wald CIs after each paired observation and signals early stopping once
 * `nPairs >= minPairs` and the 95% CI strictly excludes `0` (`ci95Lower > 0` or `ci95Upper < 0`).
 */
export class SequentialWaldTracker {
  private readonly minPairs: number
  private readonly maxPairs: number
  private readonly ciOptions: WaldCiOptions
  private readonly observations: Array<PairedOutcomeObservation> = []
  private readonly history: Array<SequentialWaldStep> = []

  constructor(config: SequentialWaldConfig = {}) {
    const minPairs = config.minPairs ?? DEFAULT_SEQUENTIAL_MIN_PAIRS
    const maxPairs = config.maxPairs ?? DEFAULT_SEQUENTIAL_MAX_PAIRS
    if (
      !Number.isInteger(minPairs) ||
      minPairs < 1 ||
      !Number.isInteger(maxPairs) ||
      maxPairs < minPairs
    ) {
      throw new WaldCiError({
        reason: "invalid_sequential_bounds",
        message: `Invalid sequential Wald bounds: minPairs=${String(minPairs)}, maxPairs=${String(maxPairs)}.`
      })
    }
    this.minPairs = minPairs
    this.maxPairs = maxPairs
    this.ciOptions = {
      zValue: config.zValue,
      boundaryStabilization: config.boundaryStabilization,
      stabilizeTiedZeroStrata: config.stabilizeTiedZeroStrata
    }
  }

  recordPair(observation: PairedOutcomeObservation): SequentialWaldStep {
    this.observations.push(observation)
    const computed = computePairedWaldCi95(this.observations, this.ciOptions)
    const n = this.observations.length

    let decision: SequentialWaldDecision = "continue"
    if (n >= this.minPairs) {
      if (computed.wald.ci95Lower > 0 && computed.wald.mean > 0) {
        decision = "stop_better"
      } else if (computed.wald.ci95Upper < 0 && computed.wald.mean < 0) {
        decision = "stop_worse"
      } else if (n >= this.maxPairs) {
        decision = "max_pairs_reached"
      }
    }

    const step: SequentialWaldStep = {
      stepIndex: n - 1,
      wald: computed.wald,
      withoutPassRate: computed.withoutMean,
      withPassRate: computed.withMean,
      decision
    }
    this.history.push(step)
    return step
  }

  getObservations(): ReadonlyArray<PairedOutcomeObservation> {
    return [...this.observations]
  }

  getSteps(): ReadonlyArray<SequentialWaldStep> {
    return [...this.history]
  }

  latestStep(): SequentialWaldStep | undefined {
    return this.history[this.history.length - 1]
  }
}

/**
 * Evaluates a stream of paired observations under sequential 95% Wald stopping rules.
 */
export function evaluateSequentialWaldSeries(
  pairs: ReadonlyArray<PairedOutcomeObservation>,
  config: SequentialWaldConfig = {}
): {
  readonly finalStep: SequentialWaldStep
  readonly steps: ReadonlyArray<SequentialWaldStep>
  readonly stoppedEarly: boolean
} {
  if (pairs.length === 0) {
    throw new WaldCiError({
      reason: "empty_pairs",
      message: "Sequential Wald series requires at least 1 paired observation."
    })
  }
  const tracker = new SequentialWaldTracker(config)
  let stoppedEarly = false
  for (let i = 0; i < pairs.length; i += 1) {
    const step = tracker.recordPair(pairs[i]!)
    if (
      (step.decision === "stop_better" || step.decision === "stop_worse") &&
      i < pairs.length - 1
    ) {
      stoppedEarly = true
      break
    }
    if (step.decision === "max_pairs_reached" && i < pairs.length - 1) {
      stoppedEarly = true
      break
    }
  }
  const steps = tracker.getSteps()
  return {
    finalStep: steps[steps.length - 1]!,
    steps,
    stoppedEarly
  }
}
