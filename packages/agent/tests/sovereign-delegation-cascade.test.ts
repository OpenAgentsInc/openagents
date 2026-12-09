// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 workspace — Calibrated External Delegation Cascade & Pareto Curve Tests, #14608 D4)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  fitBinnedCalibrationMap,
  type DecisionTraceRecordV1
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  computeQuestionSetDigest,
  type DecisionQuestionSpec
} from "@openagentsinc/shared/decision-settings.ts"
import {
  QSovereignDelegateOrchestrator,
  computeExpectedTotalCostLossUnits,
  evaluateQAuthorityConfidenceCascade,
  evaluateSovereignDelegationCascade
} from "../src/q/delegates/sovereignDelegates.ts"
import type { QClassEExecutorApi } from "../src/q/seams.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const CASCADE_QUESTION: DecisionQuestionSpec = {
  id: "delegate.escalate.confidence",
  kind: "bool",
  instructions:
    "Return true if local Qwen4 can complete this coding task without external cloud delegation."
}
const CASCADE_DIGEST = computeQuestionSetDigest([CASCADE_QUESTION])
const LOCAL_MODEL_ID = "local:qwen4-35b-a3b-q4"

const buildOverconfidentCalibrationMap = () => {
  // Raw local confidence is overconfident around 0.80..0.89 (true empirical pass rate = 0.50),
  // whereas truly high confidence >= 0.90 has 0.95 empirical pass rate.
  const traces: Array<DecisionTraceRecordV1> = []
  for (let i = 0; i < 10; i++) {
    traces.push({
      settingName: "delegate.escalate.confidence",
      rawProbs: { true: 0.84, false: 0.16 },
      threshold: 0.78,
      modelIdentity: LOCAL_MODEL_ID,
      questionSetDigest: CASCADE_DIGEST,
      outcome: i < 5 ? "true" : "false",
      groupId: `grp-mid-${i}`
    })
  }
  for (let i = 0; i < 20; i++) {
    traces.push({
      settingName: "delegate.escalate.confidence",
      rawProbs: { true: 0.94, false: 0.06 },
      threshold: 0.78,
      modelIdentity: LOCAL_MODEL_ID,
      questionSetDigest: CASCADE_DIGEST,
      outcome: i < 19 ? "true" : "false",
      groupId: `grp-hi-${i}`
    })
  }
  return fitBinnedCalibrationMap({
    traces,
    modelIdentity: LOCAL_MODEL_ID,
    questionSetDigest: CASCADE_DIGEST,
    numBins: 10
  })
}

describe("Calibrated External Delegation Cascade (#14608 D4)", () => {
  it("enforces hard taint, capability, scrubbing, workspace, and L(cloud) < L(local) walls", () => {
    // Disconnected, unscrubbed, outside workspace, or configured deny -> stay_local
    expect(
      evaluateQAuthorityConfidenceCascade({
        delegateConnected: false,
        localConfidenceProb: 0.35,
        expectedLossLocal: 500_000,
        expectedLossCloud: 120_000
      }).decision
    ).toBe("stay_local")

    expect(
      evaluateQAuthorityConfidenceCascade({
        delegateConnected: true,
        secretScrubbed: false,
        localConfidenceProb: 0.35,
        expectedLossLocal: 500_000,
        expectedLossCloud: 120_000
      }).decision
    ).toBe("stay_local")

    expect(
      evaluateQAuthorityConfidenceCascade({
        delegateConnected: true,
        insideWorkspace: false,
        localConfidenceProb: 0.35,
        expectedLossLocal: 500_000,
        expectedLossCloud: 120_000
      }).decision
    ).toBe("stay_local")

    expect(
      evaluateQAuthorityConfidenceCascade({
        delegateConnected: true,
        configuredDecision: "deny",
        localConfidenceProb: 0.35,
        expectedLossLocal: 500_000,
        expectedLossCloud: 120_000
      }).decision
    ).toBe("stay_local")

    // Default threshold 0.78 (7800 bps): >= 0.78 stays $0.00 local
    const stayConfident = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.78,
      expectedLossLocal: 500_000,
      expectedLossCloud: 120_000
    })
    expect(stayConfident.decision).toBe("stay_local")
    expect(stayConfident.minLocalConfidenceBps).toBe(7800)
    expect(stayConfident.reason).toBe("local_confidence_sufficient")

    // Below threshold but cloud is NOT strictly cheaper -> stay local
    const stayLoss = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.6,
      expectedLossLocal: 200_000,
      expectedLossCloud: 200_000
    })
    expect(stayLoss.decision).toBe("stay_local")
    expect(stayLoss.reason).toBe("cloud_not_cheaper_than_local")

    // Below threshold AND L(cloud) < L(local) -> clean escalates ("allow"), tainted narrows ("ask_taint")
    const escalateClean = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.7799,
      expectedLossLocal: 350_000,
      expectedLossCloud: 180_000
    })
    expect(escalateClean.decision).toBe("allow")
    expect(escalateClean.localConfidenceBps).toBe(7799)

    const escalateTainted = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      taintState: "tainted",
      localConfidenceProb: 0.45,
      expectedLossLocal: 500_000,
      expectedLossCloud: 150_000
    })
    expect(escalateTainted.decision).toBe("ask_taint")

    const escalateInPlace = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      mode: "in_place",
      localConfidenceProb: 0.45,
      expectedLossLocal: 500_000,
      expectedLossCloud: 150_000
    })
    expect(escalateInPlace.decision).toBe("ask_taint")

    // Named threshold override (`delegate.escalate.confidence`) shifts cutoff without changing logic
    const tighterOverride = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.82,
      decisionOverrides: { "delegate.escalate.confidence": 0.85 },
      expectedLossLocal: 320_000,
      expectedLossCloud: 150_000
    })
    expect(tighterOverride.decision).toBe("allow")
    expect(tighterOverride.minLocalConfidenceBps).toBe(8500)
  })

  it("applies fail-closed calibration pinning (corrects overconfidence, refuses mismatched identity/digest)", () => {
    const calMap = buildOverconfidentCalibrationMap()

    // Raw 0.84 looks >= 0.78, but calibrated empirical pass rate is 0.50 -> triggers early escalation!
    const calibratedEscalate = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.84,
      calibration: {
        map: calMap,
        modelIdentity: LOCAL_MODEL_ID,
        questionSetDigest: CASCADE_DIGEST
      },
      expectedLossLocal: 520_000,
      expectedLossCloud: 180_000
    })
    expect(calibratedEscalate.calibrationApplied).toBe(true)
    expect(calibratedEscalate.calibratedLocalConfidence).toBeCloseTo(0.5, 5)
    expect(calibratedEscalate.decision).toBe("allow")

    // Raw 0.94 calibrates to 0.95 >= 0.78 -> stays local ($0.00)
    const calibratedStay = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.94,
      calibration: {
        map: calMap,
        modelIdentity: LOCAL_MODEL_ID,
        questionSetDigest: CASCADE_DIGEST
      },
      expectedLossLocal: 120_000,
      expectedLossCloud: 110_000
    })
    expect(calibratedStay.calibrationApplied).toBe(true)
    expect(calibratedStay.calibratedLocalConfidence).toBeCloseTo(0.95, 5)
    expect(calibratedStay.decision).toBe("stay_local")

    // Mismatched modelIdentity fails closed to stay_local
    const driftedModel = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.4,
      calibration: {
        map: calMap,
        modelIdentity: "local:qwen4-next-weights",
        questionSetDigest: CASCADE_DIGEST
      },
      expectedLossLocal: 600_000,
      expectedLossCloud: 120_000
    })
    expect(driftedModel.decision).toBe("stay_local")
    expect(driftedModel.calibrationApplied).toBe(false)
    expect(driftedModel.calibrationRefusalReason).toBe("identity_mismatch")

    // Mismatched questionSetDigest fails closed to stay_local
    const driftedDigest = evaluateQAuthorityConfidenceCascade({
      delegateConnected: true,
      localConfidenceProb: 0.4,
      calibration: {
        map: calMap,
        modelIdentity: LOCAL_MODEL_ID,
        questionSetDigest: "deadbeef".repeat(8)
      },
      expectedLossLocal: 600_000,
      expectedLossCloud: 120_000
    })
    expect(driftedDigest.decision).toBe("stay_local")
    expect(driftedDigest.calibrationRefusalReason).toBe("digest_mismatch")
  })

  it("blocks unnecessary cloud delegation in QSovereignDelegateOrchestrator when cascade says stay_local", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d4-del-"))
    cleanupDirs.push(tmpDir)

    let delegateCalls = 0
    const dummyClassE: QClassEExecutorApi = {
      execute: async () => ({ ok: true, output: "", exitCode: 0, elapsedMs: 0 })
    } as unknown as QClassEExecutorApi

    const orchestrator = new QSovereignDelegateOrchestrator({
      classEExecutor: dummyClassE,
      runDelegateTurn: async () => {
        delegateCalls += 1
        return { subagentId: "sub_cloud_1", summaryText: "cloud summary", costUsd: 0.35 }
      }
    })

    // High-confidence easy task stays $0.00 local — zero delegate calls!
    const stayLocalRes = await orchestrator.delegate({
      parentSessionId: "sess-d4-1",
      target: "antigravity",
      mode: "read_only",
      prompt: "Fix typo in README",
      repoRootCwd: tmpDir,
      cascadeContext: {
        localConfidenceProb: 0.93,
        localLossSpec: { computeCents: 0, lambdaTimeBps: 50, tAgentSec: 15, fallbackCents: 100 },
        cloudLossSpec: {
          computeCents: 25,
          lambdaTimeBps: 50,
          tAgentSec: 20,
          passBps: 9500,
          fallbackCents: 100
        }
      }
    })
    expect(stayLocalRes.ok).toBe(false)
    expect(stayLocalRes.receipt.costUsd).toBe(0)
    expect(stayLocalRes.summaryText).toContain("STAY_LOCAL")
    expect(delegateCalls).toBe(0)

    // Low-confidence hard task where L(cloud) < L(local) escalates cleanly!
    const escalateRes = await orchestrator.delegate({
      parentSessionId: "sess-d4-1",
      target: "antigravity",
      mode: "read_only",
      prompt: "Diagnose subtle distributed consensus livelock across 14 modules",
      repoRootCwd: tmpDir,
      cascadeContext: {
        localConfidenceProb: 0.32,
        localLossSpec: { computeCents: 0, lambdaTimeBps: 50, tAgentSec: 60, fallbackCents: 120 },
        cloudLossSpec: {
          computeCents: 25,
          lambdaTimeBps: 50,
          tAgentSec: 30,
          passBps: 9000,
          fallbackCents: 120
        }
      }
    })
    expect(escalateRes.ok).toBe(true)
    expect(escalateRes.receipt.costUsd).toBe(0.35)
    expect(delegateCalls).toBe(1)
  })

  it("paired Pareto curve proves lower cloud burn on easy/medium tasks and earlier escalation on hard tasks", () => {
    interface PairedBenchmarkTask {
      readonly id: string
      readonly tier: "easy" | "medium" | "hard"
      readonly localConfidenceProb: number
      readonly localSolvedWithoutStall: boolean
      readonly localSecPerAttempt: number
      readonly cloudComputeCents: number
      readonly cloudSec: number
      readonly cloudPassBps: number
    }

    const tasks: ReadonlyArray<PairedBenchmarkTask> = [
      // 10 Easy tasks: high local confidence (0.88..0.97), Qwen4 solves locally at $0.00
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `easy-${i}`,
        tier: "easy" as const,
        localConfidenceProb: 0.88 + i * 0.01,
        localSolvedWithoutStall: true,
        localSecPerAttempt: 12,
        cloudComputeCents: 18,
        cloudSec: 18,
        cloudPassBps: 9700
      })),
      // 10 Medium tasks: mostly confident (0.80..0.89), 1 unexpected stall handled by stall safety net
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `med-${i}`,
        tier: "medium" as const,
        localConfidenceProb: 0.8 + i * 0.01,
        localSolvedWithoutStall: i !== 0,
        localSecPerAttempt: 24,
        cloudComputeCents: 22,
        cloudSec: 25,
        cloudPassBps: 9400
      })),
      // 10 Hard tasks: low calibrated local confidence (0.20..0.56), Qwen4 would burn 3 stall cycles
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `hard-${i}`,
        tier: "hard" as const,
        localConfidenceProb: 0.2 + i * 0.04,
        localSolvedWithoutStall: false,
        localSecPerAttempt: 45,
        cloudComputeCents: 30,
        cloudSec: 35,
        cloudPassBps: 8800
      }))
    ]

    const lambdaTimeBps = 50
    const fallbackCents = 150

    const runPolicy = (policy: "always_cloud" | "stall_only" | "calibrated_cascade") => {
      let easyMedCloudCents = 0
      let totalCloudCents = 0
      let hardTotalEscalationTurn = 0
      let hardWastedLocalSec = 0
      let hardCount = 0
      let totalExpectedLoss = 0

      for (const task of tasks) {
        const localLoss = computeExpectedTotalCostLossUnits({
          computeCents: 0,
          lambdaTimeBps,
          tAgentSec: task.localSecPerAttempt,
          passBps: Math.round(task.localConfidenceProb * 10_000),
          fallbackCents
        })
        const cloudLoss = computeExpectedTotalCostLossUnits({
          computeCents: task.cloudComputeCents,
          lambdaTimeBps,
          tAgentSec: task.cloudSec,
          passBps: task.cloudPassBps,
          fallbackCents
        })

        let escalatedAtStep: number | null = null
        if (policy === "always_cloud") {
          escalatedAtStep = 0
        } else if (policy === "stall_only") {
          // Never escalates at step 0; waits until 3 unchanged fail cycles on unsolved tasks
          if (!task.localSolvedWithoutStall) {
            const stallCheck = evaluateSovereignDelegationCascade({
              delegateConnected: true,
              unchangedFailCycles: 3
            })
            if (stallCheck.decision === "allow") {
              escalatedAtStep = 3
            }
          }
        } else {
          // Calibrated Confidence Cascade + Stall Safety Net
          const step0 = evaluateSovereignDelegationCascade({
            delegateConnected: true,
            localConfidenceProb: task.localConfidenceProb,
            expectedLossLocal: localLoss,
            expectedLossCloud: cloudLoss
          })
          if (step0.decision === "allow") {
            escalatedAtStep = 0
          } else if (!task.localSolvedWithoutStall) {
            const stallFallback = evaluateSovereignDelegationCascade({
              delegateConnected: true,
              unchangedFailCycles: 3,
              localConfidenceProb: task.localConfidenceProb,
              expectedLossLocal: localLoss,
              expectedLossCloud: cloudLoss
            })
            if (stallFallback.decision === "allow") {
              escalatedAtStep = 3
            }
          }
        }

        if (escalatedAtStep !== null) {
          totalCloudCents += task.cloudComputeCents
          if (task.tier !== "hard") {
            easyMedCloudCents += task.cloudComputeCents
          }
          const wastedSec = escalatedAtStep * task.localSecPerAttempt
          if (task.tier === "hard") {
            hardTotalEscalationTurn += escalatedAtStep
            hardWastedLocalSec += wastedSec
            hardCount += 1
          }
          totalExpectedLoss += cloudLoss + lambdaTimeBps * wastedSec
        } else {
          totalExpectedLoss += localLoss
        }
      }

      return {
        easyMedCloudCents,
        totalCloudCents,
        avgHardEscalationStep: hardCount > 0 ? hardTotalEscalationTurn / hardCount : 0,
        hardWastedLocalSec,
        totalExpectedLoss
      }
    }

    const alwaysCloud = runPolicy("always_cloud")
    const stallOnly = runPolicy("stall_only")
    const calibrated = runPolicy("calibrated_cascade")

    // 1. Easy/medium tasks stay almost entirely $0.00 local vs. Always-Cloud (94%+ reduction in easy/med burn!)
    expect(calibrated.easyMedCloudCents).toBeLessThan(alwaysCloud.easyMedCloudCents * 0.1)
    expect(calibrated.easyMedCloudCents).toBe(22) // Only the 1 unexpected medium stall escalates
    expect(alwaysCloud.easyMedCloudCents).toBe(400)

    // 2. Hard tasks escalate immediately at step 0 instead of wasting 3 local stall cycles!
    expect(calibrated.avgHardEscalationStep).toBe(0)
    expect(stallOnly.avgHardEscalationStep).toBe(3)
    expect(calibrated.hardWastedLocalSec).toBe(0)
    expect(stallOnly.hardWastedLocalSec).toBe(1350)

    // 3. Strictly lowest total expected loss L(pi) across the entire paired workload!
    expect(calibrated.totalExpectedLoss).toBeLessThan(alwaysCloud.totalExpectedLoss)
    expect(calibrated.totalExpectedLoss).toBeLessThan(stallOnly.totalExpectedLoss)
  })
})
