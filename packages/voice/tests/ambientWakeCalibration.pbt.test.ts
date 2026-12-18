import { describe, expect } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  calibrateAmbientVoiceWakeFromFeedback,
  type AmbientVoiceWakeFeedbackEvent,
  type AmbientVoiceWakeFeedbackOutcome
} from "../src/ambientWakeCalibration.ts"
import {
  estimateTokenCount,
  evaluateAmbientTriggerDetailed
} from "../src/ambientController.ts"

const outcomeGen = gen.constantFrom<AmbientVoiceWakeFeedbackOutcome>(
  "engaged_voice_turn",
  "user_muted",
  "user_dismissed",
  "silent_ignored"
)

const feedbackEventGen = gen
  .record({
    idx: gen.int({ min: 0, max: 1000 }),
    group: gen.int({ min: 0, max: 5 }),
    score: gen.oneOf(
      gen.int({ min: -5, max: 15 }).map((n) => n / 10),
      gen.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY)
    ),
    outcome: outcomeGen
  })
  .map(
    ({ idx, group, score, outcome }): AmbientVoiceWakeFeedbackEvent => ({
      id: `ev_${idx}`,
      groupId: `room_${group}`,
      rawActionableScore: score,
      outcome
    })
  )

describe("packages/voice ambient wake calibration PBT (@anomaly/tear/pbt/vitest)", () => {
  propTest(
    "calibrateAmbientVoiceWakeFromFeedback produces finite bounded thresholds and exact outcome counts",
    property(
      gen.array(feedbackEventGen, { minLength: 0, maxLength: 24 }),
      (events, cx) => {
        cx.collect(events.length >= 20 ? "calibrated-20+" : events.length === 0 ? "empty" : "small")
        const res = calibrateAmbientVoiceWakeFromFeedback(events, {
          bootstrapResamples: 10,
          bootstrapSeed: 42
        })
        expect(Number.isFinite(res.fittedThreshold)).toBe(true)
        expect(res.fittedThreshold).toBeGreaterThanOrEqual(0)
        expect(res.fittedThreshold).toBeLessThanOrEqual(1)
        expect(res.engagedCount + res.dismissedOrMutedCount).toBe(events.length)
        if (events.length < 20) {
          expect(res.calibrationMap).toBeNull()
        } else {
          expect(res.calibrationMap).not.toBeNull()
        }
      }
    )
  )

  propTest(
    "evaluateAmbientTriggerDetailed fails closed on invalid probabilities and honors wake words",
    property(
      gen.constantFrom("hey nova check builds", "random room chatter", "hey openagents run tests"),
      gen.oneOf(
        gen.int({ min: -5, max: 15 }).map((n) => n / 10),
        gen.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY)
      ),
      gen.int({ min: 1, max: 9 }).map((n) => n / 10),
      (text, score, threshold, cx) => {
        const res = evaluateAmbientTriggerDetailed(
          {
            id: "chunk_1",
            text,
            capturedAtMs: 1_000,
            actionableScore: score
          },
          { actionableScoreThreshold: threshold }
        )
        cx.collect(res.triggered ? (res.reason ?? "triggered") : (res.calibrationRefusalReason ?? "silent"))
        if (text.startsWith("hey ")) {
          expect(res.triggered).toBe(true)
          expect(res.reason).toBe("wake_word")
        } else if (!Number.isFinite(score) || score < 0 || score > 1) {
          expect(res.triggered).toBe(false)
          expect(res.calibrationRefusalReason).toBe("invalid_probability")
        } else {
          expect(res.triggered).toBe(score >= threshold)
        }
      }
    )
  )

  propTest(
    "estimateTokenCount is non-negative, finite, and monotonic under concatenation",
    property(
      gen.string({ minLength: 0, maxLength: 40 }),
      gen.string({ minLength: 0, maxLength: 40 }),
      (a, b, cx) => {
        const ca = estimateTokenCount(a)
        const cab = estimateTokenCount(`${a} ${b}`)
        cx.collect(ca === 0 ? "zero" : "positive")
        expect(ca).toBeGreaterThanOrEqual(0)
        expect(Number.isFinite(ca)).toBe(true)
        expect(cab).toBeGreaterThanOrEqual(ca)
      }
    )
  )
})
