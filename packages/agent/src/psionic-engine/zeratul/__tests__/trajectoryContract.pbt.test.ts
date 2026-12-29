/**
 * Tear Property-Based & Calibration Tests for `ZeratulTrajectoryContractV1` (`#15168`, Wave GTC-1).
 */
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  ZERATUL_CONTRACT_GATE_IDS,
  ZERATUL_FAILURE_BUCKETS,
  ZERATUL_TRAJECTORY_CONTRACT_SCHEMA_ID,
  computeLocalToolP95Ms,
  computePublishedGaListCostUsd,
  evaluateZeratulTrajectoryContract,
  failureBucketToWireCode,
  normalizeFailureBucket,
  type ZeratulTrajectoryContractInputV1
} from "../trajectoryContract.ts"

const cleanBaselineGen = gen.record({
  wmPeakTokens: gen.int({ min: 400, max: 3200 }),
  s1LatencyMs: gen.int({ min: 0, max: 120 }),
  localToolP95Ms: gen.int({ min: 1, max: 100 }),
  ttftMs: gen.int({ min: 50, max: 1200 }),
  totalMs: gen.int({ min: 2500, max: 8000 }),
  rounds: gen.int({ min: 1, max: 3 }),
  cacheHitPct: gen.int({ min: 70, max: 100 }),
  zone12Coverage: gen.int({ min: 65, max: 100 }).map((n) => n / 100)
})

const arbitraryTraceGen = gen.record({
  mode: gen.constantFrom("local_s1" as const, "escalated_s2" as const),
  wmPeakTokens: gen.int({ min: 0, max: 40_000 }),
  rawToolDumpBytes: gen.constantFrom(0, 0, 0, 4096),
  s1LatencyMs: gen.int({ min: 0, max: 4_000 }),
  localToolP95Ms: gen.int({ min: 0, max: 2_500 }),
  ttftMs: gen.int({ min: 0, max: 15_000 }),
  totalMs: gen.int({ min: 0, max: 120_000 }),
  duplicateLoopRounds: gen.int({ min: 0, max: 4 }),
  blockedDuplicateCalls: gen.int({ min: 0, max: 4 }),
  toolSchemaErrors: gen.int({ min: 0, max: 3 }),
  toolErrors: gen.int({ min: 0, max: 5 }),
  trailingWastedRounds: gen.int({ min: 0, max: 3 }),
  proseToolLeaks: gen.int({ min: 0, max: 2 }),
  emptyReply: gen.bool(),
  refusalBoilerplate: gen.bool(),
  falseAnswerStops: gen.int({ min: 0, max: 2 }),
  wrongToolLocks: gen.int({ min: 0, max: 2 }),
  verifyLabel: gen.constantFrom(
    "VERIFIED" as const,
    "OFFLINE" as const,
    "FAILED" as const,
    "UNVERIFIED" as const
  ),
  hasWorkspaceMutations: gen.bool(),
  zone12Coverage: gen.int({ min: 0, max: 100 }).map((n) => n / 100),
  midWordSplits: gen.int({ min: 0, max: 3 }),
  unstreamedS2Dump: gen.bool(),
  stuckRunningState: gen.bool(),
  missingCitedPaths: gen.int({ min: 0, max: 3 }),
  gaCostUsd: gen.int({ min: 0, max: 300 }).map((c) => c / 100),
  rounds: gen.int({ min: 0, max: 20 }),
  cacheHitPct: gen.int({ min: 0, max: 100 }),
  midTurnCompacts: gen.int({ min: 0, max: 4 })
})

describe("ZeratulTrajectoryContractV1 — Physics-Ceiling calibration & 6 Hard Gates", () => {
  it("calibrates the 2026-12-29 z1 voice architecture baseline to 6/6 PASS and ~67-74/100 (NOT 100!)", () => {
    const z1VoiceTrace: ZeratulTrajectoryContractInputV1 = {
      mode: "local_s1",
      wmPeakTokens: 3_187,
      rawToolDumpBytes: 0,
      s1LatencyMs: 127.6,
      localToolP95Ms: 41,
      ttftMs: 600,
      totalMs: 29_410,
      rounds: 8,
      cacheHitPct: 0,
      midTurnCompacts: 0,
      blockedDuplicateCalls: 1,
      duplicateLoopRounds: 0,
      toolSchemaErrors: 0,
      toolErrors: 0,
      proseToolLeaks: 0,
      emptyReply: false,
      refusalBoilerplate: false,
      falseAnswerStops: 0,
      wrongToolLocks: 0,
      verifyLabel: "VERIFIED",
      hasWorkspaceMutations: false,
      zone12Coverage: 0.125,
      midWordSplits: 0,
      unstreamedS2Dump: false,
      stuckRunningState: false,
      missingCitedPaths: 0,
      gaCostUsd: 0.0,
      taskBudgetUsd: 0.0
    }

    const rep = evaluateZeratulTrajectoryContract(z1VoiceTrace)
    expect(rep.schema).toBe(ZERATUL_TRAJECTORY_CONTRACT_SCHEMA_ID)
    expect(rep.passedAllGates).toBe(true)
    expect(rep.gatesPassed).toBe(6)
    expect(rep.failedGates).toEqual([])
    expect(rep.ceilingScore).toBeGreaterThanOrEqual(67)
    expect(rep.ceilingScore).toBeLessThanOrEqual(74)
    expect(rep.ceilingGap).toBeGreaterThanOrEqual(26)
    expect(rep.ceilingGap).toBeLessThanOrEqual(33)
    expect(rep.inferredBucket).toBe("reanchor_threshold")
  })

  it("scores a Physics-Ceiling local S1 trace in 96-100/100 with 6/6 gates PASS and no failure bucket", () => {
    const ceilingTrace: ZeratulTrajectoryContractInputV1 = {
      mode: "local_s1",
      wmPeakTokens: 2_800,
      rawToolDumpBytes: 0,
      s1LatencyMs: 65,
      localToolP95Ms: 38,
      ttftMs: 520,
      totalMs: 6_400,
      rounds: 3,
      cacheHitPct: 78,
      midTurnCompacts: 0,
      blockedDuplicateCalls: 0,
      duplicateLoopRounds: 0,
      toolSchemaErrors: 0,
      toolErrors: 0,
      proseToolLeaks: 0,
      emptyReply: false,
      refusalBoilerplate: false,
      falseAnswerStops: 0,
      wrongToolLocks: 0,
      verifyLabel: "VERIFIED",
      zone12Coverage: 0.75,
      midWordSplits: 0,
      unstreamedS2Dump: false,
      stuckRunningState: false,
      missingCitedPaths: 0,
      gaCostUsd: 0.0
    }

    const rep = evaluateZeratulTrajectoryContract(ceilingTrace)
    expect(rep.passedAllGates).toBe(true)
    expect(rep.gatesPassed).toBe(6)
    expect(rep.ceilingScore).toBeGreaterThanOrEqual(96)
    expect(rep.ceilingScore).toBeLessThanOrEqual(100)
    expect(rep.autoFlaggedFucked).toBe(false)
    expect(rep.inferredBucket).toBeUndefined()
  })

  it("scores an escalated S2 Physics-Ceiling trace at 100/100 when <= 0.25x raw Neon GA cost & >= 80% cache", () => {
    const rep = evaluateZeratulTrajectoryContract({
      mode: "escalated_s2",
      wmPeakTokens: 12_000,
      s1LatencyMs: 90,
      localToolP95Ms: 45,
      ttftMs: 1_800,
      totalMs: 18_500,
      rawNeonWallMs: 24_000,
      rounds: 4,
      cacheHitPct: 84,
      verifyLabel: "VERIFIED",
      gaCostUsd: 0.08,
      rawNeonRefUsd: 0.40,
      taskBudgetUsd: 1.0
    })
    expect(rep.passedAllGates).toBe(true)
    expect(rep.ceilingScore).toBe(100)
    expect(rep.inferredBucket).toBeUndefined()
  })

  it("triggers each of the 6 hard gates independently and maps to the right structural repair bucket", () => {
    const perfect: ZeratulTrajectoryContractInputV1 = {
      mode: "local_s1",
      wmPeakTokens: 2_400,
      s1LatencyMs: 50,
      localToolP95Ms: 30,
      ttftMs: 500,
      totalMs: 5_000,
      rounds: 2,
      cacheHitPct: 85,
      verifyLabel: "VERIFIED",
      zone12Coverage: 0.8,
      gaCostUsd: 0
    }

    // G1: WM overflow
    const g1 = evaluateZeratulTrajectoryContract({ ...perfect, wmPeakTokens: 5_100 })
    expect(g1.passedAllGates).toBe(false)
    expect(g1.failedGates).toContain("G1_BOUNDED_WM")
    expect(g1.inferredBucket).toBe("harness_bug")
    expect(g1.ceilingScore).toBeLessThanOrEqual(75)

    // G2: Slow local tool
    const g2 = evaluateZeratulTrajectoryContract({ ...perfect, localToolP95Ms: 9_800 })
    expect(g2.failedGates).toContain("G2_FAST_S1_AND_TOOLS")
    expect(g2.inferredBucket).toBe("harness_bug")

    // G3: Prose tool leak -> executor_model; duplicate loop -> harness_bug
    const g3Prose = evaluateZeratulTrajectoryContract({ ...perfect, proseToolLeaks: 1 })
    expect(g3Prose.failedGates).toContain("G3_ZERO_SPIN_AND_GARBAGE")
    expect(g3Prose.inferredBucket).toBe("executor_model")

    const g3Dup = evaluateZeratulTrajectoryContract({ ...perfect, duplicateLoopRounds: 2 })
    expect(g3Dup.failedGates).toContain("G3_ZERO_SPIN_AND_GARBAGE")
    expect(g3Dup.inferredBucket).toBe("harness_bug")

    // G4: Wrong tool lock -> zct1_cartridge; unverified mutation -> reanchor_threshold
    const g4Lock = evaluateZeratulTrajectoryContract({ ...perfect, wrongToolLocks: 1 })
    expect(g4Lock.failedGates).toContain("G4_DECISIVE_S1_CONTROL")
    expect(g4Lock.inferredBucket).toBe("zct1_cartridge")

    const g4Verify = evaluateZeratulTrajectoryContract({
      ...perfect,
      hasWorkspaceMutations: true,
      verifyLabel: "OFFLINE"
    })
    expect(g4Verify.failedGates).toContain("G4_DECISIVE_S1_CONTROL")
    expect(g4Verify.inferredBucket).toBe("reanchor_threshold")

    // G5: Mid-word stream split -> harness_bug
    const g5 = evaluateZeratulTrajectoryContract({ ...perfect, midWordSplits: 1 })
    expect(g5.failedGates).toContain("G5_STREAM_INTEGRITY")
    expect(g5.inferredBucket).toBe("harness_bug")

    // G6: Hallucinated path -> executor_model; cost over local budget -> reanchor_threshold
    const g6Path = evaluateZeratulTrajectoryContract({ ...perfect, missingCitedPaths: 2 })
    expect(g6Path.failedGates).toContain("G6_GROUNDED_AND_BUDGETED")
    expect(g6Path.inferredBucket).toBe("executor_model")

    const g6Cost = evaluateZeratulTrajectoryContract({ ...perfect, gaCostUsd: 0.25 })
    expect(g6Cost.failedGates).toContain("G6_GROUNDED_AND_BUDGETED")
    expect(g6Cost.inferredBucket).toBe("reanchor_threshold")
  })

  it("computes published vendor GA On-Demand list rates & p95 local tool latency accurately", () => {
    expect(computePublishedGaListCostUsd("google/gemini-4-neon", 1_000_000, 0, 1_000_000)).toBe(18)
    expect(computePublishedGaListCostUsd("google/gemini-4-neon", 1_000_000, 1_000_000, 0)).toBe(0.15)
    expect(computePublishedGaListCostUsd("google/gemini-4-carbon", 1_000_000, 0, 1_000_000)).toBe(24)
    expect(computePublishedGaListCostUsd("google/gemini-4-carbon", 1_000_000, 1_000_000, 0)).toBe(0.2)
    expect(computePublishedGaListCostUsd("google/gemini-4-helium", 1_000_000, 0, 1_000_000)).toBe(9)

    expect(
      computeLocalToolP95Ms([
        { name: "read", durationMs: 4 },
        { name: "grep", durationMs: 41 },
        { name: "bash", durationMs: 12_000 } // bash is excluded from fast-local tool p95
      ])
    ).toBe(41)

    expect(normalizeFailureBucket("harness_bug")).toBe("harness_bug")
    expect(normalizeFailureBucket("ReAnchor")).toBe("reanchor_threshold")
    expect(normalizeFailureBucket("ZCT1")).toBe("zct1_cartridge")
    expect(normalizeFailureBucket("executor_model")).toBe("executor_model")
    expect(normalizeFailureBucket("unknown")).toBeUndefined()
    for (let i = 0; i < ZERATUL_FAILURE_BUCKETS.length; i++) {
      expect(failureBucketToWireCode(ZERATUL_FAILURE_BUCKETS[i])).toBe(i + 1)
    }
    expect(failureBucketToWireCode(undefined)).toBe(0)
  })

  propTest(
    "always returns J(trace) ∈ [0, 100], 6 gates, exact ceilingGap, and passedAllGates consistency",
    property(arbitraryTraceGen, (trace) => {
      const rep = evaluateZeratulTrajectoryContract(trace)
      expect(rep.gates).toHaveLength(6)
      expect(rep.gates.map((g) => g.id)).toEqual([...ZERATUL_CONTRACT_GATE_IDS])
      expect(rep.gatesPassed).toBe(6 - rep.failedGates.length)
      expect(rep.passedAllGates).toBe(rep.failedGates.length === 0)
      expect(rep.ceilingScore).toBeGreaterThanOrEqual(0)
      expect(rep.ceilingScore).toBeLessThanOrEqual(100)
      expect(Math.abs(rep.ceilingScore + rep.ceilingGap - 100)).toBeLessThanOrEqual(0.2)
      if (!rep.passedAllGates) {
        expect(rep.autoFlaggedFucked).toBe(true)
        expect(rep.inferredBucket).toBeDefined()
      }
    })
  )

  propTest(
    "is monotonically non-increasing when adding latency, rounds, duplicates, WM bloat, or failing a gate",
    property(
      cleanBaselineGen,
      gen.int({ min: 0, max: 30_000 }),
      gen.int({ min: 0, max: 8 }),
      gen.int({ min: 0, max: 3 }),
      gen.int({ min: 0, max: 2000 }),
      (base, extraWallMs, extraRounds, extraBlockedDups, extraWmTokens) => {
        const cleanRep = evaluateZeratulTrajectoryContract({
          ...base,
          mode: "local_s1",
          verifyLabel: "VERIFIED",
          gaCostUsd: 0
        })
        expect(cleanRep.passedAllGates).toBe(true)
        expect(cleanRep.ceilingScore).toBe(100)

        const degradedRep = evaluateZeratulTrajectoryContract({
          ...base,
          mode: "local_s1",
          verifyLabel: "VERIFIED",
          gaCostUsd: 0,
          totalMs: base.totalMs + extraWallMs,
          rounds: base.rounds + extraRounds,
          blockedDuplicateCalls: extraBlockedDups,
          wmPeakTokens: base.wmPeakTokens + extraWmTokens
        })
        expect(degradedRep.ceilingScore).toBeLessThanOrEqual(cleanRep.ceilingScore)

        const gateFailedRep = evaluateZeratulTrajectoryContract({
          ...base,
          mode: "local_s1",
          verifyLabel: "VERIFIED",
          gaCostUsd: 0,
          midWordSplits: 1
        })
        expect(gateFailedRep.passedAllGates).toBe(false)
        expect(gateFailedRep.ceilingScore).toBeLessThan(cleanRep.ceilingScore)
      }
    )
  )
})
