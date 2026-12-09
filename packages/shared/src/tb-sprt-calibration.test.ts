import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_TB_CANARY8_SPRT_CONFIG,
  WaldSprtRunResult,
  calibrateTbFastJudgeTauWithReAnchor,
  computeExactMcNemarOneSidedP,
  computeWaldSprtBoundaries,
  evaluatePairedSweepWithSprt,
  replayTbPairedCascadeWithSprt,
  simulateTbSprtMonteCarlo,
  type TbFastJudgeTrace,
  type TbPairedReplayTask,
  type TbPairedSweepReplay
} from "./tb-sprt-calibration.ts"

const TB_STAGE1_MODEL = "local:olmicro-275m-tb41@7f8e9d0c"
const TB_DIGEST = "a".repeat(64)

describe("TB 4.1 R1 Canary-8 Wald SPRT & ReAnchor fast-judge calibration (Issue #14609 D5)", () => {
  it("computes exact Wald SPRT boundaries matching Spec §4 Canary-8 (n10 - n01 >= 3) and exact McNemar p-values", () => {
    const bounds = computeWaldSprtBoundaries(DEFAULT_TB_CANARY8_SPRT_CONFIG)
    expect(bounds.futilityBoundary).toBeCloseTo(Math.log(0.05 / 0.9), 8)
    expect(bounds.advanceBoundary).toBeCloseTo(Math.log(0.95 / 0.1), 8)
    expect(bounds.rescueLlrDelta).toBeCloseTo(Math.log(3), 8)
    expect(bounds.regressionLlrDelta).toBeCloseTo(-Math.log(3), 8)
    expect(bounds.equivalentNetRegressionsForFutility).toBe(3)

    // Exact McNemar one-sided binomial tail checks
    expect(computeExactMcNemarOneSidedP(0, 0)).toBe(1)
    expect(computeExactMcNemarOneSidedP(3, 0)).toBeCloseTo(0.125, 8)
    expect(computeExactMcNemarOneSidedP(5, 0)).toBeCloseTo(1 / 32, 8)
  })

  it("aborts regressing Canary-8 sweeps early on LLR <= B while passing true champion wins", () => {
    // Regressing candidate: 3 consecutive regressions -> stops at task 3/8, saving 5 Docker rollouts (62.5%)
    const regressing = evaluatePairedSweepWithSprt(
      [
        { taskSlug: "c1", championPassed: true, candidatePassed: false },
        { taskSlug: "c2", championPassed: true, candidatePassed: false },
        { taskSlug: "c3", championPassed: true, candidatePassed: false },
        { taskSlug: "c4", championPassed: true, candidatePassed: false },
        { taskSlug: "c5", championPassed: false, candidatePassed: false },
        { taskSlug: "c6", championPassed: true, candidatePassed: true },
        { taskSlug: "c7", championPassed: false, candidatePassed: false },
        { taskSlug: "c8", championPassed: true, candidatePassed: false }
      ],
      DEFAULT_TB_CANARY8_SPRT_CONFIG
    )
    const decodedReg = Schema.decodeUnknownSync(WaldSprtRunResult)(regressing)
    expect(decodedReg.decision).toBe("futility_bailout")
    expect(decodedReg.stoppedEarly).toBe(true)
    expect(decodedReg.tasksEvaluated).toBe(3)
    expect(decodedReg.dockerRolloutsSaved).toBe(5)
    expect(decodedReg.dockerRolloutSavingsRate).toBeCloseTo(5 / 8, 6)
    expect(decodedReg.finalLlr).toBeLessThanOrEqual(decodedReg.futilityBoundary)

    // Winning candidate: 3 rescues, 1 regression -> completes cleanly and passes R1 screen
    const winning = evaluatePairedSweepWithSprt(
      [
        { taskSlug: "c1", championPassed: false, candidatePassed: true },
        { taskSlug: "c2", championPassed: true, candidatePassed: false },
        { taskSlug: "c3", championPassed: true, candidatePassed: true },
        { taskSlug: "c4", championPassed: false, candidatePassed: true },
        { taskSlug: "c5", championPassed: false, candidatePassed: false },
        { taskSlug: "c6", championPassed: false, candidatePassed: true },
        { taskSlug: "c7", championPassed: true, candidatePassed: true },
        { taskSlug: "c8", championPassed: false, candidatePassed: false }
      ],
      DEFAULT_TB_CANARY8_SPRT_CONFIG
    )
    expect(winning.decision).toBe("completed_pass_screen")
    expect(winning.stoppedEarly).toBe(false)
    expect(winning.tasksEvaluated).toBe(8)
    expect(winning.netGain).toBe(2)
    expect(winning.finalLlr).toBeGreaterThan(0)
  })

  it("verifies via deterministic Monte Carlo (4,000 sweeps) that early futility cuts wasted Docker rollouts while keeping false-rejection rate <= alpha (0.05)", () => {
    const mc1 = simulateTbSprtMonteCarlo({
      config: DEFAULT_TB_CANARY8_SPRT_CONFIG,
      numTrials: 4_000,
      seed: 20261209,
      trueChampionWinRegime: { pRescue: 0.3, pRegress: 0.1 }, // exact H1: theta = 0.75
      futileRegressionRegime: { pRescue: 0.05, pRegress: 0.55 }, // strong regression
      neutralParityRegime: { pRescue: 0.15, pRegress: 0.15 }
    })

    // Exact determinism across repeated seeded runs
    const mc2 = simulateTbSprtMonteCarlo({
      config: DEFAULT_TB_CANARY8_SPRT_CONFIG,
      numTrials: 4_000,
      seed: 20261209,
      trueChampionWinRegime: { pRescue: 0.3, pRegress: 0.1 },
      futileRegressionRegime: { pRescue: 0.05, pRegress: 0.55 },
      neutralParityRegime: { pRescue: 0.15, pRegress: 0.15 }
    })
    expect(mc1).toEqual(mc2)

    // Mandatory alpha power guarantee: empirical false-rejection rate <= 0.05 on true champion wins
    expect(mc1.falseRejectionRateOnTrueWins).toBeLessThanOrEqual(0.05)
    expect(mc1.passesAlphaPowerGate).toBe(true)

    // Strong futility bailout rate and meaningful Docker rollout savings on regressing candidates
    expect(mc1.futileRegression.futilityStopRate).toBeGreaterThan(0.7)
    expect(mc1.futileRegression.dockerRolloutSavingsRate).toBeGreaterThan(0.25)
    expect(mc1.futileRegression.meanTasksEvaluated).toBeLessThan(6.0)
  })

  it("calibrates TB 4.1 Stage-1 fast-judge tau via ReAnchor + BinnedCalibrationMapV1 and verifies combined Cascade + SPRT paired replay", () => {
    // Build 240 TB 4.1 Stage-1 traces across 24 task groups (10 trials per group):
    // Within each group of 10 trials:
    // - 10% (slot 0): resolved deterministically at Stage 0 (< 5 ms, $0.00)
    // - 50% (slots 1..5): confident Stage-1 fast-judge traces (raw 0.94/0.06, ~90% accurate -> calibrated > tau)
    // - 40% (slots 6..9): overconfident uncertain Stage-1 traces (raw 0.78/0.22, ~50% accurate -> calibrated <= tau -> Docker R3)
    const traces: Array<TbFastJudgeTrace> = []
    for (let g = 0; g < 24; g++) {
      const groupId = `tb41-grp-${String(g).padStart(2, "0")}`
      const taskSlug = `tb41-task-${String(g).padStart(2, "0")}`
      for (let slot = 0; slot < 10; slot++) {
        const idx = g * 10 + slot
        const actualDockerPassed = (g + slot) % 2 === 0

        if (slot === 0) {
          traces.push({
            taskSlug,
            groupId,
            modelIdentity: TB_STAGE1_MODEL,
            questionSetDigest: TB_DIGEST,
            stage0Resolved: true,
            stage0Passed: actualDockerPassed,
            stage0LatencyMs: 3,
            stage1RawPassProb: actualDockerPassed ? 0.96 : 0.04,
            stage1LatencyMs: 140,
            actualDockerPassed
          })
        } else if (slot <= 5) {
          const s1Accurate = idx % 10 !== 0
          const predPass = s1Accurate ? actualDockerPassed : !actualDockerPassed
          traces.push({
            taskSlug,
            groupId,
            modelIdentity: TB_STAGE1_MODEL,
            questionSetDigest: TB_DIGEST,
            stage0Resolved: false,
            stage0LatencyMs: 3,
            stage1RawPassProb: predPass ? 0.94 : 0.06,
            stage1LatencyMs: 145,
            actualDockerPassed
          })
        } else {
          // Overconfident uncertain band: raw predicts 0.78 / 0.22 while true accuracy is 50%
          const s1Accurate = slot % 2 === 0
          const predPass = s1Accurate ? actualDockerPassed : !actualDockerPassed
          traces.push({
            taskSlug,
            groupId,
            modelIdentity: TB_STAGE1_MODEL,
            questionSetDigest: TB_DIGEST,
            stage0Resolved: false,
            stage0LatencyMs: 3,
            stage1RawPassProb: predPass ? 0.78 : 0.22,
            stage1LatencyMs: 155,
            actualDockerPassed
          })
        }
      }
    }

    const cal = calibrateTbFastJudgeTauWithReAnchor(traces, {
      datasetRev: "tb41-dev-replay-2026-12-09",
      holdoutFraction: 0.2
    })

    // 24 groups * 20% = 5 holdout groups (50 traces) + 19 train groups (190 traces)
    expect(cal.trainCount).toBe(190)
    expect(cal.holdoutCount).toBe(50)
    expect(cal.reanchorResult.artifact.optimizer).toBe("reanchor_coord_cv.v1")
    expect(cal.holdoutEceAfter).toBeLessThan(cal.holdoutEceBefore)
    expect(cal.holdoutBrierAfter).toBeLessThan(cal.holdoutBrierBefore)
    expect(cal.holdoutCascadeAccuracy).toBeGreaterThanOrEqual(0.9)
    expect(cal.holdoutParetoTelemetry.resolvedUnder1sRate).toBeGreaterThanOrEqual(0.4)
    expect(cal.holdoutParetoTelemetry.zeroCostRate).toBeGreaterThanOrEqual(0.4)

    // Now replay 100 paired Canary-8 sweeps (50 true champion wins + 50 regressing candidates)
    // combining the ReAnchor-calibrated Stage-1 cascade with Wald SPRT early-futility stopping.
    const sweeps: Array<TbPairedSweepReplay> = []
    for (let s = 0; s < 100; s++) {
      const isTrueWin = s < 50
      const tasks: Array<TbPairedReplayTask> = []
      for (let t = 0; t < 8; t++) {
        const hash = (s * 31 + t * 17) % 100
        let championPassed: boolean
        let candidatePassed: boolean
        if (isTrueWin) {
          // True champion win: ~30% rescues, ~8% regressions (theta ~ 0.79 > 0.75)
          if (hash < 30) {
            championPassed = false
            candidatePassed = true
          } else if (hash < 38) {
            championPassed = true
            candidatePassed = false
          } else if (hash < 68) {
            championPassed = true
            candidatePassed = true
          } else {
            championPassed = false
            candidatePassed = false
          }
        } else {
          // Futile/regressing candidate: ~5% rescues, ~60% regressions
          if (hash < 5) {
            championPassed = false
            candidatePassed = true
          } else if (hash < 65) {
            championPassed = true
            candidatePassed = false
          } else if (hash < 80) {
            championPassed = true
            candidatePassed = true
          } else {
            championPassed = false
            candidatePassed = false
          }
        }

        const isStage0 = t === 0 && s % 2 === 0
        const isConfidentStage1 = !isStage0 && t % 2 === 1
        tasks.push({
          taskSlug: `canary8-${t}`,
          championPassed,
          candidatePassed,
          stage0Resolved: isStage0,
          stage0CandidatePassed: candidatePassed,
          stage0LatencyMs: 3,
          stage1RawCandidatePassProb: isConfidentStage1
            ? candidatePassed
              ? 0.94
              : 0.06
            : candidatePassed
              ? 0.73
              : 0.27,
          stage1LatencyMs: 145
        })
      }
      sweeps.push({
        candidateId: `cand-${s}`,
        isTrueChampionWin: isTrueWin,
        tasks
      })
    }

    const replay = replayTbPairedCascadeWithSprt(sweeps, {
      sprtConfig: DEFAULT_TB_CANARY8_SPRT_CONFIG,
      calibrationMap: cal.calibrationMap,
      modelIdentity: TB_STAGE1_MODEL,
      questionSetDigest: TB_DIGEST,
      tau: cal.fittedTau
    })

    expect(replay.totalSweeps).toBe(100)
    expect(replay.trueWinSweeps).toBe(50)
    expect(replay.futileSweeps).toBe(50)
    // False-rejection power strictly <= alpha (0.05) on true champion wins!
    expect(replay.falseRejectionRateOnTrueWins).toBeLessThanOrEqual(0.05)
    expect(replay.passesAlphaPowerGate).toBe(true)
    // Futile candidates caught early and Docker rollouts cut substantially via BOTH SPRT and fast-judge cascade!
    expect(replay.futileCatchRate).toBeGreaterThanOrEqual(0.75)
    expect(replay.rolloutsSavedBySprtFutility).toBeGreaterThan(100)
    expect(replay.rolloutsSavedByFastJudgeCascade).toBeGreaterThan(200)
    expect(replay.combinedDockerRolloutSavingsRate).toBeGreaterThanOrEqual(0.5)
    expect(replay.paretoTelemetry.resolvedUnder1sRate).toBeGreaterThanOrEqual(0.4)
    expect(replay.paretoTelemetry.zeroCostRate).toBeGreaterThanOrEqual(0.4)
  })
})
