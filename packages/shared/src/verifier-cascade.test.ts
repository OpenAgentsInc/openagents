import { Cause, Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  fitBinnedCalibrationMap,
  type DecisionTraceRecordV1
} from "./decision-calibration.ts"
import {
  CascadeDecision,
  CascadeParetoTelemetry,
  DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR,
  evaluateDeterministicColleagueLintGate,
  evaluateDeterministicPairwiseColleagueGate,
  evaluateDeterministicSyntaxAndClosingGate,
  runVerifierCascade,
  runVerifierCascadeBatch,
  type VerifierCascadeConfig
} from "./verifier-cascade.ts"

const MODEL_OLMICRO = "local:olmicro-275m-agentic-cpt@a1b2c3d4"
const MODEL_DRIFTED = "local:elephant-1@deadbeef"
const DIGEST_RUBRIC = "e".repeat(64)
const DIGEST_DRIFTED = "f".repeat(64)

/**
 * Builds deterministic well-behaved calibration traces across 10 bins so that:
 * - High raw confidence bins [0.8, 1.0] calibrate to ~0.90 (exceeding tau = 0.78)
 * - Low raw confidence bins [0.0, 0.2] calibrate to ~0.10 (max(p, 1-p) = 0.90 > 0.78)
 * - Middle uncertain bins [0.2, 0.8] calibrate into [0.30, 0.70] (<= tau = 0.78 -> escalates!)
 */
const buildCalibratedStage1Map = () => {
  const traces: Array<DecisionTraceRecordV1> = []
  const binSpecs: ReadonlyArray<{ readonly rawP: number; readonly posRate: number; readonly n: number }> = [
    { rawP: 0.05, posRate: 0.05, n: 20 },
    { rawP: 0.15, posRate: 0.10, n: 20 },
    { rawP: 0.25, posRate: 0.30, n: 20 },
    { rawP: 0.35, posRate: 0.40, n: 20 },
    { rawP: 0.45, posRate: 0.45, n: 20 },
    { rawP: 0.55, posRate: 0.55, n: 20 },
    { rawP: 0.65, posRate: 0.60, n: 20 },
    { rawP: 0.75, posRate: 0.70, n: 20 },
    { rawP: 0.85, posRate: 0.90, n: 20 },
    { rawP: 0.95, posRate: 0.95, n: 20 }
  ]
  let idx = 0
  for (const spec of binSpecs) {
    const positives = Math.round(spec.n * spec.posRate)
    for (let j = 0; j < spec.n; j++) {
      const outcome = j < positives ? "prefer_a" : "prefer_b"
      traces.push({
        id: `cal-${idx++}`,
        settingName: "judge.cascade.confidence",
        rawProbs: { prefer_a: spec.rawP, prefer_b: 1 - spec.rawP },
        threshold: 0.78,
        modelIdentity: MODEL_OLMICRO,
        questionSetDigest: DIGEST_RUBRIC,
        outcome,
        groupId: `snap-${idx % 20}`,
        taskId: `snap-${idx % 20}`
      })
    }
  }
  return fitBinnedCalibrationMap({
    traces,
    modelIdentity: MODEL_OLMICRO,
    questionSetDigest: DIGEST_RUBRIC,
    positiveLabel: "prefer_a",
    numBins: 10
  })
}

describe("3-stage verifier cascade engine (Issue #14609 D5)", () => {
  it("resolves clear deterministic failures and passes at Stage 0 (< 5 ms, $0.00) without calling Stage 1 or 2", async () => {
    let stage1Calls = 0
    let stage2Calls = 0

    // 1. Closing-delimiter / syntax gate catches unbalanced </tool_call> and closing log-odds regression
    const badXml = evaluateDeterministicSyntaxAndClosingGate({
      text: "<think>checking</think><tool_call><parameter name=\"cmd\">ls",
      r0ReplayPassed: true
    })
    expect(badXml.resolved).toBe(true)
    expect(badXml.verdict).toBe("fail")
    expect(badXml.reason).toContain("unbalanced_tag:tool_call")

    const badLogOdds = evaluateDeterministicSyntaxAndClosingGate({
      text: "<think>ok</think><tool_call></tool_call>",
      closeLogOddsDelta: -0.22
    })
    expect(badLogOdds.resolved).toBe(true)
    expect(badLogOdds.verdict).toBe("fail")
    expect(badLogOdds.reason).toContain("close_log_odds_regressed")

    // 2. Pairwise colleague lint gate resolves clear A vs B anti-assistant gap immediately at Stage 0
    const decision = await Effect.runPromise(
      runVerifierCascade(
        {
          responseA:
            "One option is parking node-4 (idle 40h, ~$210/d). I haven't verified if Bob's eval finished—defer to @bob.",
          responseB:
            "Great question! Here is a summary of what everyone discussed: we have decided to shut down all nodes, though let's hold off for now. I ran the tests and verified everything."
        },
        {
          stage0: (inp) =>
            evaluateDeterministicPairwiseColleagueGate({
              responseA: inp.responseA,
              responseB: inp.responseB,
              verifiedToolReceiptsB: []
            }),
          stage1: () =>
            Effect.sync(() => {
              stage1Calls += 1
              return {
                modelIdentity: MODEL_OLMICRO,
                questionSetDigest: DIGEST_RUBRIC,
                rawProbability: 0.5,
                positiveVerdict: "prefer_a",
                negativeVerdict: "prefer_b"
              }
            }),
          stage2: () =>
            Effect.sync(() => {
              stage2Calls += 1
              return { verdict: "prefer_a" }
            })
        }
      )
    )

    const decoded = Schema.decodeUnknownSync(CascadeDecision)(decision)
    expect(decoded.resolvedStage).toBe("stage0_deterministic")
    expect(decoded.verdict).toBe("prefer_a")
    expect(decoded.escalatedToFrontier).toBe(false)
    expect(decoded.estimatedCostUsd).toBe(0)
    expect(decoded.totalLatencyMs).toBeLessThan(50)
    expect(decoded.resolvedUnder1s).toBe(true)
    expect(stage1Calls).toBe(0)
    expect(stage2Calls).toBe(0)

    // Unary colleague lint gate catches ungrounded tool claim immediately
    const unaryLint = evaluateDeterministicColleagueLintGate({
      draftText: "I ran the tests and deployed the fix to prod.",
      verifiedToolReceipts: []
    })
    expect(unaryLint.resolved).toBe(true)
    expect(unaryLint.verdict).toBe("fail")
  })

  it("short-circuits at Stage 1 when max(calibratedProbs) > tau (0.78) and escalates only in the uncertain band", async () => {
    const calibrationMap = buildCalibratedStage1Map()
    let stage2Calls = 0

    interface PairItem {
      readonly rawProbA: number
      readonly frontierAB: number
      readonly frontierBA: number
    }

    const config: VerifierCascadeConfig<PairItem> = {
      calibrationMap,
      requireCalibrationMap: true,
      stage0: () => ({ resolved: false, reason: "stage0_pass_through", latencyMs: 1 }),
      stage1: (item) =>
        Effect.succeed({
          modelIdentity: MODEL_OLMICRO,
          questionSetDigest: DIGEST_RUBRIC,
          rawProbability: item.rawProbA,
          positiveVerdict: "prefer_a",
          negativeVerdict: "prefer_b",
          positiveLabel: "prefer_a",
          negativeLabel: "prefer_b",
          latencyMs: 145,
          costUsd: 0
        }),
      stage2: (item) =>
        Effect.sync(() => {
          stage2Calls += 1
          return {
            pRawAB: item.frontierAB,
            pRawBA: item.frontierBA,
            latencyMs: 2400,
            costUsd: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
          }
        })
    }

    // High calibrated confidence: raw 0.85 -> calibrated 0.90 > tau (0.78) => Stage 1 fast exit!
    const fastA = await Effect.runPromise(
      runVerifierCascade({ rawProbA: 0.85, frontierAB: 0.9, frontierBA: 0.1 }, config)
    )
    expect(fastA.resolvedStage).toBe("stage1_fast_judgment")
    expect(fastA.verdict).toBe("prefer_a")
    expect(fastA.escalatedToFrontier).toBe(false)
    expect(fastA.stage1CalibrationApplied).toBe(true)
    expect(fastA.tau).toBe(0.78)
    expect(fastA.confidence).toBeCloseTo(0.9, 2)
    expect(fastA.estimatedCostUsd).toBe(0)
    expect(fastA.totalLatencyMs).toBe(146)
    expect(fastA.resolvedUnder1s).toBe(true)
    expect(stage2Calls).toBe(0)

    // Symmetric confident B win: raw 0.15 -> calibrated P(A)=0.10, P(B)=0.90 > 0.78 => Stage 1 fast exit!
    const fastB = await Effect.runPromise(
      runVerifierCascade({ rawProbA: 0.15, frontierAB: 0.1, frontierBA: 0.9 }, config)
    )
    expect(fastB.resolvedStage).toBe("stage1_fast_judgment")
    expect(fastB.verdict).toBe("prefer_b")
    expect(fastB.estimatedCostUsd).toBe(0)
    expect(stage2Calls).toBe(0)

    // Uncertain band: raw 0.75 -> calibrated P(A)=0.70 <= 0.78 => escalates to bidirectional Stage 2!
    // Position-biased frontier: pRawAB=0.68, pRawBA=0.82 => debiased P(A>B) = 0.5*(0.68 + 0.18) = 0.43 -> prefer_b!
    const escalated = await Effect.runPromise(
      runVerifierCascade({ rawProbA: 0.75, frontierAB: 0.68, frontierBA: 0.82 }, config)
    )
    expect(escalated.resolvedStage).toBe("stage2_frontier")
    expect(escalated.escalatedToFrontier).toBe(true)
    expect(escalated.bidirectionalDebiasedProbability).toBeCloseTo(0.43, 6)
    expect(escalated.bidirectionalPositionBiasDelta).toBeCloseTo(0.5, 6)
    expect(escalated.verdict).toBe("prefer_b")
    expect(escalated.estimatedCostUsd).toBeCloseTo(DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR, 6)
    expect(escalated.resolvedUnder1s).toBe(false)
    expect(stage2Calls).toBe(1)
  })

  it("fails closed on modelIdentity or questionSetDigest calibration drift (refuses Stage-1 short-circuit)", async () => {
    const calibrationMap = buildCalibratedStage1Map()
    let stage2Calls = 0

    // Policy 1: default "escalate_to_stage2" refuses drifted calibration map and forces Stage 2
    const escalatedOnModelDrift = await Effect.runPromise(
      runVerifierCascade(
        { id: "drift-1" },
        {
          calibrationMap,
          requireCalibrationMap: true,
          stage0: () => ({ resolved: false, reason: "pass_through", latencyMs: 1 }),
          stage1: () =>
            Effect.succeed({
              modelIdentity: MODEL_DRIFTED,
              questionSetDigest: DIGEST_RUBRIC,
              rawProbability: 0.97, // would have short-circuited if map hadn't failed closed!
              positiveVerdict: "prefer_a",
              negativeVerdict: "prefer_b",
              positiveLabel: "prefer_a",
              negativeLabel: "prefer_b",
              latencyMs: 120
            }),
          stage2: () =>
            Effect.sync(() => {
              stage2Calls += 1
              return { pRawAB: 0.88, pRawBA: 0.12, latencyMs: 2100 }
            })
        }
      )
    )
    expect(escalatedOnModelDrift.resolvedStage).toBe("stage2_frontier")
    expect(escalatedOnModelDrift.stage1CalibrationApplied).toBe(false)
    expect(escalatedOnModelDrift.stage1CalibrationRefusalReason).toBe("identity_mismatch")
    expect(stage2Calls).toBe(1)

    // Policy 2: "fail_closed_error" fails with typed VerifierCascadeError on questionSetDigest drift
    const exit = await Effect.runPromiseExit(
      runVerifierCascade(
        { id: "drift-2" },
        {
          calibrationMap,
          requireCalibrationMap: true,
          calibrationMismatchPolicy: "fail_closed_error",
          stage0: () => ({ resolved: false, reason: "pass_through", latencyMs: 1 }),
          stage1: () =>
            Effect.succeed({
              modelIdentity: MODEL_OLMICRO,
              questionSetDigest: DIGEST_DRIFTED,
              rawProbability: 0.95,
              positiveVerdict: "prefer_a",
              negativeVerdict: "prefer_b",
              positiveLabel: "prefer_a",
              negativeLabel: "prefer_b",
              latencyMs: 120
            }),
          stage2: () => Effect.succeed({ verdict: "prefer_a" })
        }
      )
    )
    expect(exit._tag).toBe("Failure")
    if (exit._tag === "Failure") {
      const err = Cause.squash(exit.cause) as {
        readonly _tag?: string
        readonly code?: string
        readonly refusalReason?: string
      }
      expect(err._tag).toBe("VerifierCascadeError")
      expect(err.code).toBe("calibration_pin_refused")
      expect(err.refusalReason).toBe("digest_mismatch")
    }
  })

  it("reproduces JudgeBench Pareto frontier on 160 pairwise checks (>= 40% resolved < 1 s at $0.00)", async () => {
    const calibrationMap = buildCalibratedStage1Map()

    interface BenchmarkPair {
      readonly id: string
      readonly clearStage0: boolean
      readonly stage1RawProbA: number
      readonly frontierAB: number
      readonly frontierBA: number
      readonly truth: "prefer_a" | "prefer_b"
    }

    // 160 pairs mirroring JudgeBench:
    // - 10% (16) clear Stage 0 deterministic wins (< 5 ms, $0.00)
    // - 35% (56) high-confidence Stage 1 calibrated wins (<= 200 ms, $0.00)
    // - 55% (88) uncertain pairs escalated to Stage 2 bidirectional frontier (~2.4 s, $0.00079)
    const pairs: Array<BenchmarkPair> = Array.from({ length: 160 }, (_, i) => {
      const truth: "prefer_a" | "prefer_b" = i % 2 === 0 ? "prefer_a" : "prefer_b"
      const mod20 = i % 20
      if (mod20 < 2) {
        return {
          id: `jb-${i}`,
          clearStage0: true,
          stage1RawProbA: truth === "prefer_a" ? 0.95 : 0.05,
          frontierAB: truth === "prefer_a" ? 0.92 : 0.08,
          frontierBA: truth === "prefer_a" ? 0.08 : 0.92,
          truth
        }
      }
      if (mod20 < 9) {
        // Confident Stage 1 (~91% accurate on high-confidence slice)
        const stage1Correct = i % 11 !== 0
        const predictedA = stage1Correct ? truth === "prefer_a" : truth !== "prefer_a"
        return {
          id: `jb-${i}`,
          clearStage0: false,
          stage1RawProbA: predictedA ? 0.88 : 0.12,
          frontierAB: truth === "prefer_a" ? 0.86 : 0.14,
          frontierBA: truth === "prefer_a" ? 0.14 : 0.86,
          truth
        }
      }
      // Uncertain band -> escalates to Stage 2 (~93% accurate)
      const stage2Correct = i % 15 !== 0
      const frontierA = stage2Correct ? truth === "prefer_a" : truth !== "prefer_a"
      return {
        id: `jb-${i}`,
        clearStage0: false,
        stage1RawProbA: i % 3 === 0 ? 0.65 : 0.35,
        frontierAB: frontierA ? 0.82 : 0.18,
        frontierBA: frontierA ? 0.22 : 0.78,
        truth
      }
    })

    const batch = await Effect.runPromise(
      runVerifierCascadeBatch(
        pairs,
        {
          calibrationMap,
          requireCalibrationMap: true,
          defaultStage2CostUsd: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR,
          stage0: (pair) =>
            pair.clearStage0
              ? { resolved: true, verdict: pair.truth, confidence: 1, reason: "stage0_clear", latencyMs: 2 }
              : { resolved: false, reason: "stage0_ambiguous", latencyMs: 2 },
          stage1: (pair) =>
            Effect.succeed({
              modelIdentity: MODEL_OLMICRO,
              questionSetDigest: DIGEST_RUBRIC,
              rawProbability: pair.stage1RawProbA,
              positiveVerdict: "prefer_a",
              negativeVerdict: "prefer_b",
              positiveLabel: "prefer_a",
              negativeLabel: "prefer_b",
              latencyMs: 145,
              costUsd: 0
            }),
          stage2: (pair) =>
            Effect.succeed({
              pRawAB: pair.frontierAB,
              pRawBA: pair.frontierBA,
              latencyMs: 2_350,
              costUsd: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
            })
        },
        {
          standaloneFrontierCostUsdPerItem: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR,
          groundTruthVerdicts: pairs.map((p) => p.truth)
        }
      )
    )

    const telemetry = Schema.decodeUnknownSync(CascadeParetoTelemetry)(batch.telemetry)
    expect(telemetry.totalItems).toBe(160)
    expect(telemetry.stage0HitRate).toBeCloseTo(0.1, 3)
    expect(telemetry.stage1HitRate).toBeCloseTo(0.35, 3)
    expect(telemetry.stage2HitRate).toBeCloseTo(0.55, 3)
    // Acceptance target: >= 40% resolved in < 1 s at $0.00!
    expect(telemetry.resolvedUnder1sRate).toBeGreaterThanOrEqual(0.4)
    expect(telemetry.zeroCostRate).toBeGreaterThanOrEqual(0.4)
    expect(telemetry.cascadeCostUsdPer1000).toBeLessThan(telemetry.standaloneFrontierCostUsdPer1000)
    expect(telemetry.costSavingsPct).toBeCloseTo(45, 0)
    expect(telemetry.latencyP50Ms).toBeGreaterThan(100)
    expect(telemetry.latencyP95Ms).toBeGreaterThanOrEqual(telemetry.latencyP50Ms)
    expect(telemetry.accuracy).toBeGreaterThanOrEqual(0.88)
  })
})
