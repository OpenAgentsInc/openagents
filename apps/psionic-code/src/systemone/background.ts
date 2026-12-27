/**
 * Layer 2 — System One Shared-Evidence Background Workers (SO-07).
 *
 * Reuses the parent turn's cached `TurnBriefingResult` and workspace diff without burning
 * duplicate discovery turns:
 * 1. `runBackgroundDiffRiskReview` — packed Nemotron diff-risk audit (`regression_risk`
 *    score 0..3, `security_risk` noul, `needs_tests` noul).
 * 2. `harvestGotchaCandidate` — extracts concise reusable gotcha rules from resolved
 *    failures/repairs for `.openagents/gotchas.md`.
 * 3. `runBackgroundRsiAutopsy` — classifies RSI shift failures into `F1..F8` reusing
 *    `classifyRsiFailureDecision`.
 */
import crypto from "node:crypto"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  isNoulAnswer,
  isScoreAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  classifyRsiFailureDecision,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings,
  type RsiClassificationDecision
} from "../chat/decisionGate.ts"
import type { TurnBriefingResult } from "./turnBriefing.ts"

export interface DiffRiskReviewResult {
  readonly regressionRiskScore: number
  readonly securityRiskProb: number
  readonly needsTestsProb: number
  readonly flagged: boolean
  readonly summary: string
  readonly fallback: boolean
  readonly latencyMs: number
  readonly receipt: DecisionAuditReceipt
}

export interface HarvestedGotchaCandidate {
  readonly title: string
  readonly rule: string
  readonly targetFiles: ReadonlyArray<string>
  readonly markdownEntry: string
}

export const runBackgroundDiffRiskReview = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly diffText: string
    readonly changedFiles: ReadonlyArray<string>
    readonly briefing?: TurnBriefingResult | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<DiffRiskReviewResult> =>
  Effect.gen(function* () {
    const fallbackEval = (): DiffRiskReviewResult => {
      const touchesAuth = input.changedFiles.some((f) =>
        /(?:auth|secret|token|security|pay|wallet|policy)/i.test(f)
      )
      const touchesTests = input.changedFiles.some((f) => /(?:test|spec)/i.test(f))
      const regressionRiskScore = input.diffText.length > 2_000 ? 1.8 : 0.7
      const securityRiskProb = touchesAuth ? 0.72 : 0.12
      const needsTestsProb = !touchesTests && input.changedFiles.length > 0 ? 0.75 : 0.15
      const flagged = regressionRiskScore >= 2.0 || securityRiskProb >= 0.65
      const summary = `Diff risk review (fallback): regression=${regressionRiskScore.toFixed(2)}/3, security=${securityRiskProb.toFixed(2)}, needsTests=${needsTestsProb.toFixed(2)}.`
      const receipt: DecisionAuditReceipt = {
        id: `dec_${crypto.randomBytes(4).toString("hex")}`,
        kind: "monitor_signal",
        model: "heuristic-fallback",
        layout: "state_sees_no_questions",
        latencyMs: 0,
        fallback: true,
        verdict: flagged ? "diff_flagged" : "diff_ok",
        probabilities: {
          regression_risk: regressionRiskScore,
          security_risk: securityRiskProb,
          needs_tests: needsTestsProb
        },
        timestamp: new Date().toISOString()
      }
      store?.record(receipt)
      return {
        regressionRiskScore,
        securityRiskProb,
        needsTestsProb,
        flagged,
        summary,
        fallback: true,
        latencyMs: 0,
        receipt
      }
    }

    if (!settings.enabled || !endpoint || input.diffText.trim().length === 0) {
      return fallbackEval()
    }

    const started = Date.now()
    const resOpt = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          changed_files: input.changedFiles,
          cached_briefing: (input.briefing?.briefingBlock ?? "").slice(0, 1_200),
          diff: input.diffText.slice(0, 3_200)
        },
        questions: {
          regression_risk: {
            type: "score",
            instructions: "Rate the regression risk of this diff.",
            criteria: [
              "0: Trivial docs/comment edit.",
              "1: Small localized change with low blast radius.",
              "2: Behavioral change affecting shared logic.",
              "3: High-risk concurrency, schema, or security-critical change."
            ]
          },
          security_risk: {
            type: "noul",
            instructions: "Does this diff introduce a security, auth, or secret-handling risk?"
          },
          needs_tests: {
            type: "noul",
            instructions: "Does this diff modify behavior without corresponding test coverage?"
          }
        }
      },
      { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt)) {
      return fallbackEval()
    }

    const res = resOpt.value
    const latencyMs = res.latency_ms ?? Date.now() - started
    const regressionRiskScore = isScoreAnswer(res.answers.regression_risk)
      ? res.answers.regression_risk.score
      : 1.0
    const securityRiskProb = isNoulAnswer(res.answers.security_risk)
      ? res.answers.security_risk.noul
      : 0
    const needsTestsProb = isNoulAnswer(res.answers.needs_tests)
      ? res.answers.needs_tests.noul
      : 0
    const flagged = regressionRiskScore >= 2.0 || securityRiskProb >= 0.65
    const summary = `Diff risk review: regression=${regressionRiskScore.toFixed(2)}/3, security=${securityRiskProb.toFixed(2)}, needsTests=${needsTestsProb.toFixed(2)}.`
    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "monitor_signal",
      model: res.model ?? endpoint.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback: false,
      verdict: flagged ? "diff_flagged" : "diff_ok",
      probabilities: {
        regression_risk: regressionRiskScore,
        security_risk: securityRiskProb,
        needs_tests: needsTestsProb
      },
      timestamp: new Date().toISOString()
    }
    store?.record(receipt)
    return {
      regressionRiskScore,
      securityRiskProb,
      needsTestsProb,
      flagged,
      summary,
      fallback: false,
      latencyMs,
      receipt
    }
  })

const LOW_SIGNAL_GOTCHA_FAILURE_RE =
  /(?:non-fast-forward|updates were rejected|failed to push some refs|fetch first|<<\s*['"]?EOF|\bcat\s*>\s*\S+|\bmkdir\s+-p\b[^\n]*&&[^\n]*\bcat\s*>|\bgit\s+(?:push|pull|fetch|rebase)\b[^:\n]*exit\s+1\b)/i

/**
 * Filter out transient git push/rebase rejections and raw heredoc file-dump commands
 * so background gotcha harvesting never poisons persistent project memory (#15104).
 */
export function shouldHarvestGotchaCandidate(input: {
  readonly failureSummary: string
  readonly fixSummary: string
}): boolean {
  const cleanFail = input.failureSummary.replace(/\s+/g, " ").trim()
  const cleanFix = input.fixSummary.replace(/\s+/g, " ").trim()
  if (cleanFail.length < 8 || cleanFix.length < 8) return false
  if (LOW_SIGNAL_GOTCHA_FAILURE_RE.test(cleanFail)) return false
  // Skip generic long compound bash scripts ending in bare `exit 1` with no diagnostic detail
  if (/^bash\([^)]*&&[^)]*\):\s*exit\s+1\b/i.test(cleanFail) && cleanFail.length > 55) {
    return false
  }
  return true
}

/**
 * Deterministically harvest a concise gotcha entry from a resolved failure/repair
 * so future sessions can pin it via `.openagents/gotchas.md`.
 */
export function harvestGotchaCandidate(input: {
  readonly failureSummary: string
  readonly fixSummary: string
  readonly targetFiles: ReadonlyArray<string>
}): HarvestedGotchaCandidate {
  const cleanFail = input.failureSummary.replace(/\s+/g, " ").trim().slice(0, 140)
  const cleanFix = input.fixSummary
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180)
  const title = cleanFail.slice(0, 64)
  const filteredTargets = input.targetFiles.filter((f) => f.trim().length > 0)
  const filesTag =
    filteredTargets.length > 0 ? ` (${filteredTargets.slice(0, 3).join(", ")})` : ""
  const rule = `Avoid: ${cleanFail}. Fix: ${cleanFix}${filesTag}.`
  const markdownEntry = `- **${title}**: ${rule}`
  return {
    title,
    rule,
    targetFiles: filteredTargets,
    markdownEntry
  }
}

/**
 * Automatic background RSI shift autopsy reusing cached Turn-1 evidence briefing.
 */
export const runBackgroundRsiAutopsy = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly objective: string
    readonly benchmarkOutput: string
    readonly briefing?: TurnBriefingResult | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<RsiClassificationDecision> => {
  const combined = [
    `Objective: ${input.objective}`,
    `Benchmark output:\n${input.benchmarkOutput}`,
    ...(input.briefing?.briefingBlock
      ? [`[Cached Briefing]\n${input.briefing.briefingBlock.slice(0, 1_000)}`]
      : [])
  ].join("\n\n")
  return classifyRsiFailureDecision(endpoint, combined, settings, store)
}
