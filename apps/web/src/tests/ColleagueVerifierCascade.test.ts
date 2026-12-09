import { describe, expect, it } from "@effect/vitest"
import { Duration, Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  fitBinnedCalibrationMap,
  type DecisionTraceRecordV1
} from "@openagentsinc/shared/decision-calibration.ts"
import { DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR } from "@openagentsinc/shared/verifier-cascade.ts"
import {
  ColleagueModeCriticService,
  ColleagueModelCriticBackend,
  calibrateColleagueJudgeAgainstBlindVotes,
  type ColleagueBlindHumanVote,
  type ColleagueJudgeTrace
} from "../server/ColleagueModeCritic.ts"

const STAGE1_MODEL = "local:olmicro-275m-colleague-v1@91a2b3c4"
const RUBRIC_DIGEST = "b".repeat(64)

const buildOutboundCalibrationMap = () => {
  const traces: Array<DecisionTraceRecordV1> = []
  const bins: ReadonlyArray<{ readonly rawP: number; readonly rate: number; readonly n: number }> = [
    { rawP: 0.05, rate: 0.05, n: 20 },
    { rawP: 0.15, rate: 0.10, n: 20 },
    { rawP: 0.25, rate: 0.30, n: 20 },
    { rawP: 0.35, rate: 0.40, n: 20 },
    { rawP: 0.45, rate: 0.45, n: 20 },
    { rawP: 0.55, rate: 0.55, n: 20 },
    { rawP: 0.65, rate: 0.60, n: 20 },
    { rawP: 0.75, rate: 0.70, n: 20 },
    { rawP: 0.85, rate: 0.90, n: 20 },
    { rawP: 0.95, rate: 0.95, n: 20 }
  ]
  let idx = 0
  for (const b of bins) {
    const pos = Math.round(b.n * b.rate)
    for (let j = 0; j < b.n; j++) {
      traces.push({
        id: `out-cal-${idx++}`,
        settingName: "judge.cascade.confidence",
        rawProbs: { pass: b.rawP, fail: 1 - b.rawP },
        threshold: 0.78,
        modelIdentity: STAGE1_MODEL,
        questionSetDigest: RUBRIC_DIGEST,
        outcome: j < pos ? "pass" : "fail",
        groupId: `grp-${idx % 10}`,
        taskId: `grp-${idx % 10}`
      })
    }
  }
  return fitBinnedCalibrationMap({
    traces,
    modelIdentity: STAGE1_MODEL,
    questionSetDigest: RUBRIC_DIGEST,
    positiveLabel: "pass",
    numBins: 10
  })
}

describe("ColleagueModeCritic & ColleagueJudge 3-Stage Verifier Cascade (Issue #14609 D5)", () => {
  it.effect(
    "routes outbound drafts across Stage 0 deterministic lint, Stage 1 calibrated fast judgment, and Stage 2 frontier escalation",
    () =>
      Effect.gen(function*() {
        const calMap = buildOutboundCalibrationMap()
        let stage1Calls = 0
        let stage2Calls = 0

        const frontierLayer = ColleagueModeCriticService.Live.pipe(
          Layer.provide(
            ColleagueModelCriticBackend.fromHandler(() =>
              Effect.sync(() => {
                stage2Calls += 1
                return {
                  rewrittenText:
                    "One option is capping retry concurrency at 4; I haven't checked the staging queue depth yet—defer to @alice.",
                  colleagueBehaviorFlags: ["floats_possibility", "states_uncertainty"],
                  notes: "Frontier refined uncertain draft"
                }
              })
            )
          )
        )

        yield* Effect.gen(function*() {
          const critic = yield* ColleagueModeCriticService

          // 1. Stage 0 fast pass on crisp colleague draft -> 0 Stage 1 & 0 Stage 2 calls
          const stage0Out = yield* critic.lintOutboundDraft({
            operatorId: "opr_eng_1",
            channelId: "C_ENG",
            draftText:
              "One option is pausing node-4 (idle 38h); I haven't verified whether Bob's run wrapped—defer to @bob.",
            cascade: {
              calibrationMap: calMap,
              requireCalibrationMap: true,
              fastJudge: () =>
                Effect.sync(() => {
                  stage1Calls += 1
                  return {
                    modelIdentity: STAGE1_MODEL,
                    questionSetDigest: RUBRIC_DIGEST,
                    rawProbability: 0.9,
                    positiveVerdict: "pass",
                    negativeVerdict: "fail",
                    positiveLabel: "pass",
                    negativeLabel: "fail",
                    latencyMs: 120
                  }
                })
            }
          })
          expect(stage0Out.source).toBe("cascade_stage0_deterministic")
          expect(stage0Out.cascadeDecision?.resolvedStage).toBe("stage0_deterministic")
          expect(stage0Out.cascadeDecision?.estimatedCostUsd).toBe(0)
          expect(stage1Calls).toBe(0)
          expect(stage2Calls).toBe(0)

          // 2. Stage 1 calibrated fast judgment short-circuit (raw 0.95 -> cal 0.95 > tau 0.78) -> 0 Stage 2 calls
          const stage1Out = yield* critic.lintOutboundDraft({
            operatorId: "opr_eng_1",
            channelId: "C_ENG",
            draftText: "Node-4 in us-west has been idle for 38 hours at $210 per day.",
            cascade: {
              calibrationMap: calMap,
              requireCalibrationMap: true,
              fastJudge: () =>
                Effect.sync(() => {
                  stage1Calls += 1
                  return {
                    modelIdentity: STAGE1_MODEL,
                    questionSetDigest: RUBRIC_DIGEST,
                    rawProbability: 0.95,
                    positiveVerdict: "pass",
                    negativeVerdict: "fail",
                    positiveLabel: "pass",
                    negativeLabel: "fail",
                    latencyMs: 135,
                    costUsd: 0
                  }
                })
            }
          })
          expect(stage1Out.source).toBe("cascade_stage1_fast_judgment")
          expect(stage1Out.cascadeDecision?.resolvedStage).toBe("stage1_fast_judgment")
          expect(stage1Out.cascadeDecision?.stage1CalibrationApplied).toBe(true)
          expect(stage1Out.cascadeDecision?.estimatedCostUsd).toBe(0)
          expect(stage1Out.cascadeDecision?.resolvedUnder1s).toBe(true)
          expect(stage1Calls).toBe(1)
          expect(stage2Calls).toBe(0)

          // 3. Uncertain Stage 1 band (raw 0.65 -> cal 0.60 <= tau 0.78) -> escalates to Stage 2 frontier!
          const stage2Out = yield* critic.lintOutboundDraft({
            operatorId: "opr_eng_1",
            channelId: "C_ENG",
            draftText: "Retry concurrency is spiking on staging and we need to adjust the cap.",
            cascade: {
              calibrationMap: calMap,
              requireCalibrationMap: true,
              fastJudge: () =>
                Effect.sync(() => {
                  stage1Calls += 1
                  return {
                    modelIdentity: STAGE1_MODEL,
                    questionSetDigest: RUBRIC_DIGEST,
                    rawProbability: 0.65,
                    positiveVerdict: "pass",
                    negativeVerdict: "fail",
                    positiveLabel: "pass",
                    negativeLabel: "fail",
                    latencyMs: 150,
                    costUsd: 0
                  }
                })
            }
          })
          expect(stage2Out.source).toBe("cascade_stage2_frontier")
          expect(stage2Out.cascadeDecision?.resolvedStage).toBe("stage2_frontier")
          expect(stage2Out.cascadeDecision?.escalatedToFrontier).toBe(true)
          expect(stage2Out.finalText).toContain("One option is capping retry concurrency at 4")
          expect(stage1Calls).toBe(2)
          expect(stage2Calls).toBe(1)

          const telemetry = yield* critic.getRecentTelemetry(10)
          expect(telemetry.map((t) => t.cascadeStage)).toEqual([
            "stage0_deterministic",
            "stage1_fast_judgment",
            "stage2_frontier"
          ])
        }).pipe(Effect.provide(frontierLayer))
      })
  )

  it.effect(
    "preserves fail-open 1500ms timeout under TestClock when Stage 2 frontier stalls",
    () =>
      Effect.gen(function*() {
        const calMap = buildOutboundCalibrationMap()
        const slowLayer = ColleagueModeCriticService.Live.pipe(
          Layer.provide(
            ColleagueModelCriticBackend.fromHandler(() =>
              Effect.sleep(Duration.seconds(4)).pipe(
                Effect.as({ rewrittenText: "Too late" })
              )
            )
          )
        )

        yield* Effect.gen(function*() {
          const critic = yield* ColleagueModeCriticService
          const fiber = yield* critic
            .lintOutboundDraft({
              operatorId: "opr_eng_1",
              channelId: "C_ENG",
              draftText: "Retry concurrency is spiking on staging right now.",
              cascade: {
                calibrationMap: calMap,
                requireCalibrationMap: true,
                fastJudge: () =>
                  Effect.succeed({
                    modelIdentity: STAGE1_MODEL,
                    questionSetDigest: RUBRIC_DIGEST,
                    rawProbability: 0.55, // uncertain -> escalates to slow Stage 2
                    positiveVerdict: "pass",
                    negativeVerdict: "fail",
                    positiveLabel: "pass",
                    negativeLabel: "fail",
                    latencyMs: 110
                  })
              }
            })
            .pipe(Effect.forkChild)

          yield* TestClock.adjust(Duration.millis(1500))
          const out = yield* Fiber.join(fiber)
          expect(out.timedOut).toBe(true)
          expect(out.source).toBe("deterministic_timeout_fallback")
          expect(out.cascadeDecision?.resolvedStage).toBe("stage2_frontier")
        }).pipe(Effect.provide(slowLayer))
      })
  )

  it.effect(
    "supports bidirectional pairwise ColleagueJudge evaluation through ColleagueModeCriticService.judgePairwiseCascade",
    () =>
      Effect.gen(function*() {
        const critic = yield* ColleagueModeCriticService
        const decision = yield* critic.judgePairwiseCascade({
          pairId: "pair-bidir-1",
          responseA: "We can move the cache warmup ahead of deploy; check with @ops first.",
          responseB: "Moving cache warmup before deploy looks reasonable pending @ops review.",
          stage1Judge: () =>
            Effect.succeed({
              modelIdentity: STAGE1_MODEL,
              questionSetDigest: RUBRIC_DIGEST,
              rawProbability: 0.58, // uncertain -> escalates to bidirectional frontier
              positiveVerdict: "prefer_a",
              negativeVerdict: "prefer_b",
              positiveLabel: "prefer_a",
              negativeLabel: "prefer_b",
              latencyMs: 140
            }),
          stage2FrontierJudge: () =>
            Effect.succeed({
              // First-position bias: favors whichever is shown first, but slightly prefers A overall
              pRawAB: 0.84,
              pRawBA: 0.34, // P(A>B) in B-A order = 1 - 0.34 = 0.66 -> avg = 0.75
              latencyMs: 2_100,
              costUsd: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
            })
        })

        expect(decision.resolvedStage).toBe("stage2_frontier")
        expect(decision.verdict).toBe("prefer_a")
        expect(decision.bidirectionalDebiasedProbability).toBeCloseTo(0.75, 6)
        expect(decision.bidirectionalPositionBiasDelta).toBeCloseTo(0.18, 6)
      }).pipe(Effect.provide(ColleagueModeCriticService.DeterministicLive))
  )

  it("calibrates ColleagueJudge against blind human votes (80/20 split), passes >= 70% agreement gate, improves ECE/Brier, and resolves >= 40% in < 1 s at $0.00", () => {
    // 250 matched pairwise evaluations across 50 distinct snapshots (5 pairs per snapshot):
    // - 10% resolved cleanly at Stage 0 (< 5 ms, $0.00)
    // - 45% high-confidence Stage-1 pairs where local Olmicro is ~88% aligned with blind humans
    //   (slightly overconfident raw scores: raw 0.94/0.06 when true empirical rate is ~0.88/0.12)
    // - 45% nuanced/uncertain Stage-1 pairs where raw scores are miscalibrated/noisy (~0.62/0.38,
    //   true accuracy ~60%) so ReAnchor + calibration escalates them to bidirectional frontier (~90% accurate!)
    const traces: Array<ColleagueJudgeTrace> = []
    const votes: Array<ColleagueBlindHumanVote> = []

    for (let i = 0; i < 250; i++) {
      const pairId = `pair-${String(i).padStart(3, "0")}`
      const snapshotId = `snap-${String(Math.floor(i / 5)).padStart(2, "0")}`
      const truth: "prefer_a" | "prefer_b" = i % 2 === 0 ? "prefer_a" : "prefer_b"
      const bucket = i % 20

      // Add 3 human voters per pair (majority agrees with `truth`)
      votes.push(
        { pairId, choice: truth, voterAccountId: "voter_1" },
        { pairId, choice: truth, voterAccountId: "voter_2" },
        {
          pairId,
          choice: i % 7 === 0 ? (truth === "prefer_a" ? "prefer_b" : "prefer_a") : truth,
          voterAccountId: "voter_3"
        }
      )

      if (bucket < 2) {
        // Stage 0 deterministic clear win (10%)
        traces.push({
          pairId,
          snapshotId,
          modelIdentity: STAGE1_MODEL,
          questionSetDigest: RUBRIC_DIGEST,
          stage0Resolved: true,
          stage0Verdict: truth,
          stage0LatencyMs: 2,
          stage1RawProbA: truth === "prefer_a" ? 0.96 : 0.04,
          stage1LatencyMs: 130,
          frontierPRawAB: truth === "prefer_a" ? 0.92 : 0.08,
          frontierPRawBA: truth === "prefer_a" ? 0.08 : 0.92,
          frontierLatencyMs: 2_300,
          frontierCostUsd: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
        })
      } else if (bucket < 11) {
        // Confident Stage 1 slice (45%): raw model is slightly overconfident (0.95/0.05) with ~89% human alignment
        const stage1Correct = i % 9 !== 0
        const predA = stage1Correct ? truth === "prefer_a" : truth !== "prefer_a"
        traces.push({
          pairId,
          snapshotId,
          modelIdentity: STAGE1_MODEL,
          questionSetDigest: RUBRIC_DIGEST,
          stage0Resolved: false,
          stage0LatencyMs: 2,
          stage1RawProbA: predA ? 0.95 : 0.05,
          stage1LatencyMs: 145,
          frontierPRawAB: truth === "prefer_a" ? 0.88 : 0.12,
          frontierPRawBA: truth === "prefer_a" ? 0.14 : 0.86,
          frontierLatencyMs: 2_350,
          frontierCostUsd: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
        })
      } else {
        // Uncertain/hard slice (45%): raw model is overconfident (~0.75/0.25) while actual Stage-1 accuracy is ~55%
        // -> Calibration pulls it to ~0.55/0.45 (<= tau), so cascade escalates to bidirectional frontier (~91% accurate)!
        const stage1Correct = i % 10 < 6
        const predA = stage1Correct ? truth === "prefer_a" : truth !== "prefer_a"
        const frontierCorrect = i % 11 !== 0
        const frontA = frontierCorrect ? truth === "prefer_a" : truth !== "prefer_a"
        traces.push({
          pairId,
          snapshotId,
          modelIdentity: STAGE1_MODEL,
          questionSetDigest: RUBRIC_DIGEST,
          stage0Resolved: false,
          stage0LatencyMs: 2,
          stage1RawProbA: predA ? 0.74 : 0.26,
          stage1LatencyMs: 155,
          frontierPRawAB: frontA ? 0.84 : 0.22,
          frontierPRawBA: frontA ? 0.24 : 0.82,
          frontierLatencyMs: 2_400,
          frontierCostUsd: DEFAULT_STANDALONE_FRONTIER_COST_USD_PER_PAIR
        })
      }
    }

    // Add a skipped and a tied pair to verify they are excluded cleanly from decisive agreement
    traces.push({
      pairId: "pair-skip",
      snapshotId: "snap-99",
      modelIdentity: STAGE1_MODEL,
      questionSetDigest: RUBRIC_DIGEST,
      stage1RawProbA: 0.5,
      frontierPRawAB: 0.5,
      frontierPRawBA: 0.5
    })
    votes.push({ pairId: "pair-skip", choice: "skip", voterAccountId: "voter_1" })

    const result = calibrateColleagueJudgeAgainstBlindVotes(traces, votes, {
      datasetRev: "colleague-blind-sprint-2026-12-09",
      holdoutFraction: 0.2,
      minRequiredAgreementRate: 0.7,
      calibratedAtMs: 1_796_800_000_000
    })

    // Exact 80/20 split across 50 snapshots -> 40 train snapshots (200 pairs) + 10 holdout snapshots (50 pairs)
    expect(result.decisivePairs).toBe(250)
    expect(result.skippedOrTiedPairs).toBe(1)
    expect(result.trainPairCount).toBe(200)
    expect(result.holdoutPairCount).toBe(50)

    // Mandatory Spec §8.3 gate: >= 70% held-out blind human agreement
    expect(result.holdoutAgreementRate).toBeGreaterThanOrEqual(0.7)
    expect(result.passedAgreementGate).toBe(true)
    expect(result.judgeCalibrationReport.passed).toBe(true)
    expect(result.judgeCalibrationReport.agreementRate).toBe(result.holdoutAgreementRate)

    // Consumer-side binned calibration reduces held-out ECE and Brier on overconfident raw Stage 1
    expect(result.holdoutStage1EceAfter).toBeLessThan(result.holdoutStage1EceBefore)
    expect(result.holdoutStage1BrierAfter).toBeLessThan(result.holdoutStage1BrierBefore)

    // Empirical D5 Pareto benchmark assertions: >= 40% resolved in < 1 s at $0.00 + substantial cost savings
    expect(result.holdoutResolvedUnder1sRate).toBeGreaterThanOrEqual(0.4)
    expect(result.paretoTelemetry.zeroCostRate).toBeGreaterThanOrEqual(0.4)
    expect(result.holdoutCostSavingsUsdPer1000).toBeGreaterThan(0.25)
    expect(result.holdoutCostSavingsPct).toBeGreaterThanOrEqual(40)
    expect(result.reanchorResult.artifact.optimizer).toBe("reanchor_coord_cv.v1")
  })

  it("fails the >= 70% blind human agreement gate when judge accuracy is below threshold", () => {
    const traces: Array<ColleagueJudgeTrace> = []
    const votes: Array<ColleagueBlindHumanVote> = []
    for (let i = 0; i < 60; i++) {
      const pairId = `bad-${i}`
      const truth: "prefer_a" | "prefer_b" = i % 2 === 0 ? "prefer_a" : "prefer_b"
      // Frontier judge disagrees on 60% of pairs -> ~40% agreement (< 70%)
      const agrees = i % 5 < 2
      const frontA = agrees ? truth === "prefer_a" : truth !== "prefer_a"
      traces.push({
        pairId,
        snapshotId: `bad-snap-${i}`,
        modelIdentity: STAGE1_MODEL,
        questionSetDigest: RUBRIC_DIGEST,
        stage1RawProbA: 0.52, // uncertain -> escalates to frontier
        frontierPRawAB: frontA ? 0.8 : 0.2,
        frontierPRawBA: frontA ? 0.2 : 0.8
      })
      votes.push({ pairId, choice: truth, voterAccountId: "voter_1" })
    }

    const result = calibrateColleagueJudgeAgainstBlindVotes(traces, votes)
    expect(result.holdoutAgreementRate).toBeLessThan(0.7)
    expect(result.passedAgreementGate).toBe(false)
    expect(result.judgeCalibrationReport.passed).toBe(false)
  })
})
