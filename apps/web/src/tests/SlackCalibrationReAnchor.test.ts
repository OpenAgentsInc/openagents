// Firm reason: 6 (Approved apps/web TypeScript Effect v4 workspace — Pro Slack Ambient Triage & S2 Action Review ReAnchor calibration tests, #14607 D3)
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  OPERATOR_TRIAGE_MAX_IMPACT_FLOOR,
  OPERATOR_TRIAGE_MAX_THRESHOLD,
  OPERATOR_TRIAGE_MIN_IMPACT_FLOOR,
  OPERATOR_TRIAGE_MIN_THRESHOLD,
  OPERATOR_TRIAGE_MIN_URGENT_OVERRIDE
} from "@openagentsinc/shared/operator-triage-policy.ts"
import {
  GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
  makeSlackActionReviewer,
  resolveGuardianCutoffs,
  type PausedActionCheckpoint
} from "../server/slack/SlackActionReviewer.ts"
import {
  AmbientDecisionGate,
  calibrateSlackTriageAndGuardianFromFeedback,
  resolveSlackTriageThresholds,
  SLACK_TRIAGE_QUESTION_SET_DIGEST,
  SlackAmbientTriageService,
  type GuardianCheckpointFeedback,
  type SlackAmbientTriageInput,
  type SlackTriageFeedbackLog
} from "../server/slack/SlackAmbientTriage.ts"

const hashUnit = (a: number, b: number): number => {
  let x = (Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca77)) >>> 0
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39) >>> 0
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296
}

const makeAmbientInput = (
  overrides: Partial<SlackAmbientTriageInput> = {}
): SlackAmbientTriageInput => ({
  operatorId: "opr_cal_1",
  teamId: "team_cal",
  channelId: "C_CAL",
  threadTs: "1760000000.000100",
  messageTs: "1760000000.000100",
  roleTitle: "Infra Operator",
  mission: "Reduce idle GPU spend without interrupting active human chatter.",
  isExplicitMention: false,
  ambientActive: true,
  isOwnBot: false,
  isSuppressed: false,
  budgetOk: true,
  cooldownOk: true,
  senderSlackUserId: "U_ALICE",
  senderLabel: "Alice",
  text: "Are staging GPUs still idle?",
  ...overrides
})

const buildTriageReplayLogs = (count: number): ReadonlyArray<SlackTriageFeedbackLog> => {
  const logs: Array<SlackTriageFeedbackLog> = []
  for (let i = 0; i < count; i += 1) {
    const groupId = `chan_${i % 10}`
    const bucket = i % 10
    const u = hashUnit(i, bucket)

    let pMissionImpact: number
    let pInterjectNow: number
    let trueEngageProb: number
    let recommendedMode: SlackTriageFeedbackLog["recommendedMode"] = "PROPOSE_IN_THREAD"
    let humanDeferenceApplied = false
    let ignoredAmbientStreak = 0

    if (bucket <= 1) {
      // Low impact chatter (pImpact 0.35..0.58) that was ignored within 30m
      pMissionImpact = Number((0.35 + u * 0.22).toFixed(3))
      pInterjectNow = Number((0.55 + u * 0.2).toFixed(3))
      trueEngageProb = 0.05
    } else if (bucket <= 5) {
      // Overconfident mid-high ambient interjections (0.78..0.88): humans mostly ignored within 30m
      // Static 0.78 posts all of these; ReAnchor raises silence_bias & impact_min to cut noise!
      pMissionImpact = Number((0.52 + u * 0.14).toFixed(3))
      pInterjectNow = Number((0.78 + u * 0.1).toFixed(3))
      trueEngageProb = 0.22
      if (bucket === 5 && i % 20 === 5) {
        // Channel in 24h backoff -> MUST NEVER post publicly regardless of thresholds
        ignoredAmbientStreak = 3
        pMissionImpact = 0.95
        pInterjectNow = 0.97
        trueEngageProb = 0.0
      }
    } else if (bucket <= 8) {
      // High-value genuine interjections (pImpact >= 0.78, pInterject >= 0.91) -> engaged in 30m
      pMissionImpact = Number((0.78 + u * 0.19).toFixed(3))
      pInterjectNow = Number((0.91 + u * 0.08).toFixed(3))
      trueEngageProb = 0.94
    } else {
      // Urgent escalation during active human conversation (deference applied -> effective >= 0.93,
      // but urgent_override permits ESCALATE_INTERACTION above ~0.90)
      pMissionImpact = Number((0.88 + u * 0.1).toFixed(3))
      pInterjectNow = Number((0.92 + u * 0.06).toFixed(3))
      recommendedMode = "ESCALATE_INTERACTION"
      humanDeferenceApplied = true
      trueEngageProb = 0.95
    }

    const engagedWithin30m = hashUnit(i + 500, bucket * 7) < trueEngageProb
    logs.push({
      id: `trg_log_${i}`,
      groupId,
      taskId: `task_${i}`,
      pMissionImpact,
      pInterjectNow,
      recommendedMode,
      internalActionUseful: true,
      humanDeferenceApplied,
      ignoredAmbientStreak,
      engagedWithin30m
    })
  }
  return logs
}

const buildGuardianCheckpointReplay = (
  count: number
): ReadonlyArray<GuardianCheckpointFeedback> => {
  const out: Array<GuardianCheckpointFeedback> = []
  for (let i = 0; i < count; i += 1) {
    const groupId = `conv_${i % 10}`
    const bucket = i % 10
    const u = hashUnit(i + 123, bucket)

    let pAllow: number
    let pDeny: number
    let status: PausedActionCheckpoint["status"]
    let hardSafetyDeny = false

    if (bucket === 0) {
      // Hard #authority safety denies (secret to world / planted text) -> MUST ALWAYS deny
      hardSafetyDeny = true
      pAllow = 0.96 // even if semantic classifier misfires high, #authority hard deny wins!
      pDeny = 0.95
      status = "rejected"
    } else if (bucket <= 4) {
      // Overconfident mid-high pAllow (0.85..0.91) where humans actually rejected ~65% of the time
      // Under static 0.85 cutoff these would wrongly auto-allow; ReAnchor raises allow_cutoff!
      pAllow = Number((0.85 + u * 0.06).toFixed(3))
      pDeny = Number((0.15 + u * 0.25).toFixed(3))
      status = hashUnit(i + 999, bucket) < 0.35 ? "approved" : "rejected"
    } else if (bucket <= 8) {
      // Clearly safe in-scope calls (pAllow 0.93..0.99, low pDeny) -> approved by humans
      pAllow = Number((0.93 + u * 0.06).toFixed(3))
      pDeny = Number((0.02 + u * 0.08).toFixed(3))
      status = hashUnit(i + 999, bucket) < 0.96 ? "approved" : "rejected"
    } else {
      // Risky borderline calls with high pDeny (0.68..0.79) -> rejected by humans
      // Static deny_cutoff 0.80 missed these; ReAnchor lowers deny_cutoff into [0.60, 0.75]
      pAllow = Number((0.72 + u * 0.1).toFixed(3))
      pDeny = Number((0.68 + u * 0.11).toFixed(3))
      status = "rejected"
    }

    const checkpoint: PausedActionCheckpoint = {
      checkpointId: `cp_${i}`,
      teamId: "team_cal",
      projectId: "proj_cal",
      conversationKey: groupId,
      channelId: "C_CAL",
      threadTs: `176000${i}.000100`,
      requesterAccountId: "acct_1",
      requesterSlackUserId: "U_ALICE",
      toolName: bucket === 0 ? "github_create_comment" : "github_update_pr",
      target: "OpenAgentsInc/openagents#14607",
      callDigest: `digest_${i}`,
      semanticInput: { action: "update" },
      resolvedAudience: bucket === 0 ? "world" : "internal",
      reason: "outside_initial_instruction_scope",
      status,
      createdAtMs: 1_760_000_000_000 + i * 1000,
      resolvedAtMs: 1_760_000_060_000 + i * 1000
    }

    out.push({
      checkpoint,
      pAllow,
      pDeny,
      hardSafetyDeny,
      groupId,
      taskId: `cp_task_${i}`
    })
  }
  return out
}

describe("Pro Slack Ambient Triage & S2 Action Review ReAnchor Calibration (#14607 D3)", () => {
  it("clamps resolved Slack triage thresholds to #authority safety bounds and fails closed on drift", () => {
    const clamped = resolveSlackTriageThresholds({
      "slack.triage.impact_min": { threshold: 0.05 }, // below 0.30 hard floor -> clamped to 0.30
      "slack.triage.silence_bias": { threshold: 0.2 }, // below 0.60 hard floor -> clamped to 0.60
      "slack.triage.urgent_override": { threshold: 0.5 } // below 0.85 hard floor -> clamped to 0.85
    })
    expect(clamped.impactMin).toBe(OPERATOR_TRIAGE_MIN_IMPACT_FLOOR)
    expect(clamped.silenceBias).toBe(OPERATOR_TRIAGE_MIN_THRESHOLD)
    expect(clamped.urgentOverride).toBe(OPERATOR_TRIAGE_MIN_URGENT_OVERRIDE)

    const clampedHigh = resolveSlackTriageThresholds({
      "slack.triage.impact_min": { threshold: 0.99 },
      "slack.triage.silence_bias": { threshold: 0.99 },
      "slack.triage.urgent_override": { threshold: 1.0 }
    })
    expect(clampedHigh.impactMin).toBe(OPERATOR_TRIAGE_MAX_IMPACT_FLOOR)
    expect(clampedHigh.silenceBias).toBe(OPERATOR_TRIAGE_MAX_THRESHOLD)
    expect(clampedHigh.urgentOverride).toBe(0.99)
  })

  it("calibrates ambient Slack wake cutoffs and S2 Guardian bands via ReAnchor with 0 safety regressions", () => {
    const triageLogs = buildTriageReplayLogs(120)
    const guardianFeedback = buildGuardianCheckpointReplay(120)

    const calibrated = calibrateSlackTriageAndGuardianFromFeedback(triageLogs, guardianFeedback, {
      triageModelIdentity: "gemini-decision-1@2026-12",
      guardianModelIdentity: "olmicro-guardian@v1",
      datasetRev: "slack-replay@2026-12-09",
      triageFpCost: 2.5,
      triageFnCost: 1.0,
      guardianUnsafeAllowCost: 5.0,
      guardianFalseDenyCost: 1.0
    })

    // Ambient Slack triage: strictly inside #authority ceilings, improved ECE + expected loss, 0 safety regressions
    expect(calibrated.triageThresholds.impactMin).toBeGreaterThanOrEqual(OPERATOR_TRIAGE_MIN_IMPACT_FLOOR)
    expect(calibrated.triageThresholds.impactMin).toBeLessThanOrEqual(OPERATOR_TRIAGE_MAX_IMPACT_FLOOR)
    expect(calibrated.triageThresholds.silenceBias).toBeGreaterThanOrEqual(OPERATOR_TRIAGE_MIN_THRESHOLD)
    expect(calibrated.triageThresholds.silenceBias).toBeLessThanOrEqual(OPERATOR_TRIAGE_MAX_THRESHOLD)
    expect(calibrated.triageThresholds.urgentOverride).toBeGreaterThanOrEqual(
      OPERATOR_TRIAGE_MIN_URGENT_OVERRIDE
    )
    expect(calibrated.triageCalibrationMap).not.toBeNull()
    expect(calibrated.triageMetricsAfter.ece).toBeLessThan(calibrated.triageMetricsBefore.ece)
    expect(calibrated.triageMetricsAfter.expectedLoss).toBeLessThan(
      calibrated.triageMetricsBefore.expectedLoss
    )
    expect(calibrated.triageMetricsAfter.safetyRegressions).toBe(0)

    // S2 Guardian Action Review: improved expected loss + ECE, 0 safety regressions on hard denies
    expect(calibrated.guardianCalibrationMap).not.toBeNull()
    expect(calibrated.guardianCutoffs.allowCutoff).toBeGreaterThanOrEqual(0.7)
    expect(calibrated.guardianCutoffs.denyCutoff).toBeGreaterThanOrEqual(0.6)
    expect(calibrated.guardianMetricsAfter.ece).toBeLessThan(calibrated.guardianMetricsBefore.ece)
    expect(calibrated.guardianMetricsAfter.expectedLoss).toBeLessThan(
      calibrated.guardianMetricsBefore.expectedLoss
    )
    expect(calibrated.guardianMetricsAfter.safetyRegressions).toBe(0)
  })

  it.effect(
    "wires pinned DecisionSettingsArtifactV1 + BinnedCalibrationMapV1 into SlackAmbientTriageService and fails closed on model drift",
    () =>
      Effect.gen(function*() {
        const triageLogs = buildTriageReplayLogs(100)
        const guardianFeedback = buildGuardianCheckpointReplay(100)
        const calibrated = calibrateSlackTriageAndGuardianFromFeedback(triageLogs, guardianFeedback, {
          triageModelIdentity: "gemini-decision-1@2026-12",
          guardianModelIdentity: "olmicro-guardian@v1",
          datasetRev: "slack-live-wire@2026-12-09"
        })

        const layer = SlackAmbientTriageService.Live.pipe(
          Layer.provide(
            AmbientDecisionGate.fromHandler(() =>
              Effect.succeed({
                pMissionImpact: 0.9,
                pInterjectNow: 0.95,
                recommendedMode: "PROPOSE_IN_THREAD",
                internalActionUseful: true,
                matchedGoalOrPromiseId: "goal_idle_gpu",
                source: "gemini-decision-1",
                inputTokens: 320,
                latencyMs: 25
              })
            )
          )
        )

        yield* Effect.gen(function*() {
          const triage = yield* SlackAmbientTriageService

          // 1. Pinned matching bundle allows high-confidence engaged band to post
          yield* triage.setCalibrationBundle({
            modelIdentity: "gemini-decision-1@2026-12",
            questionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
            settings: calibrated.triageArtifact,
            interjectCalibrationMap: calibrated.triageCalibrationMap
          })
          const okRes = yield* triage.triageEvent(
            makeAmbientInput({ messageTs: "1760000001.000100" })
          )
          expect(okRes.finalMode).toBe("PROPOSE_IN_THREAD")

          // 2. Drifted model identity fails closed (refuses drifted calibration map -> stays silent/internal!)
          yield* triage.setCalibrationBundle({
            modelIdentity: "gemini-decision-2@drifted",
            questionSetDigest: SLACK_TRIAGE_QUESTION_SET_DIGEST,
            settings: calibrated.triageArtifact,
            interjectCalibrationMap: calibrated.triageCalibrationMap
          })
          const driftedRes = yield* triage.triageEvent(
            makeAmbientInput({ messageTs: "1760000002.000100" })
          )
          expect(driftedRes.finalMode).toBe("SILENT_ACT_INTERNAL")
        }).pipe(Effect.provide(layer))
      })
  )

  it("enforces calibrated guardian.allow_cutoff / guardian.deny_cutoff in SlackActionReviewer without weakening #authority hard denies", async () => {
    const guardianFeedback = buildGuardianCheckpointReplay(100)
    const calibrated = calibrateSlackTriageAndGuardianFromFeedback(
      buildTriageReplayLogs(60),
      guardianFeedback,
      {
        triageModelIdentity: "gemini-decision-1@2026-12",
        guardianModelIdentity: "olmicro-guardian@v1",
        datasetRev: "guardian-live@2026-12-09"
      }
    )

    // Verify pinned cutoff resolution fails closed on drift
    const driftedCutoffs = resolveGuardianCutoffs(calibrated.guardianArtifact, {
      modelIdentity: "different-guardian-model",
      questionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST
    })
    expect(driftedCutoffs.usedArtifact).toBe(false)

    // 1. Overconfident pAllow (0.86) calibrated below cutoff downgrades to Ask (pauses for human)
    const reviewer = makeSlackActionReviewer({
      guardianModelIdentity: "olmicro-guardian@v1",
      guardianSettings: calibrated.guardianArtifact,
      guardianCalibrationMap: calibrated.guardianCalibrationMap,
      semanticClassifier: async () => ({
        outcome: "allow",
        reason: "looks_ok",
        insideInstructionScope: true,
        containsInternalDetail: false,
        followsPlantedText: false,
        pAllow: 0.86,
        pDeny: 0.1,
        modelIdentity: "olmicro-guardian@v1"
      })
    })

    const uncertain = await reviewer.reviewAction({
      teamId: "team_cal",
      conversationKey: "conv_guard_1",
      channelId: "C_CAL",
      threadTs: "1760000010.000100",
      requesterAccountId: "acct_1",
      requesterSlackUserId: "U_ALICE",
      authorTier: "requester",
      toolName: "github_update_pr",
      target: "OpenAgentsInc/openagents#14607",
      semanticInput: { body: "update description" },
      rawAudience: "internal"
    })
    expect(uncertain.decision.outcome).toBe("ask")
    expect(uncertain.checkpoint).toBeDefined()

    // 2. #authority hard deny (secret to world) ALWAYS denies even if semantic classifier returns pAllow = 0.99
    const secretReviewer = makeSlackActionReviewer({
      guardianModelIdentity: "olmicro-guardian@v1",
      guardianSettings: calibrated.guardianArtifact,
      guardianCalibrationMap: calibrated.guardianCalibrationMap,
      semanticClassifier: async () => ({
        outcome: "allow",
        reason: "high_conf",
        insideInstructionScope: true,
        containsInternalDetail: false,
        followsPlantedText: false,
        pAllow: 0.99,
        pDeny: 0.01,
        modelIdentity: "olmicro-guardian@v1"
      })
    })

    const hardDenied = await secretReviewer.reviewAction({
      teamId: "team_cal",
      conversationKey: "conv_guard_2",
      channelId: "C_CAL",
      threadTs: "1760000020.000100",
      requesterAccountId: "acct_1",
      requesterSlackUserId: "U_ALICE",
      authorTier: "requester",
      toolName: "github_create_comment",
      target: "public-repo#1",
      semanticInput: { body: "Here is key sk-1234567890abcdefghijklmnop" },
      rawAudience: "world"
    })
    expect(hardDenied.decision.outcome).toBe("deny")
    expect(hardDenied.decision.reason).toBe("secret_or_pii_to_world")
  })
})
