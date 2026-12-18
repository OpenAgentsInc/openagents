/**
 * Layer 2 — Zero-Cloud-Latency Delegation Complexity Advisor (Psionic Code v0.3+ ONLY).
 *
 * Strictly behind `#capabilities/delegates` (`apps/psionic-code/src/delegates/`,
 * 0 bytes in v0.2 `local-psionic` builds).
 *
 * Produces a non-binding `recommendedTier: "easy" | "standard" | "escalate"` hint
 * injected into `<delegation_policy>` to assist local PQ4A in deciding when to
 * handle a subtask locally vs escalate to Neon (`psionic-cloud` / `antigravity-acp`).
 * Uses local `psionic-decision-serve` (`127.0.0.1:8094`) when available, with a
 * deterministic zero-LLM local heuristic fallback and zero cloud calls.
 */
import * as Effect from "effect/Effect"
import {
  isChoiceAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { detectSecretsOrPii } from "../systemone/router.ts"
import type { SubagentTaskTier } from "../chat/subagentHarnesses.ts"

export interface DelegationAdvisorInput {
  readonly prompt: string
  readonly priorLocalFailures?: number | undefined
  readonly touchedFileCount?: number | undefined
  readonly decisionEndpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

export interface DelegationAdvice {
  readonly recommendedTier: SubagentTaskTier
  readonly confidence: number
  readonly rationale: string
  readonly source: "heuristic" | "system-one"
  readonly sensitiveLocalOnly: boolean
  readonly matchedSecretKinds: ReadonlyArray<string>
}

const ESCALATE_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: "architecture/design", re: /\b(?:architect(?:ure)?|redesign|migration|distributed|protocol|state machine)\b/i },
  { label: "deep debugging/concurrency", re: /\b(?:race condition|deadlock|memory leak|heisenbug|root cause|flaky|bisect|segfault|corrupt)\b/i },
  { label: "cross-cutting refactor", re: /\b(?:across (?:all|multiple) (?:files|packages|modules)|repo-wide|end-to-end refactor|full rewrite)\b/i },
  { label: "security/cryptography", re: /\b(?:cryptograph|auth bypass|privilege escalation|vulnerability|threat model|sandbox escape)\b/i }
]

const EASY_PATTERNS: ReadonlyArray<RegExp> = [
  /^\s*(?:find|grep|search|list|show|read|what is|where is|rename|typo|format|lint)\b/i,
  /\b(?:one[- ]line|small tweak|quick check|single file|simple lookup)\b/i
]

export function adviseDelegationTierDeterministic(
  input: Pick<DelegationAdvisorInput, "prompt" | "priorLocalFailures" | "touchedFileCount">
): DelegationAdvice {
  const text = input.prompt.trim()
  const matchedSecretKinds = detectSecretsOrPii(text)
  if (matchedSecretKinds.length > 0) {
    return {
      recommendedTier: "easy",
      confidence: 1.0,
      rationale: `Sensitive data detected (${matchedSecretKinds.join(", ")}); confine strictly to local Psionic.`,
      source: "heuristic",
      sensitiveLocalOnly: true,
      matchedSecretKinds
    }
  }

  const failures = Math.max(0, input.priorLocalFailures ?? 0)
  if (failures >= 2) {
    return {
      recommendedTier: "escalate",
      confidence: 0.92,
      rationale: `Prior local attempts stalled (${failures} failures); escalate to frontier Neon harness.`,
      source: "heuristic",
      sensitiveLocalOnly: false,
      matchedSecretKinds: []
    }
  }

  const touched = Math.max(0, input.touchedFileCount ?? 0)
  const hitLabels: Array<string> = []
  for (const p of ESCALATE_PATTERNS) {
    if (p.re.test(text)) hitLabels.push(p.label)
  }

  if (hitLabels.length > 0 || touched >= 6 || text.length >= 1_200) {
    const reasons = [
      ...hitLabels,
      ...(touched >= 6 ? [`${touched}+ files`] : []),
      ...(text.length >= 1_200 ? ["long multi-part spec"] : [])
    ]
    return {
      recommendedTier: "escalate",
      confidence: hitLabels.length >= 2 || touched >= 8 ? 0.9 : 0.78,
      rationale: `Complex scope (${reasons.join(", ")}); escalation candidate.`,
      source: "heuristic",
      sensitiveLocalOnly: false,
      matchedSecretKinds: []
    }
  }

  if (text.length <= 240 && touched <= 1 && EASY_PATTERNS.some((re) => re.test(text))) {
    return {
      recommendedTier: "easy",
      confidence: 0.88,
      rationale: "Focused lookup or small single-file edit; ideal for local PQ4A.",
      source: "heuristic",
      sensitiveLocalOnly: false,
      matchedSecretKinds: []
    }
  }

  return {
    recommendedTier: "standard",
    confidence: 0.7,
    rationale: "Routine engineering task; start locally or follow user default.",
    source: "heuristic",
    sensitiveLocalOnly: false,
    matchedSecretKinds: []
  }
}

export function adviseDelegationTier(
  input: DelegationAdvisorInput
): Effect.Effect<DelegationAdvice> {
  return Effect.gen(function* () {
    const deterministic = adviseDelegationTierDeterministic(input)
    if (deterministic.sensitiveLocalOnly || !input.decisionEndpoint) {
      return deterministic
    }
    const res = yield* Effect.result(
      requestSystemOneDecision(
        input.decisionEndpoint,
        {
          state: {
            prompt: input.prompt.slice(0, 1_000),
            priorLocalFailures: input.priorLocalFailures ?? 0,
            estimatedFiles: input.touchedFileCount ?? 0
          },
          questions: {
            tier: {
              type: "choice",
              instructions: "Classify the delegation tier for this coding subtask.",
              criteria: {
                easy: "Simple lookup, single-file edit, or formatting suitable for local PQ4A.",
                standard: "Routine engineering task.",
                escalate: "Complex multi-file architecture, deep debugging, or stalled local attempts."
              }
            }
          }
        },
        {
          timeoutMs: Math.min(2_000, Math.max(200, input.timeoutMs ?? 1_200)),
          layout: "state_sees_no_questions"
        }
      )
    )
    if (res._tag === "Failure") {
      return deterministic
    }
    const ans = res.success.answers["tier"]
    if (ans && isChoiceAnswer(ans)) {
      const choice = ans.choice
      if (choice === "easy" || choice === "standard" || choice === "escalate") {
        return {
          recommendedTier: choice,
          confidence: Math.max(0.5, Math.min(1, ans.confidence ?? 0.75)),
          rationale: `System One Decision-8B classified task as '${choice}'.`,
          source: "system-one",
          sensitiveLocalOnly: false,
          matchedSecretKinds: []
        }
      }
    }
    return deterministic
  })
}

export function formatDelegationAdvisorHint(advice: DelegationAdvice): string {
  return `recommended_tier=${advice.recommendedTier} (${advice.source}, conf=${advice.confidence.toFixed(2)}) — ${advice.rationale}`
}
