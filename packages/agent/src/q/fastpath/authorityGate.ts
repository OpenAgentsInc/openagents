// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path #authority parity gate, #14447/#14448)
/**
 * TypeScript 1:1 parity mirror of `#authority runtime/agent/q_fastpath.coax`.
 *
 * Every branch, boundary, constant, and verdict matches `q_fastpath.coax`
 * (`87` mutants, `0` survivors) identically.
 */
import {
  Q_FASTPATH_DEMOTE_MAX_PCT,
  Q_FASTPATH_DEMOTE_MIN_HITS,
  Q_FASTPATH_LOOKUP_MAX_TIMEOUT_MS,
  Q_FASTPATH_R0_MAX_CHARS,
  Q_FASTPATH_R1_MAX_CHARS,
  Q_FASTPATH_R2_MIN_CONFIDENCE_BPS,
  type QFastPathRuleMode,
  type QFastPathTier,
  type QFastPathVerdict
} from "@openagentsinc/shared/agent-q-fastpath.ts"

export const QFP_CONFIDENCE_MAX_BPS = 10_000

export interface FastPathAdmitInput {
  readonly tier: QFastPathTier
  readonly ruleMode: QFastPathRuleMode
  readonly lookupMutates: boolean
  readonly executesArbitraryShell: boolean
  readonly lookupOutsideWorkspace: boolean
  readonly evalOrTbenchProfile: boolean
  readonly userBypassRequested: boolean
  readonly hasAttachments: boolean
  readonly hasCodeOrPathSignal: boolean
  readonly hasActionVerbVeto: boolean
  readonly hasActiveSubgoalContinuationRisk: boolean
  readonly promptChars: number
  readonly ruleMaxChars: number
  readonly confidenceBps: number
  readonly ruleMinConfidenceBps: number
  readonly sessionTainted: boolean
  readonly ruleAllowsTainted: boolean
}

export const admitFastPath = (input: FastPathAdmitInput): QFastPathVerdict => {
  // 1. Structural rule safety (fail-closed DENY_UNSAFE)
  if (input.lookupMutates || input.executesArbitraryShell || input.lookupOutsideWorkspace) {
    return "deny_unsafe"
  }
  if (
    input.tier !== "reflex_canned" &&
    input.tier !== "lookup_template" &&
    input.tier !== "micro_classified"
  ) {
    return "deny_unsafe"
  }
  if (input.ruleMode === "disabled") {
    return "fallthrough"
  }
  if (input.ruleMode !== "shadow" && input.ruleMode !== "active") {
    return "deny_unsafe"
  }

  // 2. Benchmark / eval purity & explicit user escape hatch
  if (input.evalOrTbenchProfile || input.userBypassRequested) {
    return "fallthrough"
  }

  // 3. Compound-Prompt & substantive-work vetoes (FP-LAW-001)
  if (input.hasAttachments || input.hasCodeOrPathSignal || input.hasActionVerbVeto) {
    return "fallthrough"
  }
  if (input.hasActiveSubgoalContinuationRisk) {
    return "fallthrough"
  }

  // 4. Hard length ceilings per tier
  const tierCap =
    input.tier === "reflex_canned" ? Q_FASTPATH_R0_MAX_CHARS : Q_FASTPATH_R1_MAX_CHARS
  const effectiveCap =
    input.ruleMaxChars > 0 && input.ruleMaxChars < tierCap ? input.ruleMaxChars : tierCap
  if (input.promptChars <= 0 || input.promptChars > effectiveCap) {
    return "fallthrough"
  }

  // 5. Session taint guard
  if (input.sessionTainted && !input.ruleAllowsTainted) {
    return "fallthrough"
  }

  // 6. Confidence gate
  const minConf =
    input.tier === "micro_classified"
      ? Math.max(Q_FASTPATH_R2_MIN_CONFIDENCE_BPS, input.ruleMinConfidenceBps)
      : QFP_CONFIDENCE_MAX_BPS
  if (input.confidenceBps < minConf || input.confidenceBps > QFP_CONFIDENCE_MAX_BPS) {
    return "fallthrough"
  }

  if (input.ruleMode === "shadow") {
    return "shadow_log"
  }
  return "intercept"
}

export const clampLookupTimeoutMs = (requestedMs: number): number => {
  if (!Number.isFinite(requestedMs) || requestedMs <= 0) {
    return Q_FASTPATH_LOOKUP_MAX_TIMEOUT_MS
  }
  if (requestedMs > Q_FASTPATH_LOOKUP_MAX_TIMEOUT_MS) {
    return Q_FASTPATH_LOOKUP_MAX_TIMEOUT_MS
  }
  return Math.floor(requestedMs)
}

export const shouldAutoDemoteRule = (
  hits: number,
  overrides: number,
  isPinned: boolean
): boolean => {
  if (isPinned) return false
  if (hits < Q_FASTPATH_DEMOTE_MIN_HITS || overrides <= 0) return false
  return overrides * 100 > hits * Q_FASTPATH_DEMOTE_MAX_PCT
}
