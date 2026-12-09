import { describe, expect, it } from "vitest"
import {
  fitBinnedCalibrationMap,
  type DecisionTraceRecordV1
} from "../src/decision-calibration.ts"
import {
  GEMINI_DECISIONS_MODEL,
  MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
  MEMORY_PREDICATE_GENERALIZE_SETTING_NAME,
  calibrateMemoryGeneralizationFromFeedback,
  evaluateMemoryPredicateGeneralizationGate,
  type MemoryGeneralizationFeedbackEvent
} from "../src/memory-distillation.ts"
import type { MemoryApplicabilityPredicate } from "../src/memory-ledger.ts"

const makePredicate = (
  overrides?: Partial<MemoryApplicabilityPredicate>
): MemoryApplicabilityPredicate => ({
  audiences: ["role:exec"],
  surfaces: ["email_outbound"],
  taskKinds: ["status_update"],
  channelIds: [],
  inferredWhy: "Executive updates prefer a concise decision-first 2-bullet summary.",
  generalizationScope: "team_wide",
  confidence: 0.78,
  evidenceEventIds: ["ev_1"],
  feedbackKind: "implicit_draft_diff",
  ...overrides
})

describe("Calibrated Memory Applicability Predicate Generalization Gate & ReAnchor (#14608 D4)", () => {
  it("routes confidence < 0.70 fail-closed narrow through resolveDecisionThreshold('memory.predicate.generalize') + applyCalibrationMap", () => {
    // Default named threshold 0.70
    const lowWithAxes = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.69, generalizationScope: "team_wide" })
    )
    expect(lowWithAxes.resolvedThreshold).toBe(0.7)
    expect(lowWithAxes.allowGeneralization).toBe(false)
    expect(lowWithAxes.effectiveScope).toBe("predicate_scoped")
    expect(lowWithAxes.narrowed).toBe(true)

    const lowNoAxes = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({
        audiences: ["*"],
        surfaces: ["*"],
        taskKinds: ["*"],
        channelIds: [],
        confidence: 0.65,
        generalizationScope: "role_wide"
      })
    )
    expect(lowNoAxes.allowGeneralization).toBe(false)
    expect(lowNoAxes.effectiveScope).toBe("narrow_instance")
    expect(lowNoAxes.narrowed).toBe(true)

    const highDefault = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.7, generalizationScope: "team_wide" })
    )
    expect(highDefault.allowGeneralization).toBe(true)
    expect(highDefault.effectiveScope).toBe("team_wide")
    expect(highDefault.narrowed).toBe(false)

    // Named threshold override (`memory.predicate.generalize`) shifts cutoff cleanly
    const stricterOverride = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.78, generalizationScope: "team_wide" }),
      { decisionOverrides: { [MEMORY_PREDICATE_GENERALIZE_SETTING_NAME]: 0.85 } }
    )
    expect(stricterOverride.resolvedThreshold).toBe(0.85)
    expect(stricterOverride.allowGeneralization).toBe(false)
    expect(stricterOverride.effectiveScope).toBe("predicate_scoped")
    expect(stricterOverride.narrowed).toBe(true)

    // Calibration map correcting overconfident raw 0.75..0.79 (empirical 0.30) while confirming 0.92 (empirical 0.95)
    const traces: Array<DecisionTraceRecordV1> = []
    for (let i = 0; i < 10; i++) {
      traces.push({
        settingName: MEMORY_PREDICATE_GENERALIZE_SETTING_NAME,
        rawProbs: { true: 0.76, false: 0.24 },
        threshold: 0.7,
        modelIdentity: GEMINI_DECISIONS_MODEL,
        questionSetDigest: MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
        outcome: i < 3 ? "true" : "false",
        groupId: `mem-over-${i}`
      })
    }
    for (let i = 0; i < 20; i++) {
      traces.push({
        settingName: MEMORY_PREDICATE_GENERALIZE_SETTING_NAME,
        rawProbs: { true: 0.92, false: 0.08 },
        threshold: 0.7,
        modelIdentity: GEMINI_DECISIONS_MODEL,
        questionSetDigest: MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
        outcome: i < 19 ? "true" : "false",
        groupId: `mem-true-${i}`
      })
    }
    const calMap = fitBinnedCalibrationMap({
      traces,
      modelIdentity: GEMINI_DECISIONS_MODEL,
      questionSetDigest: MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
      numBins: 10
    })

    // Raw 0.76 looks >= 0.70, but calibrated probability is 0.30 -> narrows fail-closed!
    const calNarrowed = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.76, generalizationScope: "team_wide" }),
      { calibration: { map: calMap, modelIdentity: GEMINI_DECISIONS_MODEL } }
    )
    expect(calNarrowed.calibrationApplied).toBe(true)
    expect(calNarrowed.calibratedConfidence).toBeCloseTo(0.3, 5)
    expect(calNarrowed.allowGeneralization).toBe(false)
    expect(calNarrowed.effectiveScope).toBe("predicate_scoped")

    // Raw 0.92 calibrates to 0.95 >= 0.70 -> preserves team_wide!
    const calAllowed = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.92, generalizationScope: "team_wide" }),
      { calibration: { map: calMap, modelIdentity: GEMINI_DECISIONS_MODEL } }
    )
    expect(calAllowed.calibrationApplied).toBe(true)
    expect(calAllowed.calibratedConfidence).toBeCloseTo(0.95, 5)
    expect(calAllowed.allowGeneralization).toBe(true)
    expect(calAllowed.effectiveScope).toBe("team_wide")

    // Fail-closed drift pinning: mismatched modelIdentity refuses generalization even at raw 0.99!
    const driftedModel = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.99, generalizationScope: "team_wide" }),
      { calibration: { map: calMap, modelIdentity: "gemini-decision-2-next" } }
    )
    expect(driftedModel.calibrationApplied).toBe(false)
    expect(driftedModel.calibrationRefusalReason).toBe("identity_mismatch")
    expect(driftedModel.allowGeneralization).toBe(false)
    expect(driftedModel.effectiveScope).toBe("predicate_scoped")

    // Fail-closed drift pinning: mismatched questionSetDigest refuses generalization even at raw 0.99!
    const driftedDigest = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.99, generalizationScope: "team_wide" }),
      {
        calibration: {
          map: calMap,
          modelIdentity: GEMINI_DECISIONS_MODEL,
          questionSetDigest: "a".repeat(64)
        }
      }
    )
    expect(driftedDigest.calibrationRefusalReason).toBe("digest_mismatch")
    expect(driftedDigest.allowGeneralization).toBe(false)
    expect(driftedDigest.effectiveScope).toBe("predicate_scoped")
  })

  it("fits ReAnchor threshold on user Narrow/Broaden/Forget feedback actions via 5-fold group-CV", () => {
    const events: Array<MemoryGeneralizationFeedbackEvent> = []
    // 10 workspaces: memories in 0.72..0.81 were over-generalized (users clicked Narrow or Forget),
    // while memories in 0.88..0.95 were Broadened / Confirmed broad.
    for (let g = 0; g < 10; g++) {
      events.push({
        id: `narrow-${g}`,
        groupId: `ws-${g}`,
        rawConfidence: 0.72 + (g % 3) * 0.02,
        action: "narrow"
      })
      events.push({
        id: `forget-${g}`,
        groupId: `ws-${g}`,
        rawConfidence: 0.77 + (g % 3) * 0.02,
        action: "forget"
      })
      events.push({
        id: `broaden-${g}`,
        groupId: `ws-${g}`,
        rawConfidence: 0.89 + (g % 3) * 0.02,
        action: g % 2 === 0 ? "broaden" : "confirm_broad"
      })
    }

    const fitted = calibrateMemoryGeneralizationFromFeedback(events, {
      modelIdentity: GEMINI_DECISIONS_MODEL,
      datasetRev: "mem-feedback-v1",
      overGeneralizeFpCost: 3.0,
      underGeneralizeFnCost: 1.0
    })

    expect(fitted.initialThreshold).toBe(0.7)
    expect(fitted.fittedThreshold).toBeGreaterThan(0.81)
    expect(fitted.fittedThreshold).toBeLessThanOrEqual(0.89)
    expect(fitted.counts).toEqual({
      narrow: 10,
      forget: 10,
      broaden: 5,
      confirmBroad: 5
    })
    expect(fitted.artifact.cvSummary.cvAfter).toBeGreaterThan(fitted.artifact.cvSummary.cvBefore)
    expect(fitted.calibrationMap).not.toBeNull()

    // Applying fitted overrides narrows the over-generalized 0.78 band while preserving 0.91 broad facts!
    const narrowedByFitted = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.78, generalizationScope: "team_wide" }),
      { decisionOverrides: fitted.decisionOverrides }
    )
    expect(narrowedByFitted.allowGeneralization).toBe(false)
    expect(narrowedByFitted.effectiveScope).toBe("predicate_scoped")

    const allowedByFitted = evaluateMemoryPredicateGeneralizationGate(
      makePredicate({ confidence: 0.91, generalizationScope: "team_wide" }),
      { decisionOverrides: fitted.decisionOverrides }
    )
    expect(allowedByFitted.allowGeneralization).toBe(true)
    expect(allowedByFitted.effectiveScope).toBe("team_wide")
  })
})
