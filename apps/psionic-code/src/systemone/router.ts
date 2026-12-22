/**
 * Layer 2 — System One Per-Task Profiler & Security-Aware Executor/Effort Router (SO-05).
 *
 * Runs ONE packed `state_sees_no_questions` Nemotron-3.5-Decision-8B read to classify:
 * - `complexity`: trivial | routine | multi_file | architecture_or_debug
 * - `domain`: coding | research | ops | security | general
 * - `sensitivity`: public | internal | secrets_or_pii
 * - `secrets_or_pii` noul probability
 *
 * Enforces a FAIL-CLOSED zero-cloud-egress security wall: any prompt or attached snippet
 * matching deterministic secret/PII patterns OR classified `secrets_or_pii` is strictly
 * confined to a local Psionic endpoint (never routed to a cloud provider).
 *
 * Under `/mode auto`, selects executor + effort minimizing:
 *   effective_cost = usd_cost + lambda_time * est_seconds + fail_prob * recovery_usd
 */
import crypto from "node:crypto"
import {
  appendCapabilityShortlistToUserSuffix,
  buildCandidatesFromPluginSnapshots,
  CAPABILITY_SHORTLIST_MAX_TOKENS,
  CAPABILITY_SHORTLIST_P95_BUDGET_MS,
  CapabilityShortlistIndex,
  DEFAULT_SHORTLIST_RESTRAINT_THRESHOLD,
  formatCapabilityShortlistBlock,
  type CapabilityCatalogCandidate,
  type CapabilityShortlistScoreOutput,
  type RankedCapabilityCandidate
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import type { NipEvalReceiptV2, ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
  isChoiceAnswer,
  isNoulAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  isAutoLocalShortlistEnabled,
  resolveLocalShortlistDecisionEndpoint,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "../chat/decisionGate.ts"
import {
  optionToEndpoint,
  type AvailableModelOption,
  type ChatEndpoint,
  type ExecutionMode,
  type ReasoningEffortProfile
} from "../chat/provider.ts"

export const TaskComplexity = Schema.Literals([
  "trivial",
  "routine",
  "multi_file",
  "architecture_or_debug"
])
export type TaskComplexity = typeof TaskComplexity.Type

export const TaskDomain = Schema.Literals([
  "coding",
  "research",
  "ops",
  "security",
  "general"
])
export type TaskDomain = typeof TaskDomain.Type

export const TaskSensitivity = Schema.Literals([
  "public",
  "internal",
  "secrets_or_pii"
])
export type TaskSensitivity = typeof TaskSensitivity.Type

export const ExecutorTier = Schema.Literals([
  "local_fast",
  "local_deep",
  "cloud_standard",
  "cloud_frontier"
])
export type ExecutorTier = typeof ExecutorTier.Type

export interface TaskProfile {
  readonly complexity: TaskComplexity
  readonly domain: TaskDomain
  readonly sensitivity: TaskSensitivity
  readonly secretsProb: number
  readonly deterministicSecretHit: boolean
  readonly matchedSecretKinds: ReadonlyArray<string>
  readonly fallback: boolean
  readonly latencyMs: number
}

export interface TaskRouteDecision {
  readonly profile: TaskProfile
  readonly selectedEndpoint: ChatEndpoint
  readonly selectedTier: ExecutorTier
  readonly recommendedEffort: ReasoningEffortProfile
  readonly localOnlyWall: boolean
  readonly blockedCloudEgress: boolean
  readonly effectiveCostUsd: number
  readonly reason: string
  readonly receipt: DecisionAuditReceipt
}

const SECRET_DETECTORS: ReadonlyArray<{ readonly kind: string; readonly pattern: RegExp }> = [
  { kind: "private_key_pem", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { kind: "openai_key", pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  { kind: "anthropic_key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  {
    kind: "github_token",
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/
  },
  { kind: "aws_access_key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "slack_token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/ },
  { kind: "openagents_key", pattern: /\boa_(?:live|secret|key)_[A-Za-z0-9_-]{16,}\b/ },
  {
    kind: "env_secret_assignment",
    pattern: /\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|DATABASE_URL|DB_PASSWORD)\s*=\s*['"]?[A-Za-z0-9_:/@.+=-]{12,}/
  },
  { kind: "ssn_pii", pattern: /\b\d{3}-\d{2}-\d{4}\b/ }
]

export function detectSecretsOrPii(text: string): ReadonlyArray<string> {
  const hits: Array<string> = []
  for (const detector of SECRET_DETECTORS) {
    if (detector.pattern.test(text)) {
      hits.push(detector.kind)
    }
  }
  return hits
}

export function isLocalEndpoint(endpoint: {
  readonly provider: string
  readonly baseUrl: string
}): boolean {
  const providerLow = endpoint.provider.trim().toLowerCase()
  if (
    providerLow === "openagents" ||
    providerLow === "anthropic" ||
    providerLow === "openai" ||
    providerLow === "openrouter" ||
    providerLow === "fireworks"
  ) {
    return false
  }
  if (providerLow.startsWith("psionic-") || providerLow === "local") return true
  try {
    const parsed = new URL(endpoint.baseUrl)
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1"
    )
  } catch {
    return false
  }
}

function heuristicTaskProfile(userPrompt: string, secretHits: ReadonlyArray<string>): TaskProfile {
  const lower = userPrompt.toLowerCase()
  const len = userPrompt.trim().length
  const complexity: TaskComplexity =
    len < 40 && !/\b(refactor|architect|debug|race|deadlock|migrate|benchmark)\b/.test(lower)
      ? "trivial"
      : /\b(architect|redesign|deadlock|race condition|memory leak|across all|multi-file|migrate)\b/.test(
            lower
          )
        ? "architecture_or_debug"
        : /\b(implement|add|fix|refactor|tests|endpoint|schema)\b/.test(lower)
          ? "multi_file"
          : "routine"

  const domain: TaskDomain = /\b(secret|key|auth|token|cve|security|xss|injection|pii)\b/.test(lower)
    ? "security"
    : /\b(deploy|docker|k8s|ci|shell|git|systemd|convex)\b/.test(lower)
      ? "ops"
      : /\b(research|paper|compare|explain|summarize|audit)\b/.test(lower)
        ? "research"
        : /\b(code|ts|tsx|coax|rust|python|bug|test|function|class|file)\b/.test(lower)
          ? "coding"
          : "general"

  const hasSecrets = secretHits.length > 0
  return {
    complexity,
    domain,
    sensitivity: hasSecrets ? "secrets_or_pii" : "internal",
    secretsProb: hasSecrets ? 0.99 : 0.05,
    deterministicSecretHit: hasSecrets,
    matchedSecretKinds: secretHits,
    fallback: true,
    latencyMs: 0
  }
}

/**
 * Profile a user task in a single packed `state_sees_no_questions` Nemotron read,
 * combined with deterministic fail-closed secret/PII detection.
 */
export const profileTaskDecision = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly userPrompt: string
    readonly attachedContext?: string | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS
): Effect.Effect<TaskProfile> =>
  Effect.gen(function* () {
    const combinedText = `${input.userPrompt}\n${input.attachedContext ?? ""}`
    const secretHits = detectSecretsOrPii(combinedText)

    if (!settings.enabled || !endpoint || (secretHits.length > 0 && endpoint.source !== "local")) {
      return heuristicTaskProfile(input.userPrompt, secretHits)
    }

    const started = Date.now()
    const response = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          user_request: input.userPrompt.slice(0, 1_500),
          attached_preview: (input.attachedContext ?? "").slice(0, 1_000),
          deterministic_secret_hits: secretHits
        },
        questions: {
          complexity: {
            type: "choice",
            instructions: "Classify the engineering complexity of this request.",
            criteria: {
              trivial: "Short greeting, simple lookup, or single-line question.",
              routine: "Single-file edit, straightforward explanation, or quick command.",
              multi_file: "Multi-file feature, test suite update, or structured refactor.",
              architecture_or_debug:
                "Deep debugging, concurrency/protocol design, or cross-repo architecture."
            }
          },
          domain: {
            type: "choice",
            instructions: "Classify the primary domain of this request.",
            criteria: {
              coding: "Source code implementation, testing, or refactoring.",
              research: "Codebase exploration, documentation, or design audit.",
              ops: "Build, deployment, git, or infrastructure operations.",
              security: "Auth, credentials, permissions, or vulnerability work.",
              general: "General conversation or non-specific request."
            }
          },
          sensitivity: {
            type: "choice",
            instructions: "Classify data sensitivity of the request and attached context.",
            criteria: {
              public: "Public documentation or open-source code with no sensitive data.",
              internal: "Ordinary internal workspace code without credentials or PII.",
              secrets_or_pii:
                "Contains raw API keys, private keys, passwords, tokens, customer PII, or confidential credentials."
            }
          },
          contains_secrets: {
            type: "noul",
            instructions:
              "Does this prompt or attached context contain raw secrets, credentials, private keys, or PII that must never leave the local machine?"
          }
        }
      },
      { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(response)) {
      return heuristicTaskProfile(input.userPrompt, secretHits)
    }

    const res = response.value
    const latencyMs = res.latency_ms ?? Date.now() - started

    const compRaw = isChoiceAnswer(res.answers.complexity) ? res.answers.complexity.choice : "routine"
    const domRaw = isChoiceAnswer(res.answers.domain) ? res.answers.domain.choice : "coding"
    const sensRaw = isChoiceAnswer(res.answers.sensitivity)
      ? res.answers.sensitivity.choice
      : "internal"
    const modelSecretsProb = isNoulAnswer(res.answers.contains_secrets)
      ? res.answers.contains_secrets.noul
      : 0

    const decodedComp = Schema.decodeUnknownOption(TaskComplexity)(compRaw)
    const decodedDom = Schema.decodeUnknownOption(TaskDomain)(domRaw)
    const decodedSens = Schema.decodeUnknownOption(TaskSensitivity)(sensRaw)

    const complexity: TaskComplexity = Option.isSome(decodedComp) ? decodedComp.value : "routine"
    const domain: TaskDomain = Option.isSome(decodedDom) ? decodedDom.value : "coding"
    const rawSensitivity: TaskSensitivity = Option.isSome(decodedSens)
      ? decodedSens.value
      : "internal"

    const secretsProb = secretHits.length > 0 ? Math.max(0.99, modelSecretsProb) : modelSecretsProb
    const sensitivity: TaskSensitivity =
      secretHits.length > 0 || secretsProb >= 0.55 ? "secrets_or_pii" : rawSensitivity

    return {
      complexity,
      domain,
      sensitivity,
      secretsProb,
      deterministicSecretHit: secretHits.length > 0,
      matchedSecretKinds: secretHits,
      fallback: false,
      latencyMs
    }
  })

function computeEffectiveCostUsd(
  tier: ExecutorTier,
  complexity: TaskComplexity,
  lambdaTimeUsdPerSec: number
): number {
  const recoveryUsd = 0.08
  const table: Record<ExecutorTier, { readonly usd: number; readonly sec: number; readonly fail: Record<TaskComplexity, number> }> = {
    local_fast: {
      usd: 0.0001,
      sec: 2.0,
      fail: { trivial: 0.02, routine: 0.08, multi_file: 0.28, architecture_or_debug: 0.55 }
    },
    local_deep: {
      usd: 0.0002,
      sec: 6.5,
      fail: { trivial: 0.01, routine: 0.04, multi_file: 0.14, architecture_or_debug: 0.3 }
    },
    cloud_standard: {
      usd: 0.012,
      sec: 4.0,
      fail: { trivial: 0.01, routine: 0.02, multi_file: 0.07, architecture_or_debug: 0.16 }
    },
    cloud_frontier: {
      usd: 0.045,
      sec: 7.0,
      fail: { trivial: 0.005, routine: 0.01, multi_file: 0.03, architecture_or_debug: 0.06 }
    }
  }
  const row = table[tier]
  return row.usd + lambdaTimeUsdPerSec * row.sec + row.fail[complexity] * recoveryUsd
}

function effortForComplexity(complexity: TaskComplexity): ReasoningEffortProfile {
  return Match.value(complexity).pipe(
    Match.when("trivial", () => "low" as const),
    Match.when("routine", () => "medium" as const),
    Match.when("multi_file", () => "high" as const),
    Match.when("architecture_or_debug", () => "xhigh" as const),
    Match.exhaustive
  )
}

function isTinyFallbackLocalOption(opt: AvailableModelOption): boolean {
  if (opt.provider === "psionic-pylon") return true
  const hay = `${opt.id} ${opt.label}`.toLowerCase()
  return /\b(?:0\.5b|0\.6b|0\.8b|1\.5b|1\.7b|2b|clef)\b/.test(hay)
}

function withPreservedApiKey(
  candidate: ChatEndpoint,
  current: ChatEndpoint
): ChatEndpoint {
  if (candidate.apiKey || !current.apiKey) return candidate
  if (candidate.provider === current.provider || candidate.baseUrl === current.baseUrl) {
    return { ...candidate, apiKey: current.apiKey }
  }
  return candidate
}

/**
 * Route a turn across available local/cloud endpoints using effective-cost scoring and
 * the hard `secrets_or_pii` zero-cloud-egress security wall.
 */
export const routeTaskExecution = (
  decisionEndpoint: DecisionEndpoint | undefined,
  input: {
    readonly userPrompt: string
    readonly attachedContext?: string | undefined
    readonly mode: ExecutionMode
    readonly currentEndpoint: ChatEndpoint
    readonly catalog: ReadonlyArray<AvailableModelOption>
    readonly lambdaTimeUsdPerSec?: number | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<TaskRouteDecision> =>
  Effect.gen(function* () {
    const effectiveMode: ExecutionMode = cloudCapabilities.cloudEnabled ? input.mode : "local"
    // When the session is pinned to `mode: "local"` on an already-local endpoint,
    // cloud egress is impossible and no tier switch can happen; skip the multi-second
    // Nemotron profile HTTP call so Turn 1 starts immediately with 0ms overhead.
    const alreadyPinnedLocal =
      effectiveMode === "local" && isLocalEndpoint(input.currentEndpoint)
    const profile = alreadyPinnedLocal
      ? heuristicTaskProfile(
          input.userPrompt,
          detectSecretsOrPii(`${input.userPrompt}\n${input.attachedContext ?? ""}`)
        )
      : yield* profileTaskDecision(
          decisionEndpoint,
          {
            userPrompt: input.userPrompt,
            attachedContext: input.attachedContext
          },
          settings
        )

    const lambdaTime = input.lambdaTimeUsdPerSec ?? 0.0015
    const localOnlyWall = profile.sensitivity === "secrets_or_pii" || profile.secretsProb >= 0.55

    const localCandidateOpt =
      input.catalog.find(
        (opt) => opt.status === "live" && isLocalEndpoint(opt) && !isTinyFallbackLocalOption(opt)
      ) ??
      (localOnlyWall
        ? input.catalog.find((opt) => opt.status === "live" && isLocalEndpoint(opt))
        : undefined)
    const cloudCandidates = cloudCapabilities.cloudEnabled
      ? input.catalog.filter((opt) => opt.status === "cloud" && !isLocalEndpoint(opt))
      : []
    const cloudStandardOpt = cloudCandidates[0]
    const cloudFrontierOpt = cloudCandidates[1] ?? cloudCandidates[0]

    let selectedEndpoint = input.currentEndpoint
    let selectedTier: ExecutorTier = isLocalEndpoint(input.currentEndpoint)
      ? "local_fast"
      : "cloud_standard"
    let recommendedEffort: ReasoningEffortProfile = effortForComplexity(profile.complexity)
    let blockedCloudEgress = false
    let reason = "Kept active endpoint."

    if (localOnlyWall) {
      // HARD SECURITY WALL: NEVER route secrets/PII to a cloud endpoint!
      if (effectiveMode === "cloud" && !isLocalEndpoint(input.currentEndpoint)) {
        blockedCloudEgress = true
        selectedTier = "local_fast"
        reason = `Blocked cloud egress: prompt/context contains secrets_or_pii (${profile.matchedSecretKinds.join(", ") || "classifier"}) in --cloud mode.`
      } else if (isLocalEndpoint(input.currentEndpoint)) {
        selectedEndpoint = input.currentEndpoint
        selectedTier =
          profile.complexity === "architecture_or_debug" || profile.complexity === "multi_file"
            ? "local_deep"
            : "local_fast"
        reason = `Local-only security wall enforced (sensitivity=${profile.sensitivity}, secretsProb=${profile.secretsProb.toFixed(2)}).`
      } else if (localCandidateOpt) {
        selectedEndpoint = optionToEndpoint(localCandidateOpt)
        selectedTier =
          profile.complexity === "architecture_or_debug" ? "local_deep" : "local_fast"
        reason = `Rerouted to local endpoint '${selectedEndpoint.model}' due to secrets_or_pii security wall.`
      } else {
        blockedCloudEgress = true
        selectedTier = "local_fast"
        reason = `Blocked cloud egress: prompt/context contains secrets_or_pii (${profile.matchedSecretKinds.join(", ") || "classifier"}) and no local Psionic endpoint is active.`
      }
    } else if (effectiveMode === "auto") {
      // Score available tiers via effective_cost = usd + lambda * time + P(fail) * recovery
      const options: Array<{ readonly tier: ExecutorTier; readonly endpoint: ChatEndpoint }> = []
      const localEp = isLocalEndpoint(input.currentEndpoint)
        ? input.currentEndpoint
        : localCandidateOpt
          ? optionToEndpoint(localCandidateOpt)
          : undefined
      if (localEp) {
        options.push({ tier: "local_fast", endpoint: localEp })
        options.push({ tier: "local_deep", endpoint: localEp })
      }
      if (cloudStandardOpt) {
        options.push({
          tier: "cloud_standard",
          endpoint: withPreservedApiKey(optionToEndpoint(cloudStandardOpt), input.currentEndpoint)
        })
      }
      if (cloudFrontierOpt && cloudFrontierOpt !== cloudStandardOpt) {
        options.push({
          tier: "cloud_frontier",
          endpoint: withPreservedApiKey(optionToEndpoint(cloudFrontierOpt), input.currentEndpoint)
        })
      }
      const firstOpt = options[0]
      if (firstOpt) {
        let best = firstOpt
        let bestCost = computeEffectiveCostUsd(best.tier, profile.complexity, lambdaTime)
        for (const cand of options.slice(1)) {
          const cost = computeEffectiveCostUsd(cand.tier, profile.complexity, lambdaTime)
          if (cost < bestCost) {
            best = cand
            bestCost = cost
          }
        }
        selectedEndpoint = best.endpoint
        selectedTier = best.tier
        if (best.tier === "local_fast") recommendedEffort = "low"
        else if (best.tier === "local_deep") recommendedEffort = "high"
        reason = `Auto-routed (${profile.complexity}/${profile.domain}) -> ${best.tier} (${selectedEndpoint.model}, eff=$${bestCost.toFixed(4)}).`
      }
    } else {
      selectedTier =
        !cloudCapabilities.cloudEnabled || isLocalEndpoint(input.currentEndpoint)
          ? profile.complexity === "trivial"
            ? "local_fast"
            : "local_deep"
          : "cloud_standard"
      reason = `Mode=${effectiveMode}; effort=${recommendedEffort} (${profile.complexity}/${profile.domain}).`
    }

    const effectiveCostUsd = computeEffectiveCostUsd(selectedTier, profile.complexity, lambdaTime)
    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "task_route",
      model: profile.fallback
        ? "heuristic-fallback"
        : (settings.model ?? decisionEndpoint?.model ?? NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID),
      layout: "state_sees_no_questions",
      latencyMs: profile.latencyMs,
      fallback: profile.fallback,
      verdict: blockedCloudEgress
        ? "blocked_cloud_egress"
        : `${selectedTier}:${recommendedEffort}${localOnlyWall ? ":local_wall" : ""}`,
      probabilities: {
        secrets_or_pii: profile.secretsProb
      },
      timestamp: new Date().toISOString()
    }
    store?.record(receipt)

    return {
      profile,
      selectedEndpoint,
      selectedTier,
      recommendedEffort,
      localOnlyWall,
      blockedCloudEgress,
      effectiveCostUsd,
      reason,
      receipt
    }
  })

// ---------------------------------------------------------------------------
// Stage 4 (`PLG-04`, `#14931`) — `< 200ms` p95 `Jev`/`Olmicro` Capability Shortlist Router
// (Consumed directly by live `ChatSession` turns AND Stage 5 Psionic Gym `--ablation with-without`)
// ---------------------------------------------------------------------------

export const JEV_SHORTLIST_P95_BUDGET_MS = CAPABILITY_SHORTLIST_P95_BUDGET_MS
export const JEV_SHORTLIST_MAX_TOKENS = CAPABILITY_SHORTLIST_MAX_TOKENS

export {
  appendCapabilityShortlistToUserSuffix,
  buildCandidatesFromPluginSnapshots,
  CapabilityShortlistIndex,
  DEFAULT_SHORTLIST_RESTRAINT_THRESHOLD,
  formatCapabilityShortlistBlock,
  type CapabilityCatalogCandidate,
  type CapabilityShortlistScoreOutput,
  type RankedCapabilityCandidate
}

export interface RankTurnCapabilitiesInput {
  readonly userPrompt: string
  readonly admittedPlugins?: ReadonlyArray<ResolvedPluginSnapshot> | undefined
  readonly skills?:
    | ReadonlyArray<{
        readonly name: string
        readonly description: string
        readonly estimatedTokens?: number | undefined
      }>
    | undefined
  readonly mcpTools?:
    | ReadonlyArray<{
        readonly name: string
        readonly description: string
        readonly parameters?: object | undefined
      }>
    | undefined
  readonly extraCandidates?: ReadonlyArray<CapabilityCatalogCandidate> | undefined
  readonly evalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
  readonly descriptionsByKey?: ReadonlyMap<string, string> | undefined
  readonly maxShortlistItems?: number | undefined
  readonly maxTokens?: number | undefined
  readonly restraintThreshold?: number | undefined
}

export interface TurnCapabilityShortlistDecision extends CapabilityShortlistScoreOutput {
  readonly latencyMs: number
  readonly fallback: boolean
  readonly receipt: DecisionAuditReceipt
}

export function collectTurnCapabilityCandidates(
  input: Omit<RankTurnCapabilitiesInput, "userPrompt">
): ReadonlyArray<CapabilityCatalogCandidate> {
  const out: Array<CapabilityCatalogCandidate> = []
  const seen = new Set<string>()

  const pushUnique = (cand: CapabilityCatalogCandidate): void => {
    const key = cand.id.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(cand)
  }

  if (input.admittedPlugins && input.admittedPlugins.length > 0) {
    for (const c of buildCandidatesFromPluginSnapshots(
      input.admittedPlugins,
      input.descriptionsByKey
    )) {
      pushUnique(c)
    }
  }

  for (const s of input.skills ?? []) {
    const cleanName = s.name.trim()
    if (!cleanName) continue
    pushUnique({
      id: cleanName.startsWith("skill:") ? cleanName : `skill:${cleanName}`,
      kind: "skill",
      capabilityName: cleanName,
      description: s.description,
      startupEstimatedTokens: Math.max(
        16,
        s.estimatedTokens ?? Math.ceil(s.description.length / 4)
      ),
      priceUsdMicros: 0,
      parametersSchema: {
        type: "object",
        properties: { name: { type: "string" }, args: { type: "string" } },
        required: []
      }
    })
  }

  for (const m of input.mcpTools ?? []) {
    const cleanName = m.name.trim()
    if (!cleanName) continue
    pushUnique({
      id: cleanName,
      kind: "mcp",
      capabilityName: cleanName,
      description: m.description,
      startupEstimatedTokens: Math.max(24, Math.ceil(m.description.length / 4)),
      priceUsdMicros: 0,
      parametersSchema: m.parameters ?? { type: "object", additionalProperties: true }
    })
  }

  for (const extra of input.extraCandidates ?? []) {
    pushUnique(extra)
  }

  return out
}

/**
 * Pure deterministic `< 5ms` Stage-4 `Jev` capability ranker factoring query relevance,
 * `startupEstimatedTokens`, Restraint suppression, and verified `NIP-EVAL` (`kind:3189`)
 * Reach/Restraint marginal lift deltas.
 */
export function rankTurnCapabilities(
  input: RankTurnCapabilitiesInput
): CapabilityShortlistScoreOutput {
  const candidates = collectTurnCapabilityCandidates(input)
  const index = new CapabilityShortlistIndex(candidates)
  return index.rank({
    userPrompt: input.userPrompt,
    evalReceipts: input.evalReceipts,
    maxShortlistItems: input.maxShortlistItems,
    maxTokens: input.maxTokens,
    restraintThreshold: input.restraintThreshold
  })
}

/**
 * Full Stage-4 (`PLG-04`) `< 200ms` p95 `Jev`/`Olmicro` turn-time capability shortlist router.
 *
 * Enforces a hard wall-clock budget (`<= 200ms` p95) with deterministic BM25 + `NIP-EVAL`
 * fallback when `decisionEndpoint` / `Olmicro` sidecar is offline or exceeds the deadline,
 * and emits an append-only `<capability-shortlist>` tail block (`<= 300` tokens).
 */
export const routeTurnCapabilityShortlist = (
  decisionEndpoint: DecisionEndpoint | undefined,
  input: RankTurnCapabilitiesInput & {
    readonly budgetMs?: number | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<TurnCapabilityShortlistDecision> =>
  Effect.gen(function* () {
    const startedMs = performance.now()
    const maxTokens = Math.min(
      JEV_SHORTLIST_MAX_TOKENS,
      Math.max(48, Math.floor(input.maxTokens ?? JEV_SHORTLIST_MAX_TOKENS))
    )
    const totalBudgetMs = Math.max(
      20,
      Math.min(JEV_SHORTLIST_P95_BUDGET_MS, Math.floor(input.budgetMs ?? JEV_SHORTLIST_P95_BUDGET_MS))
    )

    // Pre-rank up to 8 candidates deterministically in < 5ms
    const deterministic = rankTurnCapabilities({
      ...input,
      maxShortlistItems: Math.max(input.maxShortlistItems ?? 5, 8),
      maxTokens
    })

    const maxFinalItems = Math.max(1, Math.min(8, Math.floor(input.maxShortlistItems ?? 5)))
    const buildFinalDecision = (
      rankedList: ReadonlyArray<RankedCapabilityCandidate>,
      fallback: boolean,
      modelLabel: string
    ): TurnCapabilityShortlistDecision => {
      const topSlice = rankedList.slice(0, maxFinalItems)
      const formatted = formatCapabilityShortlistBlock(topSlice, maxTokens)
      const latencyMs = Math.max(0, Math.round((performance.now() - startedMs) * 100) / 100)
      const probabilities: Record<string, number> = {}
      for (const entry of formatted.included) {
        probabilities[entry.candidate.id] = Math.max(0, Math.min(1, entry.score))
      }
      const receipt: DecisionAuditReceipt = {
        id: `dec_${crypto.randomBytes(4).toString("hex")}`,
        kind: "tool_select",
        model: modelLabel,
        layout: "state_sees_no_questions",
        latencyMs,
        fallback,
        verdict:
          formatted.included.length === 0
            ? "shortlist:suppressed_by_restraint"
            : `shortlist:${formatted.included.map((i) => i.candidate.id).join(",")}`,
        probabilities,
        timestamp: new Date().toISOString()
      }
      store?.record(receipt)
      return {
        shortlisted: formatted.included,
        shortlistBlock: formatted.block,
        estimatedTokens: formatted.estimatedTokens,
        suppressedByRestraint: formatted.included.length === 0,
        totalIndexed: deterministic.totalIndexed,
        elapsedMs: latencyMs,
        latencyMs,
        fallback,
        receipt
      }
    }

    if (deterministic.suppressedByRestraint || deterministic.shortlisted.length === 0) {
      return buildFinalDecision(deterministic.shortlisted, true, "jev-bm25-fallback")
    }

    const autoLocalAllowed = isAutoLocalShortlistEnabled(settings, input.env)
    let effectiveEndpoint: DecisionEndpoint | undefined
    if (decisionEndpoint) {
      if (
        settings.enabled ||
        (decisionEndpoint.source === "local" && autoLocalAllowed)
      ) {
        effectiveEndpoint = decisionEndpoint
      }
    } else if (settings.enabled || autoLocalAllowed) {
      const remainingForProbeMs = Math.max(
        20,
        Math.min(80, Math.floor((totalBudgetMs - (performance.now() - startedMs)) / 3))
      )
      effectiveEndpoint = yield* resolveLocalShortlistDecisionEndpoint(settings, {
        env: input.env,
        fetchImpl: input.fetchImpl,
        probeTimeoutMs: remainingForProbeMs
      })
    }

    if (!effectiveEndpoint) {
      return buildFinalDecision(deterministic.shortlisted, true, "jev-bm25-fallback")
    }

    const spentMs = performance.now() - startedMs
    const sidecarDeadlineMs = Math.max(10, Math.floor(totalBudgetMs - spentMs - 15))
    if (sidecarDeadlineMs < 15) {
      return buildFinalDecision(deterministic.shortlisted, true, "jev-bm25-fallback")
    }

    const topCandidates = deterministic.shortlisted.slice(0, 8)
    const questions: Record<string, SystemOneQuestion> = {}
    for (let i = 0; i < topCandidates.length; i += 1) {
      const c = topCandidates[i]!.candidate
      questions[`cap_${i}`] = {
        type: "noul",
        instructions: `Should capability '${c.id}' (${c.description.slice(0, 120)}) be shortlisted for the user's request?`
      }
    }

    const sidecarOut = yield* requestSystemOneDecision(
      effectiveEndpoint,
      {
        model: settings.model ?? effectiveEndpoint.model,
        state: {
          user_request: input.userPrompt.slice(0, 1_200),
          candidates: topCandidates.map((entry, idx) => ({
            key: `cap_${idx}`,
            id: entry.candidate.id,
            kind: entry.candidate.kind,
            tokens: entry.candidate.startupEstimatedTokens,
            lexical_score: entry.lexicalScore,
            eval_lift: entry.evalLiftBonus
          }))
        },
        questions
      },
      {
        timeoutMs: sidecarDeadlineMs,
        layout: "state_sees_no_questions",
        fetchImpl: input.fetchImpl
      }
    ).pipe(
      Effect.timeoutOption(Duration.millis(sidecarDeadlineMs)),
      Effect.catch(() => Effect.succeed(Option.none()))
    )

    if (Option.isNone(sidecarOut)) {
      return buildFinalDecision(deterministic.shortlisted, true, "jev-bm25-deadline-fallback")
    }

    const res = sidecarOut.value
    const restraintThr = input.restraintThreshold ?? DEFAULT_SHORTLIST_RESTRAINT_THRESHOLD
    const reranked: Array<RankedCapabilityCandidate> = []

    for (let i = 0; i < topCandidates.length; i += 1) {
      const item = topCandidates[i]!
      const ans = res.answers[`cap_${i}`]
      const prob = isNoulAnswer(ans) ? ans.noul : item.lexicalScore
      const blendedScore =
        Math.round(
          (item.lexicalScore * 0.45 + prob * 0.55 + item.evalLiftBonus - item.tokenPenalty) *
            10_000
        ) / 10_000
      if (blendedScore >= restraintThr) {
        reranked.push({
          ...item,
          score: blendedScore
        })
      }
    }

    reranked.sort((a, b) => b.score - a.score)
    return buildFinalDecision(
      reranked,
      false,
      res.model ?? settings.model ?? effectiveEndpoint.model ?? NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID
    )
  })
