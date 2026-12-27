/**
 * Layer 2 — Deterministic Delegation Router & Guardrail Enforcer (Psionic Code v0.3+).
 *
 * Strictly imported via `#capabilities/delegates` (`delegates.live.ts`) so v0.2
 * `local-psionic` builds dead-code-eliminate 100% of this module (0 bytes).
 *
 * Resolves every `agent(...)` request into an ordered candidate harness chain,
 * enforcing:
 *   - Enterprise managed policy ceilings (`disallowedHarnesses`, `allowPaidCredits`, caps)
 *   - Sensitive-data / PII egress blocking (`detectSecretsOrPii`)
 *   - `allowPaidCredits` and `allowExternalHarness` hard opt-in gates
 *   - Per-session and per-subagent USD credit spend ceilings
 *   - Paid escalation confirmation cadence (`never` | `first-in-session` | `always`)
 *   - Non-silent fallback chain walking when a preferred harness is unavailable or exhausted
 */
import * as Effect from "effect/Effect"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import { detectSecretsOrPii } from "../systemone/router.ts"
import type { DelegationManagedCeiling, DelegationPolicy } from "./delegationPolicy.ts"
import {
  normalizeToolApprovalDecision,
  type AgentPermissionMode,
  type StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import { isSupportedLocalModel } from "../chat/provider.ts"
import {
  isExternalSubagentHarness,
  isPaidSubagentBilling,
  normalizeHarnessTargetAlias,
  type SubagentBillingSource,
  type SubagentHarnessAvailability,
  type SubagentHarnessId,
  type SubagentHarnessTarget,
  type SubagentTaskTier
} from "../chat/subagentHarnesses.ts"

export interface DelegationRouteRequest {
  readonly description: string
  readonly prompt: string
  readonly evidenceBriefing?: string | undefined
  readonly requestedHarness?: string | undefined
  readonly requestedModel?: string | undefined
  readonly requestedEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly tier?: SubagentTaskTier | undefined
  readonly customProfile?: CustomAgentProfile | undefined
}

export interface DelegationRouteContext {
  readonly policy: DelegationPolicy
  readonly managedCeiling?: DelegationManagedCeiling | undefined
  readonly availabilities: ReadonlyArray<SubagentHarnessAvailability>
  readonly sessionSpentUsd: number
  readonly hasConfirmedPaidInSession: boolean
  readonly permissionMode: AgentPermissionMode
  readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
}

export interface DelegationRouteCandidateOutcome {
  readonly target: SubagentHarnessTarget
  readonly billingSource: SubagentBillingSource
  readonly skippedReason?: string | undefined
}

export interface DelegationRouteResult {
  readonly ok: true
  readonly selected: SubagentHarnessTarget
  readonly billingSource: SubagentBillingSource
  readonly availability: SubagentHarnessAvailability
  readonly effectiveMaxSpendUsd?: number | undefined
  readonly paidConfirmedNow: boolean
  readonly fallbackNotice?: string | undefined
  readonly sensitiveDataBlockedExternal: boolean
  readonly matchedSecretKinds: ReadonlyArray<string>
  readonly evaluations: ReadonlyArray<DelegationRouteCandidateOutcome>
}

export interface DelegationRouteFailure {
  readonly ok: false
  readonly error: string
  readonly sensitiveDataBlockedExternal: boolean
  readonly matchedSecretKinds: ReadonlyArray<string>
  readonly evaluations: ReadonlyArray<DelegationRouteCandidateOutcome>
}

export type DelegationRouteOutcome = DelegationRouteResult | DelegationRouteFailure

const CLOUD_MODEL_ALIASES = new Set([
  "neon",
  "carbon",
  "gemini-4-neon",
  "gemini-neon",
  "gemini-4-carbon",
  "gemini-carbon",
  "google/gemini-4-neon",
  "google/gemini-4-carbon",
  "openagents/neon",
  "openagents/carbon",
  "openagents/pq4a"
])

const LOCAL_MODEL_PREFIXES = ["local/", "psionic/"]

function isKnownCloudOrNeonModel(model: string | undefined): boolean {
  if (!model) return false
  const lower = model.trim().toLowerCase()
  return (
    CLOUD_MODEL_ALIASES.has(lower) || lower.startsWith("google/") || lower.startsWith("openagents/")
  )
}

function isKnownLocalModel(model: string | undefined): boolean {
  if (!model) return false
  const lower = model.trim().toLowerCase()
  return (
    lower === "pq4a" ||
    isSupportedLocalModel(lower) ||
    LOCAL_MODEL_PREFIXES.some((p) => lower.startsWith(p))
  )
}

function findAvailability(
  availabilities: ReadonlyArray<SubagentHarnessAvailability>,
  harness: SubagentHarnessId
): SubagentHarnessAvailability | undefined {
  const key = harness.trim().toLowerCase()
  return availabilities.find((a) => a.harness.trim().toLowerCase() === key)
}

function billingRank(
  order: ReadonlyArray<SubagentBillingSource>,
  source: SubagentBillingSource
): number {
  const idx = order.indexOf(source)
  return idx >= 0 ? idx : order.length + 1
}

function inferHarnessesForModel(
  model: string,
  policy: DelegationPolicy,
  availabilities: ReadonlyArray<SubagentHarnessAvailability>,
  effort: ReasoningEffortProfile | undefined
): ReadonlyArray<SubagentHarnessTarget> {
  if (isKnownLocalModel(model)) {
    return [{ harness: "psionic-local", model, ...(effort ? { effort } : {}) }]
  }
  if (isKnownCloudOrNeonModel(model)) {
    // Rank Neon-capable harnesses according to user's preferredBillingOrder & escalateHarness.
    const candidates: Array<{
      readonly target: SubagentHarnessTarget
      readonly billing: SubagentBillingSource
      readonly escalateBoost: number
    }> = []
    const escalateHarness = policy.defaults.escalateHarness.harness.trim().toLowerCase()
    const cloudAvail = findAvailability(availabilities, "psionic-cloud")
    const agyAvail = findAvailability(availabilities, "antigravity-acp")

    if (cloudAvail) {
      candidates.push({
        target: { harness: "psionic-cloud", model, ...(effort ? { effort } : {}) },
        billing: cloudAvail.billingSource,
        escalateBoost: escalateHarness === "psionic-cloud" ? 0 : 1
      })
    }
    if (agyAvail && !model.trim().toLowerCase().startsWith("openagents/")) {
      candidates.push({
        target: { harness: "antigravity-acp", model, ...(effort ? { effort } : {}) },
        billing: agyAvail.billingSource,
        escalateBoost: escalateHarness === "antigravity-acp" ? 0 : 1
      })
    }
    candidates.sort((a, b) => {
      const rankDiff =
        billingRank(policy.guardrails.preferredBillingOrder, a.billing) -
        billingRank(policy.guardrails.preferredBillingOrder, b.billing)
      if (rankDiff !== 0) return rankDiff
      return a.escalateBoost - b.escalateBoost
    })
    return candidates.map((c) => c.target)
  }
  return [
    {
      harness: policy.defaults.escalateHarness.harness,
      model,
      ...(effort ? { effort } : {})
    }
  ]
}

export function buildCandidateHarnessChain(
  request: DelegationRouteRequest,
  policy: DelegationPolicy,
  availabilities: ReadonlyArray<SubagentHarnessAvailability>
): ReadonlyArray<SubagentHarnessTarget> {
  const effort =
    request.requestedEffort && request.requestedEffort !== "inherit"
      ? request.requestedEffort
      : undefined
  const out: Array<SubagentHarnessTarget> = []
  const seen = new Set<string>()
  const pushUnique = (target: SubagentHarnessTarget): void => {
    const normalizedHarness = normalizeHarnessTargetAlias(target.harness)
    const key = `${normalizedHarness.toLowerCase()}::${(target.model ?? "").trim().toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      ...target,
      harness: normalizedHarness
    })
  }

  const explicitHarness = request.requestedHarness?.trim()
  const explicitModel = request.requestedModel?.trim()
  const profileHarness = request.customProfile?.harness?.trim()
  const profileModel = request.customProfile?.model?.trim()

  if (explicitHarness && explicitHarness.toLowerCase() !== "auto") {
    pushUnique({
      harness: normalizeHarnessTargetAlias(explicitHarness),
      ...(explicitModel && explicitModel.toLowerCase() !== "inherit"
        ? { model: explicitModel }
        : profileModel
          ? { model: profileModel }
          : {}),
      ...(effort ? { effort } : {})
    })
  } else if (explicitModel && explicitModel.toLowerCase() !== "inherit") {
    for (const inferred of inferHarnessesForModel(explicitModel, policy, availabilities, effort)) {
      pushUnique(inferred)
    }
  } else if (profileHarness && profileHarness.toLowerCase() !== "auto") {
    pushUnique({
      harness: normalizeHarnessTargetAlias(profileHarness),
      ...(profileModel ? { model: profileModel } : {}),
      ...(effort ? { effort } : {})
    })
  } else if (profileModel && profileModel.toLowerCase() !== "inherit") {
    for (const inferred of inferHarnessesForModel(profileModel, policy, availabilities, effort)) {
      pushUnique(inferred)
    }
  } else {
    const tier: SubagentTaskTier = request.tier ?? "standard"
    const primary =
      tier === "easy"
        ? policy.defaults.easyHarness
        : tier === "escalate"
          ? policy.defaults.escalateHarness
          : (policy.defaults.standardHarness ?? policy.defaults.easyHarness)
    pushUnique({
      ...primary,
      ...(effort ? { effort } : {})
    })
  }

  for (const fallback of policy.defaults.fallbackChain) {
    pushUnique({
      ...fallback,
      ...(effort && !fallback.effort ? { effort } : {})
    })
  }

  // Always keep psionic-local as a final local-safe fallback if it wasn't already listed.
  pushUnique({ harness: "psionic-local", model: "inherit" })

  return out
}

export function resolveDelegationRoute(
  request: DelegationRouteRequest,
  context: DelegationRouteContext
): Effect.Effect<DelegationRouteOutcome> {
  return Effect.gen(function* () {
    const { policy, managedCeiling, availabilities } = context
    const disallowed = new Set(
      (managedCeiling?.disallowedHarnesses ?? []).map((h) => h.trim().toLowerCase())
    )

    const sensitiveScanText = [request.prompt, request.evidenceBriefing ?? ""].join("\n")
    const matchedSecretKinds = policy.guardrails.blockEscalationOnSensitiveData
      ? detectSecretsOrPii(sensitiveScanText)
      : []
    const sensitiveBlocked = matchedSecretKinds.length > 0

    const candidates = buildCandidateHarnessChain(request, policy, availabilities)
    const evaluations: Array<DelegationRouteCandidateOutcome> = []
    let skippedPrimaryReason: string | undefined
    let skippedPrimaryHarness: string | undefined

    const recordSkip = (
      target: SubagentHarnessTarget,
      billingSource: SubagentBillingSource,
      reason: string
    ): void => {
      if (evaluations.length === 0) {
        skippedPrimaryReason = reason
        skippedPrimaryHarness = target.harness
      }
      evaluations.push({ target, billingSource, skippedReason: reason })
    }

    const effectiveSubagentCap = (() => {
      const policyCap = policy.guardrails.maxSubagentSpendUsd
      const profileCap = request.customProfile?.maxSpendUsd
      const ceilingCap = managedCeiling?.maxSubagentSpendUsdCeiling
      const vals = [policyCap, profileCap, ceilingCap].filter(
        (v): v is number => typeof v === "number" && Number.isFinite(v)
      )
      return vals.length > 0 ? Math.min(...vals) : undefined
    })()

    const effectiveSessionCap = (() => {
      const vals = [
        policy.guardrails.maxSessionSpendUsd,
        managedCeiling?.maxSessionSpendUsdCeiling
      ].filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      return vals.length > 0 ? Math.min(...vals) : undefined
    })()

    const explicitNonAutoHarness =
      request.requestedHarness && request.requestedHarness.trim().toLowerCase() !== "auto"
        ? normalizeHarnessTargetAlias(request.requestedHarness).toLowerCase()
        : undefined

    for (const candidate of candidates) {
      const harnessKey = candidate.harness.trim().toLowerCase()
      const availability = findAvailability(availabilities, candidate.harness)
      const billingSource: SubagentBillingSource =
        availability?.billingSource ??
        (harnessKey === "psionic-local"
          ? "local-free"
          : harnessKey === "psionic-cloud"
            ? "openagents-credits"
            : "antigravity-quota")

      if (disallowed.has(harnessKey)) {
        recordSkip(
          candidate,
          billingSource,
          `Harness '${candidate.harness}' is disallowed by managed enterprise policy.`
        )
        continue
      }

      const isNonLocal = harnessKey !== "psionic-local"
      if (isNonLocal && sensitiveBlocked) {
        recordSkip(
          candidate,
          billingSource,
          `Blocked non-local escalation due to detected sensitive data (${matchedSecretKinds.join(", ")}).`
        )
        continue
      }

      if (isExternalSubagentHarness(candidate.harness)) {
        if (
          managedCeiling?.allowExternalHarness === false ||
          !policy.guardrails.allowExternalHarness
        ) {
          recordSkip(
            candidate,
            billingSource,
            `External harness '${candidate.harness}' is disabled by delegation guardrails (allowExternalHarness=false).`
          )
          continue
        }
      }

      const isPaid = isPaidSubagentBilling(billingSource)
      if (isPaid) {
        if (managedCeiling?.allowPaidCredits === false || !policy.guardrails.allowPaidCredits) {
          recordSkip(
            candidate,
            billingSource,
            `Paid credit delegation on '${candidate.harness}' is disabled (allowPaidCredits=false).`
          )
          continue
        }
        if (
          effectiveSessionCap !== undefined &&
          context.sessionSpentUsd >= effectiveSessionCap - 0.0001
        ) {
          recordSkip(
            candidate,
            billingSource,
            `Session USD credit cap reached ($${context.sessionSpentUsd.toFixed(2)} / $${effectiveSessionCap.toFixed(2)}).`
          )
          continue
        }
      }

      if (!availability) {
        recordSkip(
          candidate,
          billingSource,
          `Harness '${candidate.harness}' is not registered in this build.`
        )
        continue
      }

      if (!availability.ready) {
        recordSkip(
          candidate,
          billingSource,
          availability.unavailableReason ??
            `Harness '${candidate.harness}' is not ready (${availability.statusSummary}).`
        )
        continue
      }

      if (
        isPaid &&
        availability.creditsRemainingUsd !== undefined &&
        availability.creditsRemainingUsd <= 0
      ) {
        recordSkip(
          candidate,
          billingSource,
          `OpenAgents USD credit balance is $0.00. Add credits at https://openagents.com/settings/billing.`
        )
        continue
      }

      // Paid escalation confirmation gate
      let paidConfirmedNow = false
      if (isPaid && context.permissionMode !== "bypassPermissions") {
        const mode = policy.guardrails.confirmBeforePaidEscalation
        const needsConfirm =
          mode === "always" || (mode === "first-in-session" && !context.hasConfirmedPaidInSession)
        if (needsConfirm) {
          if (!context.onApprovalRequest) {
            recordSkip(
              candidate,
              billingSource,
              `Paid escalation on '${candidate.harness}' requires interactive user confirmation (confirmBeforePaidEscalation=${mode}).`
            )
            continue
          }
          const balStr =
            availability.creditsRemainingUsd !== undefined
              ? `$${availability.creditsRemainingUsd.toFixed(2)} credits remaining`
              : availability.statusSummary
          const capStr =
            effectiveSessionCap !== undefined
              ? `session cap $${context.sessionSpentUsd.toFixed(2)}/$${effectiveSessionCap.toFixed(2)}`
              : "no session cap"
          const rawDecision = yield* Effect.promise(() =>
            context.onApprovalRequest!({
              toolName: "agent",
              summary: `Escalate subagent to ${candidate.harness} (${candidate.model ?? "default"}) using OpenAgents USD credits`,
              rawArgs: JSON.stringify({
                harness: candidate.harness,
                model: candidate.model,
                effort: candidate.effort,
                description: request.description
              }),
              reason: `Task: ${request.description}\nBilling: ${balStr} (${capStr})`
            })
          )
          const normalized = normalizeToolApprovalDecision(rawDecision)
          if (normalized.kind === "deny") {
            recordSkip(
              candidate,
              billingSource,
              normalized.feedback?.trim() ||
                `User declined paid escalation to '${candidate.harness}'.`
            )
            continue
          }
          paidConfirmedNow = true
        }
      }

      // Selected!
      evaluations.push({ target: candidate, billingSource })
      const fallbackNotice =
        skippedPrimaryHarness && skippedPrimaryReason
          ? `${skippedPrimaryHarness} unavailable (${skippedPrimaryReason}) -> falling back to ${candidate.harness}${candidate.model ? ` (${candidate.model})` : ""}`
          : undefined

      // If caller explicitly forced a specific harness and it was skipped, surface why clearly
      // while still allowing fallback unless the explicit harness failed solely due to policy denial
      // and we want the notice to be visible.
      if (
        explicitNonAutoHarness &&
        harnessKey !== explicitNonAutoHarness &&
        evaluations.length > 1
      ) {
        return {
          ok: true,
          selected: candidate,
          billingSource,
          availability,
          effectiveMaxSpendUsd: effectiveSubagentCap,
          paidConfirmedNow,
          fallbackNotice:
            fallbackNotice ??
            `Requested harness '${explicitNonAutoHarness}' fell back to '${candidate.harness}'.`,
          sensitiveDataBlockedExternal: sensitiveBlocked,
          matchedSecretKinds,
          evaluations
        }
      }

      return {
        ok: true,
        selected: candidate,
        billingSource,
        availability,
        effectiveMaxSpendUsd: effectiveSubagentCap,
        paidConfirmedNow,
        ...(fallbackNotice ? { fallbackNotice } : {}),
        sensitiveDataBlockedExternal: sensitiveBlocked,
        matchedSecretKinds,
        evaluations
      }
    }

    const detail = evaluations
      .map((e) => `- ${e.target.harness}: ${e.skippedReason ?? "unavailable"}`)
      .join("\n")

    return {
      ok: false,
      error: `No eligible subagent harness could satisfy this delegation request:\n${detail}`,
      sensitiveDataBlockedExternal: sensitiveBlocked,
      matchedSecretKinds,
      evaluations
    }
  })
}
