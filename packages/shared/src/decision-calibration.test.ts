import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  BinnedCalibrationMapV1,
  DecisionTraceRecordV1,
  applyCalibrationMap,
  applyCalibrationMapEffect,
  computeBrierScore,
  computeEce,
  fitBinnedCalibrationMap,
  validateCalibrationBins
} from "./decision-calibration.ts"

const MODEL_A = "local:elephant-1@b3f8a934"
const MODEL_B = "cloud:mammoth-1@61cec44c"
const DIGEST_A = "c".repeat(64)
const DIGEST_B = "d".repeat(64)

const makeOverconfidentTraces = (count: number): Array<DecisionTraceRecordV1> =>
  Array.from({ length: count }, (_, i) => {
    // Raw model predicts 0.85 when true positive rate is 0.50, and 0.15 when true positive rate is 0.40
    const high = i % 2 === 0
    const rawP = high ? 0.85 : 0.15
    const positive = high ? i % 4 === 0 : i % 5 === 0
    return {
      id: `trace-${i}`,
      settingName: "router.fallback",
      rawProbs: { true: rawP, false: 1 - rawP },
      threshold: 0.5,
      modelIdentity: MODEL_A,
      questionSetDigest: DIGEST_A,
      outcome: positive ? "true" : "false",
      groupId: `group-${i % 5}`,
      taskId: `task-${i % 10}`
    }
  })

describe("decision-calibration & fail-closed drift pinning (Issue #14606 D2)", () => {
  it("validates DecisionTraceRecordV1 and BinnedCalibrationMapV1 schemas and improves ECE & Brier", () => {
    const traces = makeOverconfidentTraces(100)
    const decodeTrace = Schema.decodeUnknownSync(DecisionTraceRecordV1)
    expect(decodeTrace(traces[0]!).modelIdentity).toBe(MODEL_A)

    const map = fitBinnedCalibrationMap({
      traces,
      modelIdentity: MODEL_A,
      questionSetDigest: DIGEST_A,
      numBins: 10
    })

    const decodedMap = Schema.decodeUnknownSync(BinnedCalibrationMapV1)(map)
    expect(decodedMap.sampleCount).toBe(100)
    expect(validateCalibrationBins(decodedMap.binEdges, decodedMap.binValues)).toBeNull()
    expect(decodedMap.eceAfter).toBeLessThan(decodedMap.eceBefore)
    expect(decodedMap.brierAfter).toBeLessThan(decodedMap.brierBefore)

    // Verify exact metrics helpers
    expect(
      computeBrierScore([
        { probability: 1, positive: true },
        { probability: 0, positive: false }
      ])
    ).toBe(0)
    expect(
      computeEce([
        { probability: 1, positive: true },
        { probability: 0, positive: false }
      ])
    ).toBe(0)
  })

  it("applies calibration map on exact pin match and FAILS CLOSED on modelIdentity or questionSetDigest drift", async () => {
    const map = fitBinnedCalibrationMap({
      traces: makeOverconfidentTraces(100),
      modelIdentity: MODEL_A,
      questionSetDigest: DIGEST_A,
      numBins: 10
    })

    // Exact match succeeds
    const ok = applyCalibrationMap(map, {
      modelIdentity: MODEL_A,
      questionSetDigest: DIGEST_A,
      rawProbability: 0.85
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.calibratedProbability).toBeCloseTo(0.5, 2)
      expect(ok.calibratedProbs.true).toBeCloseTo(0.5, 2)
      expect(ok.calibratedProbs.false).toBeCloseTo(0.5, 2)
    }

    // Mismatched modelIdentity refuses fail-closed
    const badModel = applyCalibrationMap(map, {
      modelIdentity: MODEL_B,
      questionSetDigest: DIGEST_A,
      rawProbability: 0.85
    })
    expect(badModel.ok).toBe(false)
    if (!badModel.ok) {
      expect(badModel.reason).toBe("identity_mismatch")
    }

    // Mismatched questionSetDigest refuses fail-closed
    const badDigest = applyCalibrationMap(map, {
      modelIdentity: MODEL_A,
      questionSetDigest: DIGEST_B,
      rawProbability: 0.85
    })
    expect(badDigest.ok).toBe(false)
    if (!badDigest.ok) {
      expect(badDigest.reason).toBe("digest_mismatch")
    }

    // Effect wrapper fails with typed CalibrationPinningError on drift
    const exit = await Effect.runPromiseExit(
      applyCalibrationMapEffect(map, {
        modelIdentity: MODEL_B,
        questionSetDigest: DIGEST_A,
        rawProbability: 0.85
      })
    )
    expect(exit._tag).toBe("Failure")

    // Insufficient samples and non-monotonic bins also refuse fail-closed
    const tooFew = applyCalibrationMap(
      { ...map, sampleCount: 19 },
      { modelIdentity: MODEL_A, questionSetDigest: DIGEST_A, rawProbability: 0.5 }
    )
    expect(tooFew.ok).toBe(false)
    if (!tooFew.ok) expect(tooFew.reason).toBe("insufficient_samples")

    const badBins = applyCalibrationMap(
      { ...map, binEdges: [0, 0.6, 0.5, 1], binValues: [0.2, 0.5, 0.8] },
      { modelIdentity: MODEL_A, questionSetDigest: DIGEST_A, rawProbability: 0.5 }
    )
    expect(badBins.ok).toBe(false)
    if (!badBins.ok) expect(badBins.reason).toBe("invalid_bins")
  })

  it("refuses fitting when traces contain mixed modelIdentity or questionSetDigest or too few samples", () => {
    const traces = makeOverconfidentTraces(30)
    traces[10] = { ...traces[10]!, modelIdentity: MODEL_B }
    expect(() =>
      fitBinnedCalibrationMap({
        traces,
        modelIdentity: MODEL_A,
        questionSetDigest: DIGEST_A
      })
    ).toThrow(/modelIdentity/)

    expect(() =>
      fitBinnedCalibrationMap({
        traces: makeOverconfidentTraces(10),
        modelIdentity: MODEL_A,
        questionSetDigest: DIGEST_A
      })
    ).toThrow(/at least 20/)
  })
})
