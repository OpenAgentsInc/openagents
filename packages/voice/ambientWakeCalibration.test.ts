import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  fitBinnedCalibrationMap,
  type DecisionTraceRecordV1
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  AMBIENT_RING_BUFFER_MAX_TTL_MS,
  AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
  AMBIENT_VOICE_WAKE_SETTING_NAME,
  AmbientVoiceControllerService,
  calibrateAmbientVoiceWakeFromFeedback,
  evaluateAmbientTrigger,
  evaluateAmbientTriggerDetailed,
  makeAmbientVoiceControllerLayer,
  type AmbientTranscriptWindowChunk,
  type AmbientVoiceWakeFeedbackEvent
} from "./index.ts"

const makeChunk = (
  id: string,
  text: string,
  actionableScore: number,
  nowMs = 1_000
): AmbientTranscriptWindowChunk => ({
  chunkId: id,
  speakerClusterTag: "spk_room_1",
  text,
  startedAtMs: nowMs,
  endedAtMs: nowMs + 1_000,
  expiresAtMs: nowMs + AMBIENT_RING_BUFFER_MAX_TTL_MS,
  actionableScore
})

describe("Calibrated Ambient Room Voice Wake Gate & ReAnchor Fitter (#14608 D4)", () => {
  it("routes AMBIENT_LOCAL_BUFFER -> DUPLEX_ACTIVE wake through resolveDecisionThreshold('voice.ambient.wake') + fail-closed applyCalibrationMap", () => {
    const modelIdentity = "local:ambient-asr-wake-v1"
    // Build a calibration map where raw 0.86 is actually overconfident (only 40% engaged -> 0.40),
    // while raw 0.95 is truly engaged (95% -> 0.95).
    const traces: Array<DecisionTraceRecordV1> = []
    for (let i = 0; i < 10; i++) {
      traces.push({
        settingName: AMBIENT_VOICE_WAKE_SETTING_NAME,
        rawProbs: { true: 0.86, false: 0.14 },
        threshold: 0.85,
        modelIdentity,
        questionSetDigest: AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
        outcome: i < 4 ? "true" : "false",
        groupId: `room-overconf-${i}`
      })
    }
    for (let i = 0; i < 20; i++) {
      traces.push({
        settingName: AMBIENT_VOICE_WAKE_SETTING_NAME,
        rawProbs: { true: 0.95, false: 0.05 },
        threshold: 0.85,
        modelIdentity,
        questionSetDigest: AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
        outcome: i < 19 ? "true" : "false",
        groupId: `room-true-${i}`
      })
    }
    const calMap = fitBinnedCalibrationMap({
      traces,
      modelIdentity,
      questionSetDigest: AMBIENT_VOICE_WAKE_QUESTION_SET_DIGEST,
      numBins: 10
    })

    // Default threshold is 0.85 from named setting "voice.ambient.wake"
    const uncalibratedWake = evaluateAmbientTriggerDetailed(
      makeChunk("c1", "Can someone check the staging deploy status?", 0.86)
    )
    expect(uncalibratedWake.triggered).toBe(true)
    expect(uncalibratedWake.reason).toBe("high_confidence_score")
    expect(uncalibratedWake.resolvedThreshold).toBe(0.85)
    expect(evaluateAmbientTrigger(makeChunk("c1", "Can someone check the staging deploy status?", 0.86))).toEqual({
      triggered: true,
      reason: "high_confidence_score",
      matchedPhrase: null
    })

    // With calibration map applied, raw 0.86 calibrates down to 0.40 < 0.85 -> suppresses false wake!
    const calibratedSuppressed = evaluateAmbientTriggerDetailed(
      makeChunk("c2", "Can someone check the staging deploy status?", 0.86),
      {
        calibration: { map: calMap, modelIdentity }
      }
    )
    expect(calibratedSuppressed.triggered).toBe(false)
    expect(calibratedSuppressed.calibrationApplied).toBe(true)
    expect(calibratedSuppressed.calibratedActionableScore).toBeCloseTo(0.4, 5)
    expect(calibratedSuppressed.calibrationRefusalReason).toBeNull()

    // Raw 0.95 calibrates to 0.95 >= 0.85 -> wakes Tier-2 duplex!
    const calibratedWake = evaluateAmbientTriggerDetailed(
      makeChunk("c3", "Pull up Q3 burn numbers right now.", 0.95),
      {
        calibration: { map: calMap, modelIdentity }
      }
    )
    expect(calibratedWake.triggered).toBe(true)
    expect(calibratedWake.reason).toBe("high_confidence_score")
    expect(calibratedWake.calibrationApplied).toBe(true)
    expect(calibratedWake.calibratedActionableScore).toBeCloseTo(0.95, 5)

    // Fail-closed: mismatched modelIdentity refuses wake even on raw 0.99!
    const driftedModel = evaluateAmbientTriggerDetailed(
      makeChunk("c4", "Pull up Q3 burn numbers right now.", 0.99),
      {
        calibration: { map: calMap, modelIdentity: "local:ambient-asr-wake-v2-uncalibrated" }
      }
    )
    expect(driftedModel.triggered).toBe(false)
    expect(driftedModel.calibrationApplied).toBe(false)
    expect(driftedModel.calibrationRefusalReason).toBe("identity_mismatch")

    // Fail-closed: mismatched questionSetDigest refuses wake even on raw 0.99!
    const driftedDigest = evaluateAmbientTriggerDetailed(
      makeChunk("c5", "Pull up Q3 burn numbers right now.", 0.99),
      {
        calibration: { map: calMap, modelIdentity, questionSetDigest: "f".repeat(64) }
      }
    )
    expect(driftedDigest.triggered).toBe(false)
    expect(driftedDigest.calibrationRefusalReason).toBe("digest_mismatch")

    // Named threshold override (`voice.ambient.wake`) adjusts wake threshold cleanly
    const overrideEval = evaluateAmbientTriggerDetailed(
      makeChunk("c6", "Can someone summarize the sprint notes?", 0.76),
      {
        decisionOverrides: { [AMBIENT_VOICE_WAKE_SETTING_NAME]: 0.75 }
      }
    )
    expect(overrideEval.triggered).toBe(true)
    expect(overrideEval.resolvedThreshold).toBe(0.75)
  })

  it.effect(
    "enforces calibrated voice.ambient.wake gate during live AMBIENT_LOCAL_BUFFER -> DUPLEX_ACTIVE transitions",
    () =>
      Effect.gen(function* () {
        const events: Array<AmbientVoiceWakeFeedbackEvent> = []
        // 10 room sessions: noisy chatter around 0.86..0.90 is muted/dismissed;
        // real voice requests around 0.94..0.98 are engaged!
        for (let g = 0; g < 10; g++) {
          events.push({
            id: `mute-${g}-a`,
            groupId: `room-session-${g}`,
            rawActionableScore: 0.86 + (g % 3) * 0.01,
            outcome: "user_muted"
          })
          events.push({
            id: `dismiss-${g}-b`,
            groupId: `room-session-${g}`,
            rawActionableScore: 0.89 + (g % 2) * 0.01,
            outcome: "user_dismissed"
          })
          events.push({
            id: `engaged-${g}-c`,
            groupId: `room-session-${g}`,
            rawActionableScore: 0.95 + (g % 4) * 0.01,
            outcome: "engaged_voice_turn"
          })
        }

        const fitted = calibrateAmbientVoiceWakeFromFeedback(events, {
          modelIdentity: "local:ambient-wake-room-cal",
          datasetRev: "room-feedback-v1",
          falseWakeFpCost: 4.0,
          missedWakeFnCost: 1.0
        })

        // ReAnchor raises the wake threshold above the noisy 0.86..0.90 chatter band!
        expect(fitted.initialThreshold).toBe(0.85)
        expect(fitted.fittedThreshold).toBeGreaterThan(0.9)
        expect(fitted.fittedThreshold).toBeLessThanOrEqual(0.95)
        expect(fitted.engagedCount).toBe(10)
        expect(fitted.dismissedOrMutedCount).toBe(20)
        expect(fitted.artifact.cvSummary.cvAfter).toBeGreaterThan(fitted.artifact.cvSummary.cvBefore)
        expect(fitted.calibrationMap).not.toBeNull()

        const layer = makeAmbientVoiceControllerLayer({
          decisionOverrides: fitted.decisionOverrides
        })

        return yield* Effect.gen(function* () {
          const controller = yield* AmbientVoiceControllerService
          yield* controller.enableAmbientMode({ roomConsentGranted: true })

          // Noisy 0.88 chatter that would have falsely woken at 0.85 now stays in Tier-1!
          const suppressed = yield* controller.ingestLocalAsrChunk(
            makeChunk("live-1", "Yeah we should probably check the deployment later.", 0.88, 1_000)
          )
          expect(suppressed.triggered).toBe(false)
          const snap1 = yield* controller.snapshot
          expect(snap1.state).toBe("ambient_local_buffer")

          // Truly actionable 0.96 turn wakes Tier-2 duplex cleanly!
          const woken = yield* controller.ingestLocalAsrChunk(
            makeChunk("live-2", "Check the prod error rate and open the incident view.", 0.96, 2_000)
          )
          expect(woken.triggered).toBe(true)
          expect(woken.triggerReason).toBe("high_confidence_score")
          const snap2 = yield* controller.snapshot
          expect(snap2.state).toBe("duplex_active")
        }).pipe(Effect.provide(Layer.mergeAll(layer, TestClock.layer())))
      })
  )
})
