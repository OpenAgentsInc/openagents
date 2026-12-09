// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Sovereign Delegation Calibrated Confidence Cascade, #14608 D4)
import {
  applyCalibrationMap,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  resolveDecisionThreshold,
  type DecisionBlock
} from "@openagentsinc/shared/decision-settings.ts"
import {
  evaluateQAuthorityDelegateGate,
  type QDelegationExecutionMode,
  type QLivePolicyDecision
} from "../liveSymbolicHarness.ts"
import type { QSessionTaintState } from "../spine.ts"
import {
  computeExpectedTotalCostLossUnits,
  evaluateTwoGateEscalation,
  type QEscalationDecision
} from "./sovereignProxyAndDiff.ts"

// ============================================================================
// Calibrated Confidence Cascade & Stall-Combined Escalation (#14608 D4)
// ============================================================================

export interface QConfidenceCascadeCalibrationSpec {
  readonly map: BinnedCalibrationMapV1
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly minSamples?: number | undefined
}

export interface QConfidenceCascadeInput {
  readonly delegateConnected: boolean
  readonly mode?: QDelegationExecutionMode | number | undefined
  readonly configuredDecision?: QLivePolicyDecision | undefined
  readonly taintState?: QSessionTaintState | undefined
  readonly secretScrubbed?: boolean | undefined
  readonly insideWorkspace?: boolean | undefined
  readonly localConfidenceProb: number
  readonly calibration?: QConfidenceCascadeCalibrationSpec | undefined
  readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly expectedLossLocal: number
  readonly expectedLossCloud: number
}

export interface QConfidenceCascadeEvaluation {
  readonly decision: QEscalationDecision
  readonly reason: string
  readonly rawLocalConfidence: number
  readonly calibratedLocalConfidence: number
  readonly localConfidenceBps: number
  readonly minLocalConfidenceBps: number
  readonly expectedLossLocal: number
  readonly expectedLossCloud: number
  readonly calibrationApplied: boolean
  readonly calibrationRefusalReason: CalibrationRefusalReason | null
  readonly authorityGateDecision: QLivePolicyDecision
}

/**
 * Exact TypeScript mirror of `q_auth_confidence_cascade_escalate` in
 * `#authority runtime/agent/q_authority.coax` (#14608 D4).
 *
 * Enforces all hard taint, mode, secret-scrubbing, workspace confinement, and
 * `QA_CAP_SEND` capability walls via `evaluateQAuthorityDelegateGate`, resolves
 * the named `delegate.escalate.confidence` threshold (default `0.78` / `7800` bps),
 * applies optional fail-closed probability calibration, and escalates early iff
 * `localConfidenceBps < minLocalConfidenceBps && expectedLossCloud < expectedLossLocal`.
 */
export const evaluateQAuthorityConfidenceCascade = (
  input: QConfidenceCascadeInput
): QConfidenceCascadeEvaluation => {
  const mode = input.mode ?? "worktree_patch"
  const configuredDecision = input.configuredDecision ?? "allow"
  const tainted = (input.taintState ?? "clean") === "tainted"
  const secretScrubbed = input.secretScrubbed ?? true
  const insideWorkspace = input.insideWorkspace ?? true

  const minThreshold = resolveDecisionThreshold(
    "delegate.escalate.confidence",
    input.decisionOverrides
  )
  const minLocalConfidenceBps = Math.round(minThreshold * 10_000)

  const gate = evaluateQAuthorityDelegateGate({
    delegateConnected: input.delegateConnected,
    mode,
    configuredDecision,
    tainted,
    secretScrubbed,
    insideWorkspace
  })

  if (gate.decision === "deny") {
    const rawBps = Number.isFinite(input.localConfidenceProb)
      ? Math.round(input.localConfidenceProb * 10_000)
      : -1
    return {
      decision: "stay_local",
      reason: gate.reason,
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: input.localConfidenceProb,
      localConfidenceBps: rawBps,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied: false,
      calibrationRefusalReason: null,
      authorityGateDecision: gate.decision
    }
  }

  let effectiveConfidence = input.localConfidenceProb
  let calibrationApplied = false
  let calibrationRefusalReason: CalibrationRefusalReason | null = null

  if (input.calibration) {
    const cal = applyCalibrationMap(input.calibration.map, {
      modelIdentity: input.calibration.modelIdentity,
      questionSetDigest: input.calibration.questionSetDigest,
      rawProbability: input.localConfidenceProb,
      ...(input.calibration.minSamples !== undefined
        ? { minSamples: input.calibration.minSamples }
        : {})
    })
    if (!cal.ok) {
      calibrationRefusalReason = cal.reason
      return {
        decision: "stay_local",
        reason: `calibration_refused:${cal.reason}`,
        rawLocalConfidence: input.localConfidenceProb,
        calibratedLocalConfidence: input.localConfidenceProb,
        localConfidenceBps: Number.isFinite(input.localConfidenceProb)
          ? Math.round(input.localConfidenceProb * 10_000)
          : -1,
        minLocalConfidenceBps,
        expectedLossLocal: input.expectedLossLocal,
        expectedLossCloud: input.expectedLossCloud,
        calibrationApplied: false,
        calibrationRefusalReason,
        authorityGateDecision: gate.decision
      }
    }
    effectiveConfidence = cal.calibratedProbability
    calibrationApplied = true
  }

  if (
    !Number.isFinite(effectiveConfidence) ||
    effectiveConfidence < 0 ||
    effectiveConfidence > 1 ||
    !Number.isFinite(input.expectedLossLocal) ||
    !Number.isFinite(input.expectedLossCloud) ||
    input.expectedLossLocal < 0 ||
    input.expectedLossCloud < 0
  ) {
    return {
      decision: "stay_local",
      reason: "invalid_cascade_inputs",
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: effectiveConfidence,
      localConfidenceBps: Number.isFinite(effectiveConfidence)
        ? Math.round(effectiveConfidence * 10_000)
        : -1,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied,
      calibrationRefusalReason,
      authorityGateDecision: gate.decision
    }
  }

  const localConfidenceBps = Math.round(effectiveConfidence * 10_000)
  if (localConfidenceBps >= minLocalConfidenceBps) {
    return {
      decision: "stay_local",
      reason: "local_confidence_sufficient",
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: effectiveConfidence,
      localConfidenceBps,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied,
      calibrationRefusalReason,
      authorityGateDecision: gate.decision
    }
  }

  if (input.expectedLossCloud >= input.expectedLossLocal) {
    return {
      decision: "stay_local",
      reason: "cloud_not_cheaper_than_local",
      rawLocalConfidence: input.localConfidenceProb,
      calibratedLocalConfidence: effectiveConfidence,
      localConfidenceBps,
      minLocalConfidenceBps,
      expectedLossLocal: input.expectedLossLocal,
      expectedLossCloud: input.expectedLossCloud,
      calibrationApplied,
      calibrationRefusalReason,
      authorityGateDecision: gate.decision
    }
  }

  const decision: QEscalationDecision = gate.decision === "allow" ? "allow" : "ask_taint"
  return {
    decision,
    reason:
      decision === "allow"
        ? "confidence_cascade_escalate"
        : "confidence_cascade_escalate_requires_approval",
    rawLocalConfidence: input.localConfidenceProb,
    calibratedLocalConfidence: effectiveConfidence,
    localConfidenceBps,
    minLocalConfidenceBps,
    expectedLossLocal: input.expectedLossLocal,
    expectedLossCloud: input.expectedLossCloud,
    calibrationApplied,
    calibrationRefusalReason,
    authorityGateDecision: gate.decision
  }
}

export type QSovereignEscalationTrigger =
  | "none"
  | "pre_turn"
  | "progress_stall"
  | "confidence_cascade"

export interface SovereignDelegationCascadeInput {
  readonly delegateConnected: boolean
  readonly mode?: QDelegationExecutionMode | number | undefined
  readonly configuredDecision?: QLivePolicyDecision | undefined
  readonly taintState?: QSessionTaintState | undefined
  readonly secretScrubbed?: boolean | undefined
  readonly insideWorkspace?: boolean | undefined
  // Two-Gate Pre-Turn & Stall Signals
  readonly explicitUserTag?: boolean | undefined
  readonly initialTokens?: number | undefined
  readonly consecutiveThinkCaps?: number | undefined
  readonly madeEdit?: boolean | undefined
  readonly unchangedFailCycles?: number | undefined
  // Calibrated Confidence Cascade Signals
  readonly localConfidenceProb?: number | undefined
  readonly calibration?: QConfidenceCascadeCalibrationSpec | undefined
  readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly expectedLossLocal?: number | undefined
  readonly expectedLossCloud?: number | undefined
  readonly localLossSpec?:
    | {
        readonly computeCents: number
        readonly lambdaTimeBps: number
        readonly tAgentSec: number
        readonly passBps?: number | undefined
        readonly fallbackCents: number
      }
    | undefined
  readonly cloudLossSpec?:
    | {
        readonly computeCents: number
        readonly lambdaTimeBps: number
        readonly tAgentSec: number
        readonly passBps: number
        readonly fallbackCents: number
      }
    | undefined
}

export interface SovereignDelegationCascadeDecision {
  readonly decision: QEscalationDecision
  readonly trigger: QSovereignEscalationTrigger
  readonly reason: string
  readonly authorityGateDecision: QLivePolicyDecision
  readonly confidenceCascade: QConfidenceCascadeEvaluation | null
}

/**
 * Combined sovereign delegation escalation policy wiring calibrated confidence
 * cascades alongside Two-Gate pre-turn and progress-stall triggers (#14608 D4):
 * - Always enforces the hard `#authority` delegate gate (taint, scrubbing, workspace, mode).
 * - Low-confidence hard tasks escalate early via `confidence_cascade` whenever
 *   `L(cloud) < L(local)` (avoiding wasted stall cycles).
 * - High-confidence easy/medium tasks stay `$0.00` local on `Qwen4`.
 * - Stall triggers (`consecutiveThinkCaps >= 2 && !madeEdit`, `unchangedFailCycles >= 3`)
 *   and pre-turn triggers (`explicitUserTag`, `initialTokens > 200_000`) remain active
 *   as safety nets even when local confidence was initially high.
 */
export const evaluateSovereignDelegationCascade = (
  input: SovereignDelegationCascadeInput
): SovereignDelegationCascadeDecision => {
  const mode = input.mode ?? "worktree_patch"
  const configuredDecision = input.configuredDecision ?? "allow"
  const taintState: QSessionTaintState = input.taintState ?? "clean"
  const secretScrubbed = input.secretScrubbed ?? true
  const insideWorkspace = input.insideWorkspace ?? true

  const gate = evaluateQAuthorityDelegateGate({
    delegateConnected: input.delegateConnected,
    mode,
    configuredDecision,
    tainted: taintState === "tainted",
    secretScrubbed,
    insideWorkspace
  })

  if (gate.decision === "deny") {
    return {
      decision: "stay_local",
      trigger: "none",
      reason: gate.reason,
      authorityGateDecision: gate.decision,
      confidenceCascade: null
    }
  }

  const explicitUserTag = input.explicitUserTag ?? false
  const initialTokens = input.initialTokens ?? 0
  const consecutiveThinkCaps = input.consecutiveThinkCaps ?? 0
  const madeEdit = input.madeEdit ?? false
  const unchangedFailCycles = input.unchangedFailCycles ?? 0

  const preTurn = explicitUserTag || initialTokens > 200_000
  const stall = (consecutiveThinkCaps >= 2 && !madeEdit) || unchangedFailCycles >= 3
  const twoGateDecision = evaluateTwoGateEscalation({
    delegateConnected: input.delegateConnected,
    explicitUserTag,
    initialTokens,
    consecutiveThinkCaps,
    madeEdit,
    unchangedFailCycles,
    taintState
  })

  if (twoGateDecision !== "stay_local") {
    const decision: QEscalationDecision = gate.decision === "allow" ? "allow" : "ask_taint"
    return {
      decision,
      trigger: preTurn ? "pre_turn" : stall ? "progress_stall" : "pre_turn",
      reason: preTurn ? "two_gate_pre_turn_escalation" : "two_gate_progress_stall_escalation",
      authorityGateDecision: gate.decision,
      confidenceCascade: null
    }
  }

  if (input.localConfidenceProb !== undefined) {
    let calibratedProbForLoss = input.localConfidenceProb
    if (input.calibration) {
      const probeCal = applyCalibrationMap(input.calibration.map, {
        modelIdentity: input.calibration.modelIdentity,
        questionSetDigest: input.calibration.questionSetDigest,
        rawProbability: input.localConfidenceProb,
        ...(input.calibration.minSamples !== undefined
          ? { minSamples: input.calibration.minSamples }
          : {})
      })
      if (probeCal.ok) {
        calibratedProbForLoss = probeCal.calibratedProbability
      }
    }

    const expectedLossLocal =
      input.expectedLossLocal ??
      (input.localLossSpec
        ? computeExpectedTotalCostLossUnits({
            computeCents: input.localLossSpec.computeCents,
            lambdaTimeBps: input.localLossSpec.lambdaTimeBps,
            tAgentSec: input.localLossSpec.tAgentSec,
            passBps:
              input.localLossSpec.passBps ??
              Math.round(Math.max(0, Math.min(1, calibratedProbForLoss)) * 10_000),
            fallbackCents: input.localLossSpec.fallbackCents
          })
        : -1)

    const expectedLossCloud =
      input.expectedLossCloud ??
      (input.cloudLossSpec ? computeExpectedTotalCostLossUnits(input.cloudLossSpec) : -1)

    const cascade = evaluateQAuthorityConfidenceCascade({
      delegateConnected: input.delegateConnected,
      mode,
      configuredDecision,
      taintState,
      secretScrubbed,
      insideWorkspace,
      localConfidenceProb: input.localConfidenceProb,
      calibration: input.calibration,
      decisionOverrides: input.decisionOverrides,
      expectedLossLocal,
      expectedLossCloud
    })

    if (cascade.decision !== "stay_local") {
      return {
        decision: cascade.decision,
        trigger: "confidence_cascade",
        reason: cascade.reason,
        authorityGateDecision: gate.decision,
        confidenceCascade: cascade
      }
    }

    return {
      decision: "stay_local",
      trigger: "none",
      reason: cascade.reason,
      authorityGateDecision: gate.decision,
      confidenceCascade: cascade
    }
  }

  return {
    decision: "stay_local",
    trigger: "none",
    reason: "stay_local_default",
    authorityGateDecision: gate.decision,
    confidenceCascade: null
  }
}
