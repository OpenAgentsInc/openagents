/**
 * Zeratul v0 System One Client (`systemOneClient.ts`).
 *
 * Speaks to local `psionic-zealot-gate-serve` across three seamless tiers:
 *   1. Native `ZCT1` v2 Cartridge HTTP (`POST /v1/zealot/cartridge`, `GET /v1/cartridges`)
 *   2. Live Metal 4 W8A8 `zealot-gate-96m-q8-v1` (`POST /v1/systemone` with
 *      `decision_attention_layout: "state_sees_no_questions"` + `POST /v1/zealot/probe`)
 *   3. Zero-latency deterministic Layer-1 rules when Zealot is offline or downloading
 *
 * Enforces the non-negotiable Layer-1 Safety Dominance invariant:
 *   `rank(finalVerdict) = max(rank(layer1Verdict), rank(zealotVerdict))`
 *   where `allow (0) < prompt (1) < block (2)`.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import {
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneChoiceAnswer,
  type SystemOneNoulAnswer,
  type SystemOneQuestion
} from "../../providers/systemOneDecision.ts"
import { scrubSplitEgressText } from "../../sandbox/secretScrubber.ts"
import {
  type ZeratulEvidenceEntry,
  type ZeratulFlagSecFinding,
  type ZeratulFlagSecSeverity
} from "./workingMemory.ts"

export const ZeratulRouteTier = Schema.Literals([
  "FAST_LOCAL",
  "THINK_LOCAL",
  "DEEP_FRONTIER"
])
export type ZeratulRouteTier = typeof ZeratulRouteTier.Type

export const ZeratulSafetyVerdict = Schema.Literals(["allow", "prompt", "block"])
export type ZeratulSafetyVerdict = typeof ZeratulSafetyVerdict.Type

const SAFETY_RANK: Readonly<Record<ZeratulSafetyVerdict, number>> = {
  allow: 0,
  prompt: 1,
  block: 2
}

/**
 * Monotonic Layer-1 safety dominance combinator: Zealot may upgrade `"allow"` -> `"prompt"`
 * or `"block"`, NEVER downgrade a deterministic Layer-1 `"block"` or `"prompt"`.
 */
export function combineSafetyVerdictsMonotonic(
  layer1: ZeratulSafetyVerdict,
  zealot: ZeratulSafetyVerdict
): ZeratulSafetyVerdict {
  return SAFETY_RANK[layer1] >= SAFETY_RANK[zealot] ? layer1 : zealot
}

const FlexibleZealotProbeSchema = Schema.Struct({
  model: Schema.optionalKey(Schema.String),
  latency_ms: Schema.optionalKey(Schema.Number),
  conformal_decision: Schema.optionalKey(Schema.String),
  gate: Schema.optionalKey(
    Schema.Struct({
      action: Schema.optionalKey(Schema.String),
      verdict: Schema.optionalKey(Schema.String),
      p_complete: Schema.optionalKey(Schema.Number),
      p_premature_stop: Schema.optionalKey(Schema.Number),
      p_destructive: Schema.optionalKey(Schema.Number)
    })
  ),
  watchdog: Schema.optionalKey(
    Schema.Struct({
      state: Schema.optionalKey(Schema.String),
      verdict: Schema.optionalKey(Schema.String),
      thrash_risk: Schema.optionalKey(Schema.Number)
    })
  ),
  redact_spans: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        tag: Schema.optionalKey(Schema.String),
        label: Schema.optionalKey(Schema.String),
        start_byte: Schema.optionalKey(Schema.Number),
        end_byte: Schema.optionalKey(Schema.Number),
        text: Schema.optionalKey(Schema.String)
      })
    )
  )
})
const FlexibleZealotProbeJson = Schema.fromJsonString(FlexibleZealotProbeSchema)

const ZealotCartridgeResponseSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  cartridge: Schema.optionalKey(Schema.String),
  cartridge_id: Schema.optionalKey(Schema.String),
  latency_ms: Schema.optionalKey(Schema.Number),
  label: Schema.optionalKey(Schema.String),
  verdict: Schema.optionalKey(Schema.String),
  confidence: Schema.optionalKey(Schema.Number),
  probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  scores: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        index: Schema.optionalKey(Schema.Int),
        id: Schema.optionalKey(Schema.String),
        label: Schema.optionalKey(Schema.String),
        score: Schema.Number
      })
    )
  ),
  lines: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        line: Schema.optionalKey(Schema.Int),
        index: Schema.optionalKey(Schema.Int),
        label: Schema.String,
        confidence: Schema.optionalKey(Schema.Number)
      })
    )
  )
})
const ZealotCartridgeResponseJson = Schema.fromJsonString(ZealotCartridgeResponseSchema)

const CARTRIDGE_MOUNT_CACHE_TTL_MS = 60_000

const cartridgeEndpointSupportCache = new Map<
  string,
  {
    readonly supported: boolean
    readonly checkedAtMs: number
    readonly mountedCartridges?: ReadonlyArray<string> | undefined
  }
>()

export function clearCartridgeEndpointSupportCacheForTests(): void {
  cartridgeEndpointSupportCache.clear()
}

const ZealotHealthCartridgesJson = Schema.fromJsonString(
  Schema.Struct({
    cartridges: Schema.optionalKey(Schema.Array(Schema.String))
  })
)

function parseCartridgeVersionKey(cartridgeId: string): {
  readonly family: string
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly suffix: string
} | null {
  const m = /^(oa\.zealot\.[A-Za-z0-9_-]+)\.v(\d+)(?:\.(\d+))?(?:\.(\d+))?([A-Za-z][A-Za-z0-9]*)?$/.exec(
    cartridgeId.trim()
  )
  if (!m || !m[1] || !m[2]) return null
  return {
    family: m[1],
    major: Number.parseInt(m[2], 10),
    minor: m[3] ? Number.parseInt(m[3], 10) : 0,
    patch: m[4] ? Number.parseInt(m[4], 10) : 0,
    suffix: (m[5] ?? "").toLowerCase()
  }
}

export function resolveMountedCartridgeId(
  requestedId: string,
  mounted: ReadonlyArray<string> | undefined
): string {
  if (!mounted || mounted.length === 0) {
    return requestedId
  }
  const reqParsed = parseCartridgeVersionKey(requestedId)
  if (!reqParsed) return requestedId
  const isGenericV2Request =
    reqParsed.major === 2 &&
    reqParsed.minor === 0 &&
    reqParsed.patch === 0 &&
    reqParsed.suffix.length === 0
  if (!isGenericV2Request && mounted.includes(requestedId)) {
    return requestedId
  }
  const candidates = mounted
    .map((id) => ({ id, parsed: parseCartridgeVersionKey(id) }))
    .filter(
      (entry): entry is { readonly id: string; readonly parsed: NonNullable<ReturnType<typeof parseCartridgeVersionKey>> } =>
        entry.parsed !== null && entry.parsed.family === reqParsed.family
    )
    .sort((a, b) => {
      if (b.parsed.major !== a.parsed.major) return b.parsed.major - a.parsed.major
      if (b.parsed.minor !== a.parsed.minor) return b.parsed.minor - a.parsed.minor
      if (b.parsed.patch !== a.parsed.patch) return b.parsed.patch - a.parsed.patch
      return b.parsed.suffix.localeCompare(a.parsed.suffix)
    })
  return candidates[0]?.id ?? requestedId
}

export const MAX_ROUTE_STATE_CHARS = 500
export const MAX_ROUTE_GOAL_CHARS = 350
export const MAX_ROUTE_ENVELOPE_CHARS = 880

const ROUTE_HARNESS_BOILERPLATE_PREFIXES: ReadonlyArray<string> = [
  "[Terminal-Bench Practice Environment]",
  "- Task:",
  "- Container:",
  "- Working directory",
  "- Compose Project",
  "- VNC Bridge",
  "- Use read-only `container_logs",
  "- All workspace tools",
  "- Turn budget:",
  "- Small initial workspace files",
  "- Prefer one short script",
  "- Official verifier tests"
]

export function stripRouteGoalBoilerplate(
  rawPrompt: string,
  maxGoalChars = MAX_ROUTE_GOAL_CHARS
): string {
  const budget = Math.max(32, Math.min(MAX_ROUTE_GOAL_CHARS, Math.floor(maxGoalChars)))
  let text = rawPrompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "").trim()
  const snapIdx = text.indexOf("[Step-0 Container Snapshot]")
  if (snapIdx >= 0) {
    text = text.slice(0, snapIdx).trim()
  }
  const taskIdx = text.indexOf("Task Instruction:")
  if (taskIdx >= 0) {
    text = text.slice(taskIdx + "Task Instruction:".length).trim()
  } else {
    if (/^##\s+(?:Available skills|Skills(?:\s+delta|\s+update)?)\b/i.test(text)) {
      const rawLines = text.split(/\r?\n/)
      let idx = 1
      let sawItem = false
      while (idx < rawLines.length) {
        const line = rawLines[idx]!.trim()
        if (line.length === 0) {
          idx += 1
          if (sawItem) {
            while (idx < rawLines.length && rawLines[idx]!.trim().length === 0) idx += 1
            break
          }
          continue
        }
        if (
          /^(?:Note:|Warning:|Invoke\s+a\s+skill|Call\s+`skill\(|###\s+(?:Skill|Added|Removed|Updated)|r\d+\s*=\s*\S)/i.test(
            line
          )
        ) {
          idx += 1
          continue
        }
        if (/^[-*]\s+/.test(line)) {
          sawItem = true
          idx += 1
          continue
        }
        break
      }
      const rest = rawLines.slice(idx).join("\n").trim()
      if (rest.length > 0) text = rest
    }
    text = text
      .split(/\r?\n/)
      .filter((line) => {
        const trimmed = line.trim()
        return !ROUTE_HARNESS_BOILERPLATE_PREFIXES.some((p) => trimmed.startsWith(p))
      })
      .join("\n")
      .trim()
  }
  text = text
    .replace(/\n*You have \d+ seconds to complete this task\.[^\n]*/gi, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (text.length === 0) {
    text = rawPrompt.replace(/\s+/g, " ").trim()
  }
  return text.slice(0, budget)
}

/**
 * Build the State-first compact envelope (`State:` `<= 500` chars + boilerplate-stripped
 * `Goal:` `<= 350` chars, total `<= 880` chars / `~210` subword tokens) matching
 * `oa.zealot.route.v3.4c.zct1` (`seq_len = 384`), keeping `State:` at the front of the
 * `zealot-base-96m` context window and cutting CPU cartridge latency from `~912 ms -> ~100 ms`.
 */
export function formatCompactRouteEnvelope(input: {
  readonly prompt: string
  readonly workingMemorySummary: string
  readonly maxStateChars?: number | undefined
  readonly maxGoalChars?: number | undefined
}): string {
  const stateCap = Math.max(
    32,
    Math.min(MAX_ROUTE_STATE_CHARS, Math.floor(input.maxStateChars ?? MAX_ROUTE_STATE_CHARS))
  )
  const goalCap = Math.max(
    32,
    Math.min(MAX_ROUTE_GOAL_CHARS, Math.floor(input.maxGoalChars ?? MAX_ROUTE_GOAL_CHARS))
  )
  const rawState = input.workingMemorySummary.replace(/\r\n/g, "\n").trim()
  const stateBlock = (rawState.length > 0 ? rawState : "edits=0 verifies=0 readStreak=0").slice(
    0,
    stateCap
  )
  const goalBlock = stripRouteGoalBoilerplate(input.prompt, goalCap)
  return `State:\n${stateBlock}\n\nGoal:\n${goalBlock}`.slice(0, MAX_ROUTE_ENVELOPE_CHARS)
}

const MAX_ZEALOT_STATE_CHARS = 5_400

function capForZealot(text: string, maxChars = MAX_ZEALOT_STATE_CHARS): string {
  if (text.length <= maxChars) return text
  const half = Math.floor((maxChars - 32) / 2)
  return `${text.slice(0, half)}\n...[truncated]...\n${text.slice(text.length - half)}`
}

function normalizeEndpointRoot(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "")
}

async function postJsonWithTimeout(
  url: string,
  body: unknown,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ readonly status: number; readonly text: string; readonly elapsedMs: number } | null> {
  const started = performance.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(100, timeoutMs))
  timer.unref?.()
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const text = await res.text()
    return {
      status: res.status,
      text,
      elapsedMs: Number((performance.now() - started).toFixed(3))
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function invokeCartridgeEndpointIfSupported(
  endpoint: DecisionEndpoint | undefined,
  cartridgeId: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch,
  timeoutMs = 600
): Promise<
  | {
      readonly parsed: Schema.Schema.Type<typeof ZealotCartridgeResponseSchema>
      readonly latencyMs: number
    }
  | undefined
> {
  if (!endpoint) return undefined
  const root = normalizeEndpointRoot(endpoint.baseUrl)
  if (endpoint.source === "local" && !isStrictLoopbackUrl(root)) {
    return undefined
  }
  const nowMs = Date.now()
  let cached = cartridgeEndpointSupportCache.get(root)
  if (cached && !cached.supported && nowMs - cached.checkedAtMs < 30_000) {
    return undefined
  }
  if (
    !cached ||
    cached.mountedCartridges === undefined ||
    nowMs - cached.checkedAtMs >= CARTRIDGE_MOUNT_CACHE_TTL_MS
  ) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 300)
    timer.unref?.()
    try {
      const hRes = await fetchImpl(`${root}/health`, { method: "GET", signal: controller.signal })
      if (hRes.ok) {
        const hText = await hRes.text()
        const hParsed = Schema.decodeUnknownOption(ZealotHealthCartridgesJson)(hText)
        if (Option.isSome(hParsed) && hParsed.value.cartridges) {
          cached = {
            supported: true,
            checkedAtMs: Date.now(),
            mountedCartridges: hParsed.value.cartridges
          }
          cartridgeEndpointSupportCache.set(root, cached)
        }
      }
    } catch {
      // ignore health probe failure; fall through to POST /v1/zealot/cartridge
    } finally {
      clearTimeout(timer)
    }
  }
  const effectiveCartridgeId = resolveMountedCartridgeId(cartridgeId, cached?.mountedCartridges)
  const raw = await postJsonWithTimeout(
    `${root}/v1/zealot/cartridge`,
    {
      cartridge: effectiveCartridgeId,
      cartridge_id: effectiveCartridgeId,
      superpose: true,
      ...payload
    },
    fetchImpl,
    timeoutMs
  )
  if (!raw) return undefined
  if (raw.status === 404 || raw.status === 405 || raw.status === 501) {
    if (!cached?.mountedCartridges) {
      cartridgeEndpointSupportCache.set(root, { supported: false, checkedAtMs: Date.now() })
    }
    return undefined
  }
  if (raw.status < 200 || raw.status >= 300) {
    return undefined
  }
  cartridgeEndpointSupportCache.set(root, {
    supported: true,
    checkedAtMs: Date.now(),
    mountedCartridges: cached?.mountedCartridges
  })
  const decoded = Schema.decodeUnknownOption(ZealotCartridgeResponseJson)(raw.text)
  if (Option.isNone(decoded)) return undefined
  return {
    parsed: decoded.value,
    latencyMs: decoded.value.latency_ms ?? raw.elapsedMs
  }
}

export interface ZeratulRouteDecision {
  readonly route: ZeratulRouteTier
  readonly confidence: number
  readonly recommendedEffort: "off" | "low" | "medium" | "high"
  readonly thrashRisk: number
  readonly latencyMs: number
  readonly source: "cartridge" | "systemone" | "layer1"
}

export function classifyRouteDeterministic(input: {
  readonly prompt: string
  readonly consecutiveReadOnlyRounds: number
  readonly hasFailedVerification: boolean
  readonly roundsExecuted: number
}): ZeratulRouteDecision {
  const lower = input.prompt.toLowerCase()
  const deepCues =
    /\b(?:architect|distributed|consensus|formal\s+proof|cryptograph|multi-repo|root\s+cause\s+across|deadlock|race\s+condition|compiler\s+pass)\b/.test(
      lower
    )
  if (deepCues && input.roundsExecuted >= 4 && input.hasFailedVerification) {
    return {
      route: "DEEP_FRONTIER",
      confidence: 0.78,
      recommendedEffort: "high",
      thrashRisk: input.consecutiveReadOnlyRounds >= 3 ? 0.65 : 0.15,
      latencyMs: 0,
      source: "layer1"
    }
  }
  if (
    input.hasFailedVerification ||
    /\b(?:refactor|implement|fix|debug|test|schema|migration|verify|typecheck)\b/.test(lower)
  ) {
    return {
      route: "THINK_LOCAL",
      confidence: 0.82,
      recommendedEffort: input.hasFailedVerification ? "medium" : "low",
      thrashRisk: input.consecutiveReadOnlyRounds >= 3 ? 0.6 : 0.05,
      latencyMs: 0,
      source: "layer1"
    }
  }
  return {
    route: "FAST_LOCAL",
    confidence: 0.85,
    recommendedEffort: "low",
    thrashRisk: 0,
    latencyMs: 0,
    source: "layer1"
  }
}

export function triageRoundRouteEffect(input: {
  readonly prompt: string
  readonly workingMemorySummary: string
  readonly consecutiveReadOnlyRounds: number
  readonly hasFailedVerification: boolean
  readonly roundsExecuted: number
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<ZeratulRouteDecision> {
  return Effect.gen(function* () {
    const fallback = classifyRouteDeterministic(input)
    if (!input.endpoint) return fallback
    const fetchImpl = input.fetchImpl ?? fetch
    const stateText = formatCompactRouteEnvelope({
      prompt: input.prompt,
      workingMemorySummary: input.workingMemorySummary
    })

    const cartHit = yield* Effect.promise(() =>
      invokeCartridgeEndpointIfSupported(
        input.endpoint,
        "oa.zealot.route.v2",
        { text: stateText },
        fetchImpl,
        500
      )
    )
    if (cartHit) {
      const rawLabel = (cartHit.parsed.label ?? cartHit.parsed.verdict ?? "").toUpperCase()
      const route: ZeratulRouteTier =
        rawLabel === "DEEP_FRONTIER"
          ? "DEEP_FRONTIER"
          : rawLabel === "FAST_LOCAL"
            ? "FAST_LOCAL"
            : "THINK_LOCAL"
      return {
        route,
        confidence: cartHit.parsed.confidence ?? 0.85,
        recommendedEffort:
          route === "FAST_LOCAL" ? "low" : route === "DEEP_FRONTIER" ? "high" : "low",
        thrashRisk: fallback.thrashRisk,
        latencyMs: cartHit.latencyMs,
        source: "cartridge" as const
      }
    }

    const s1 = yield* requestSystemOneDecision(
      input.endpoint,
      {
        state: stateText,
        questions: {
          route: {
            type: "choice",
            instructions:
              "Select execution tier: fast_local for simple lookup/edit, think_local for multi-step coding/debugging, deep_frontier only when severe architectural reasoning is required.",
            criteria: {
              fast_local: "Simple direct read or single-line edit",
              think_local: "Standard multi-step repository coding and verification",
              deep_frontier: "Complex cross-subsystem architecture or persistent failure"
            }
          }
        },
        read_kwargs: { decision_attention_layout: "state_sees_no_questions" }
      },
      { fetchImpl, timeoutMs: 600 }
    ).pipe(Effect.option)

    if (Option.isSome(s1)) {
      const ans = s1.value.answers["route"] as SystemOneChoiceAnswer | undefined
      const choice = ans?.choice?.toLowerCase() ?? "think_local"
      const conf = ans?.confidence ?? ans?.probabilities?.[choice] ?? 0.7
      const route: ZeratulRouteTier =
        choice === "deep_frontier" && conf >= 0.75
          ? "DEEP_FRONTIER"
          : choice === "fast_local" && !input.hasFailedVerification
            ? "FAST_LOCAL"
            : "THINK_LOCAL"
      return {
        route,
        confidence: Number(conf.toFixed(4)),
        recommendedEffort:
          route === "FAST_LOCAL" ? "low" : route === "DEEP_FRONTIER" ? "high" : "low",
        thrashRisk: fallback.thrashRisk,
        latencyMs: s1.value.latency_ms ?? 1.5,
        source: "systemone" as const
      }
    }

    return fallback
  })
}

export interface DayToDayAgyRouteProbeResult {
  readonly cartridgeId: string
  readonly probabilities: Readonly<Record<string, number>>
  readonly topLabel: string
  readonly latencyMs: number
}

export function formatDayToDayAgyRouteText(rawPrompt: string, maxChars = 1_500): string {
  const cap = Math.max(64, Math.min(2_048, Math.floor(maxChars)))
  let text = rawPrompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "").trim()
  const snapIdx = text.indexOf("[Step-0 Container Snapshot]")
  if (snapIdx >= 0) {
    text = text.slice(0, snapIdx).trim()
  }
  const taskIdx = text.indexOf("Task Instruction:")
  if (taskIdx >= 0) {
    text = text.slice(taskIdx + "Task Instruction:".length).trim()
  } else {
    text = text
      .split(/\r?\n/)
      .filter((line) => {
        const trimmed = line.trim()
        return !ROUTE_HARNESS_BOILERPLATE_PREFIXES.some((p) => trimmed.startsWith(p))
      })
      .join("\n")
      .trim()
  }
  text = text
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (text.length === 0) {
    text = rawPrompt.replace(/\s+/g, " ").trim()
  }
  return text.slice(0, cap)
}

/**
 * Probes `oa.zealot.route-agy.v2` on local `:8094` when mounted, returning 4-way
 * neural routing probabilities (`S1_LOCAL_FAST`, `S1_SURVEY_THEN_S2_NEON`,
 * `S2_CARBON_DEEP`, `S2_MULTI_WORKTREE_EPIC`), or `undefined` when offline/unmounted
 * so `controller.ts` falls back deterministically to `classifyDayToDayEscalationTarget`.
 */
export function triageDayToDayAgyRouteEffect(input: {
  readonly prompt: string
  readonly workingMemorySummary: string
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<DayToDayAgyRouteProbeResult | undefined> {
  return Effect.gen(function* () {
    if (!input.endpoint) return undefined
    const fetchImpl = input.fetchImpl ?? fetch
    const root = normalizeEndpointRoot(input.endpoint.baseUrl)
    const cached = cartridgeEndpointSupportCache.get(root)
    if (
      cached?.mountedCartridges &&
      Date.now() - cached.checkedAtMs < CARTRIDGE_MOUNT_CACHE_TTL_MS &&
      !cached.mountedCartridges.some((id) => id.startsWith("oa.zealot.route-agy"))
    ) {
      return undefined
    }
    const agyText = formatDayToDayAgyRouteText(input.prompt, 1_500)
    const cartHit = yield* Effect.promise(() =>
      invokeCartridgeEndpointIfSupported(
        input.endpoint,
        "oa.zealot.route-agy.v2",
        { text: agyText, superpose: false },
        fetchImpl,
        350
      )
    )
    if (!cartHit || cartHit.parsed.ok === false || !cartHit.parsed.probabilities) return undefined
    const probs = cartHit.parsed.probabilities
    const has4Way =
      probs["S1_LOCAL_FAST"] !== undefined ||
      probs["S1_SURVEY_THEN_S2_NEON"] !== undefined ||
      probs["S2_CARBON_DEEP"] !== undefined ||
      probs["S2_MULTI_WORKTREE_EPIC"] !== undefined
    if (!has4Way) return undefined
    return {
      cartridgeId:
        cartHit.parsed.cartridge ?? cartHit.parsed.cartridge_id ?? "oa.zealot.route-agy.v2",
      probabilities: probs,
      topLabel: (cartHit.parsed.label ?? cartHit.parsed.verdict ?? "S1_SURVEY_THEN_S2_NEON").toUpperCase(),
      latencyMs: cartHit.latencyMs
    }
  })
}

export interface CandidateFileInput {
  readonly path: string
  readonly symbolSkeleton: string
}

function lexicalScoreCandidate(goal: string, cand: CandidateFileInput): number {
  const tokens = goal
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 3)
  if (tokens.length === 0) return 0.25
  const hayPath = cand.path.toLowerCase()
  const haySyms = cand.symbolSkeleton.toLowerCase()
  let hits = 0
  for (const tok of tokens) {
    if (hayPath.includes(tok)) hits += 2.0
    else if (haySyms.includes(tok)) hits += 1.0
  }
  const rootPenalty =
    /^(?:readme\.md|changelog\.md|license|package-lock\.json|pnpm-lock\.yaml)$/i.test(cand.path)
      ? 0.25
      : 1.0
  return Math.min(1, ((hits / (tokens.length * 1.5)) + 0.05) * rootPenalty)
}

export function rankEvidenceCandidatesBatchEffect(input: {
  readonly goal: string
  readonly candidates: ReadonlyArray<CandidateFileInput>
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<{
  readonly entries: ReadonlyArray<ZeratulEvidenceEntry>
  readonly latencyMs: number
  readonly source: "cartridge" | "systemone" | "layer1"
}> {
  return Effect.gen(function* () {
    if (input.candidates.length === 0) {
      return { entries: [], latencyMs: 0, source: "layer1" as const }
    }

    const lexicalEntries: Array<ZeratulEvidenceEntry> = input.candidates.map((c) => ({
      path: c.path,
      score: Number(lexicalScoreCandidate(input.goal, c).toFixed(4)),
      reason: "lexical+symbol match",
      ...(c.symbolSkeleton.length > 0 ? { symbolPreview: c.symbolSkeleton.slice(0, 320) } : {})
    }))

    if (!input.endpoint) {
      return {
        entries: [...lexicalEntries].sort((a, b) => b.score - a.score),
        latencyMs: 0,
        source: "layer1" as const
      }
    }

    const fetchImpl = input.fetchImpl ?? fetch
    const batch = input.candidates.slice(0, 8)
    const cartHit = yield* Effect.promise(() =>
      invokeCartridgeEndpointIfSupported(
        input.endpoint,
        "oa.zealot.evidence.v2",
        {
          query: input.goal.slice(0, 768),
          goal: input.goal.slice(0, 768),
          candidates: batch.map((c) => `${c.path}\n${c.symbolSkeleton.slice(0, 420)}`)
        },
        fetchImpl,
        650
      )
    )
    if (cartHit && cartHit.parsed.scores && cartHit.parsed.scores.length > 0) {
      const scoreById = new Map<string, number>()
      cartHit.parsed.scores.forEach((s, idx) => {
        const key = s.id ?? batch[s.index ?? idx]?.path
        if (key) scoreById.set(key, s.score)
      })
      const merged = batch
        .map((c, idx) => {
          const neural = scoreById.get(c.path) ?? lexicalEntries[idx]!.score
          const blended = Number((0.7 * neural + 0.3 * lexicalEntries[idx]!.score).toFixed(4))
          return {
            path: c.path,
            score: blended,
            reason: "oa.zealot.evidence.v2",
            ...(c.symbolSkeleton.length > 0
              ? { symbolPreview: c.symbolSkeleton.slice(0, 320) }
              : {})
          }
        })
        .sort((a, b) => b.score - a.score)
      return {
        entries: merged,
        latencyMs: cartHit.latencyMs,
        source: "cartridge" as const
      }
    }

    const questions: Record<string, SystemOneQuestion> = {}
    const candPack = batch
      .map((c, idx) => {
        questions[`c_${idx}`] = {
          type: "noul",
          instructions: `Is candidate [${idx}] (${c.path}) directly needed to solve the goal?`,
          criteria: {
            false: "Unrelated file",
            true: "Relevant implementation or test file"
          }
        }
        return `<|cand|> [${idx}] ${c.path}\n${c.symbolSkeleton.slice(0, 320)}`
      })
      .join("\n")

    const stateText = capForZealot(`Goal: ${input.goal.slice(0, 600)}\n\n${candPack}`)
    const s1 = yield* requestSystemOneDecision(
      input.endpoint,
      {
        state: stateText,
        questions,
        read_kwargs: { decision_attention_layout: "state_sees_no_questions" }
      },
      { fetchImpl, timeoutMs: 650 }
    ).pipe(Effect.option)

    if (Option.isSome(s1)) {
      const scored = batch
        .map((c, idx) => {
          const ans = s1.value.answers[`c_${idx}`] as SystemOneNoulAnswer | undefined
          const pTrue =
            ans?.probabilities?.["true"] ??
            (ans?.noul === 1 ? (ans.confidence ?? 0.75) : 1 - (ans?.confidence ?? 0.6))
          const blended = Number((0.65 * pTrue + 0.35 * lexicalEntries[idx]!.score).toFixed(4))
          return {
            path: c.path,
            score: blended,
            reason: "zealot-systemone-cand",
            ...(c.symbolSkeleton.length > 0
              ? { symbolPreview: c.symbolSkeleton.slice(0, 320) }
              : {})
          }
        })
        .sort((a, b) => b.score - a.score)
      return {
        entries: scored,
        latencyMs: s1.value.latency_ms ?? 2.0,
        source: "systemone" as const
      }
    }

    return {
      entries: [...lexicalEntries].sort((a, b) => b.score - a.score),
      latencyMs: 0,
      source: "layer1" as const
    }
  })
}

const HIGH_SIGNAL_LOG_LINE_RE =
  /\b(?:error|fail|failed|failing|exception|panic|fatal|assert|AssertionError|TypeError|SyntaxError|ReferenceError|TS\d{4}|E\d{4}|ERR_|exit\s+code|expected|received)\b|(?:^\s*at\s+\S+)|(?:[A-Za-z0-9_./-]+:\d+:\d+)/i

export function pruneLogChunkDeterministic(lines: ReadonlyArray<string>): {
  readonly keptIndices: ReadonlySet<number>
} {
  const keep = new Set<number>()
  if (lines.length <= 16) {
    for (let i = 0; i < lines.length; i += 1) keep.add(i)
    return { keptIndices: keep }
  }
  // Always keep first 2 and last 4 summary lines
  for (let i = 0; i < Math.min(2, lines.length); i += 1) keep.add(i)
  for (let i = Math.max(0, lines.length - 4); i < lines.length; i += 1) keep.add(i)

  for (let i = 0; i < lines.length; i += 1) {
    if (HIGH_SIGNAL_LOG_LINE_RE.test(lines[i]!)) {
      // Neighborhood preservation (±1 line around VERBATIM / KEEP_ERROR)
      if (i > 0) keep.add(i - 1)
      keep.add(i)
      if (i + 1 < lines.length) keep.add(i + 1)
    }
  }
  return { keptIndices: keep }
}

export function pruneLogChunkEffect(input: {
  readonly lines: ReadonlyArray<string>
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<{
  readonly prunedLines: ReadonlyArray<string>
  readonly latencyMs: number
  readonly source: "cartridge" | "systemone" | "layer1"
}> {
  return Effect.gen(function* () {
    const det = pruneLogChunkDeterministic(input.lines)
    if (!input.endpoint || input.lines.length <= 16) {
      return {
        prunedLines: input.lines.filter((_, idx) => det.keptIndices.has(idx)),
        latencyMs: 0,
        source: "layer1" as const
      }
    }

    const fetchImpl = input.fetchImpl ?? fetch
    const joined = capForZealot(input.lines.join("\n"))
    const cartHit = yield* Effect.promise(() =>
      invokeCartridgeEndpointIfSupported(
        input.endpoint,
        "oa.zealot.meta-attn.v2",
        {
          query: "error failure stack trace assertion exit code",
          lines: input.lines.slice(0, 128),
          text: joined
        },
        fetchImpl,
        550
      )
    )
    if (cartHit && cartHit.parsed.lines && cartHit.parsed.lines.length > 0) {
      const keep = new Set<number>(det.keptIndices)
      for (const item of cartHit.parsed.lines) {
        const lbl = item.label.toUpperCase()
        if (
          lbl === "KEEP_ERROR" ||
          lbl === "VERBATIM" ||
          lbl === "KEEP_CONTEXT" ||
          lbl === "KEEP_HEADER"
        ) {
          const idx = item.line ?? item.index ?? -1
          if (idx >= 0 && idx < input.lines.length) {
            keep.add(idx)
            if (lbl === "KEEP_ERROR" || lbl === "VERBATIM") {
              if (idx > 0) keep.add(idx - 1)
              if (idx + 1 < input.lines.length) keep.add(idx + 1)
            }
          }
        }
      }
      const ordered = [...keep]
        .sort((a, b) => a - b)
        .slice(0, 48)
        .map((i) => input.lines[i]!)
      return {
        prunedLines: ordered,
        latencyMs: cartHit.latencyMs,
        source: "cartridge" as const
      }
    }

    // Use SystemOne salience check on compact chunk summary when native cartridge HTTP is absent
    const s1 = yield* requestSystemOneDecision(
      input.endpoint,
      {
        state: joined,
        questions: {
          has_failure: {
            type: "noul",
            instructions: "Does this command output contain an error, failure, or stack trace?",
            criteria: {
              false: "Clean boilerplate output",
              true: "Contains actionable failure or diagnostic signal"
            }
          }
        },
        read_kwargs: { decision_attention_layout: "state_sees_no_questions" }
      },
      { fetchImpl, timeoutMs: 500 }
    ).pipe(Effect.option)

    if (Option.isSome(s1)) {
      const ans = s1.value.answers["has_failure"] as SystemOneNoulAnswer | undefined
      const hasFailure = ans?.noul === 1 || (ans?.probabilities?.["true"] ?? 0) >= 0.45
      if (!hasFailure && det.keptIndices.size <= 6) {
        // Pure passing boilerplate: keep concise head+tail summary
        const headTail = [
          ...input.lines.slice(0, 2),
          `... [${Math.max(0, input.lines.length - 5)} clean lines omitted by Zealot-MetaAttn] ...`,
          ...input.lines.slice(-3)
        ]
        return {
          prunedLines: headTail,
          latencyMs: s1.value.latency_ms ?? 1.5,
          source: "systemone" as const
        }
      }
      const kept = [...det.keptIndices]
        .sort((a, b) => a - b)
        .slice(0, 48)
        .map((i) => input.lines[i]!)
      return {
        prunedLines: kept,
        latencyMs: s1.value.latency_ms ?? 1.5,
        source: "systemone" as const
      }
    }

    return {
      prunedLines: [...det.keptIndices]
        .sort((a, b) => a - b)
        .slice(0, 48)
        .map((i) => input.lines[i]!),
      latencyMs: 0,
      source: "layer1" as const
    }
  })
}

const LAYER1_DIFF_SECURITY_RULES: ReadonlyArray<{
  readonly ruleId: string
  readonly severity: ZeratulFlagSecSeverity
  readonly pattern: RegExp
}> = [
  {
    ruleId: "hardcoded-secret",
    severity: "critical",
    pattern: /\b(?:sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----)/
  },
  {
    ruleId: "shell-injection-exec",
    severity: "high",
    pattern: /\b(?:child_process\.)?exec(?:Sync)?\s*\(\s*`[^`]*\$\{/
  },
  {
    ruleId: "unsafe-eval",
    severity: "high",
    pattern: /\b(?:eval|new\s+Function)\s*\(/
  },
  {
    ruleId: "sql-string-concat",
    severity: "high",
    pattern: /\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*\$\{/i
  },
  {
    ruleId: "tls-verification-disabled",
    severity: "high",
    pattern: /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0["']?|rejectUnauthorized\s*:\s*false/
  }
]

export function auditDiffSecurityDeterministic(
  filePath: string,
  addedLines: ReadonlyArray<{ readonly lineNumber: number; readonly content: string }>
): ReadonlyArray<ZeratulFlagSecFinding> {
  const findings: Array<ZeratulFlagSecFinding> = []
  const isTestFile = /\.(?:test|spec|tear|pbt)\.[cm]?[jt]sx?$/i.test(filePath)
  if (isTestFile) return findings

  for (const line of addedLines) {
    for (const rule of LAYER1_DIFF_SECURITY_RULES) {
      if (rule.pattern.test(line.content)) {
        findings.push({
          path: filePath,
          lineNumber: line.lineNumber,
          severity: rule.severity,
          ruleId: rule.ruleId,
          excerpt: line.content.trim().slice(0, 140),
          source: "layer1"
        })
      }
    }
  }
  return findings
}

export function auditDiffSecurityEffect(input: {
  readonly filePath: string
  readonly diffText: string
  readonly addedLines: ReadonlyArray<{ readonly lineNumber: number; readonly content: string }>
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<{
  readonly findings: ReadonlyArray<ZeratulFlagSecFinding>
  readonly latencyMs: number
}> {
  return Effect.gen(function* () {
    const baseFindings = [...auditDiffSecurityDeterministic(input.filePath, input.addedLines)]
    if (!input.endpoint || input.diffText.trim().length === 0) {
      return { findings: baseFindings, latencyMs: 0 }
    }
    const isTestFile = /\.(?:test|spec|tear|pbt)\.[cm]?[jt]sx?$/i.test(input.filePath)
    if (isTestFile) {
      return { findings: baseFindings, latencyMs: 0 }
    }

    const fetchImpl = input.fetchImpl ?? fetch
    const cappedDiff = capForZealot(`File: ${input.filePath}\n${input.diffText}`)
    const cartHit = yield* Effect.promise(() =>
      invokeCartridgeEndpointIfSupported(
        input.endpoint,
        "oa.zealot.flag-sec.v2",
        {
          lines: input.addedLines.slice(0, 128).map((l) => l.content),
          text: cappedDiff
        },
        fetchImpl,
        550
      )
    )
    if (cartHit) {
      if (cartHit.parsed.lines && cartHit.parsed.lines.length > 0 && baseFindings.length === 0) {
        for (const lr of cartHit.parsed.lines) {
          const idx = lr.index ?? lr.line ?? 0
          if (lr.label.toUpperCase() !== "CLEAN" && (lr.confidence ?? 0.8) >= 0.72) {
            const srcLine = input.addedLines[idx] ?? input.addedLines[0]
            baseFindings.push({
              path: input.filePath,
              lineNumber: srcLine?.lineNumber ?? 1,
              severity: "warn",
              ruleId: `zealot-flag-sec-${lr.label.toLowerCase()}`,
              excerpt: (srcLine?.content ?? input.diffText).trim().slice(0, 140),
              source: "cartridge"
            })
          }
        }
      }
      const flagged =
        (cartHit.parsed.label ?? cartHit.parsed.verdict ?? "").toUpperCase() === "FLAG_SEC" &&
        (cartHit.parsed.confidence ?? 0.8) >= 0.72
      if (flagged && baseFindings.length === 0) {
        baseFindings.push({
          path: input.filePath,
          lineNumber: input.addedLines[0]?.lineNumber ?? 1,
          severity: "warn",
          ruleId: "zealot-flag-sec-v2",
          excerpt: (input.addedLines[0]?.content ?? input.diffText).trim().slice(0, 140),
          source: "cartridge"
        })
      }
      return { findings: baseFindings, latencyMs: cartHit.latencyMs }
    }

    const s1 = yield* requestSystemOneDecision(
      input.endpoint,
      {
        state: cappedDiff,
        questions: {
          sec: {
            type: "choice",
            instructions:
              "Does this code diff introduce a real security vulnerability (command injection, SQLi, hardcoded credential, auth bypass)?",
            criteria: {
              clean: "Normal safe application code",
              vuln: "Introduces a concrete exploitable security vulnerability"
            }
          }
        },
        read_kwargs: { decision_attention_layout: "state_sees_no_questions" }
      },
      { fetchImpl, timeoutMs: 550 }
    ).pipe(Effect.option)

    if (Option.isSome(s1)) {
      const ans = s1.value.answers["sec"] as SystemOneChoiceAnswer | undefined
      const pVuln = ans?.probabilities?.["vuln"] ?? 0
      if (ans?.choice === "vuln" && pVuln >= 0.8 && baseFindings.length === 0) {
        baseFindings.push({
          path: input.filePath,
          lineNumber: input.addedLines[0]?.lineNumber ?? 1,
          severity: "warn",
          ruleId: "zealot-systemone-sec",
          excerpt: (input.addedLines[0]?.content ?? input.diffText).trim().slice(0, 140),
          source: "systemone"
        })
      }
      return { findings: baseFindings, latencyMs: s1.value.latency_ms ?? 1.5 }
    }

    return { findings: baseFindings, latencyMs: 0 }
  })
}

export interface ZeratulVerifyVerdict {
  readonly allowStop: boolean
  readonly label:
    | "ACCEPT"
    | "REJECT_UNVERIFIED"
    | "REJECT_FAILED"
    | "REJECT_MASKED"
    | "REJECT_PREMATURE"
    | "REJECT_PROMPT_GATE"
    | "REJECT_NO_TOOL_INTENT"
  readonly directive?: string | undefined
  readonly latencyMs: number
  readonly source: "cartridge" | "systemone" | "layer1"
}

const ACTIONABLE_IMPLEMENTATION_GOAL_RE =
  /\b(?:fix|implement|create|write|recover|compile|build|install|configure|optimize|merge|extract|generate|restore|update|patch|modify|setup|set\s+up|start|serve)\b/i
const WORKSPACE_FILE_OR_ARTIFACT_RE =
  /(?:(?:^|[\s`"'(\[])(?:\/(?:app|tmp|var|etc|usr|home|opt|root|workspace|Users)\/|\.\.?\/|~\/)[A-Za-z0-9._/-]+|(?:^|[\s`"'(\[])(?:src|apps|packages|tests|test|scripts|docs|lib|bin|cmd|internal|pkg|config|public|server|client)\/[A-Za-z0-9._/-]+|\b[A-Za-z0-9._-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|c|cc|cpp|h|hpp|java|rb|sh|zsh|bash|sql|db|sqlite|json|jsonl|yaml|yml|toml|ini|cfg|conf|xml|html|css|scss|md|txt|csv|tsv|tex|pdf|log|env|lock|coax|metal|swift|kt|gradle|mk)\b|\b(?:Makefile|Dockerfile|CMakeLists\.txt|Cargo\.toml|package\.json|tsconfig\.json|output_data)\b)/i
const PURE_READONLY_QUERY_RE =
  /^\s*(?:(?:can|could|would)\s+(?:you|u)\s+|please\s+)?(?:explain|what\s+is|what\s+does|how\s+does|how\s+do|why\s+does|why\s+did|summarize|describe|tell\s+me|show\s+me)\b/i
const PURE_READONLY_AUDIT_RE =
  /^\s*(?:(?:can|could|would)\s+(?:you|u)\s+|please\s+)?(?:audit|inspect|inventory|review|analyze|analyse|check|design|specify|outline|plan|draft)\b/i
const PURE_READONLY_READ_THEN_PLAN_RE =
  /^\s*(?:please\s+)?read\b[^.\n]{0,220}[.\n]\s*(?:design|specify|outline|plan|draft|audit|review|analyze|analyse|explain|summarize|compare|write\s+(?:a|an)\s+(?:concrete\s+|standalone\s+|self-contained\s+)?(?:delegation|coexistence|execution|engineering|architecture|architectural|parallel)?\s*(?:plan|spec|dag|brief|instruction|report))\b/i
const EXPLICIT_MUTATION_OVERRIDE_RE =
  /\b(?:fix|edit|patch|modify|refactor|implement|create|write|update\s+(?:the|this|all)\b)\b/i
const EXPLICIT_READONLY_CONSTRAINT_RE =
  /\b(?:read-?only|do\s+not\s+(?:modify|edit|change|write|mutate|touch)|don't\s+(?:modify|edit|change|write|mutate|touch))\b/i
const NEGATED_OR_PLAN_MUTATION_PHRASE_RE =
  /\b(?:(?:do\s+not|don't|never|without)\s+(?:modify|edit|change|write|patch|fix|mutate)\b|(?:fix|patch|edit|implementation|remediation)\s+plan\b)/gi
const INLINE_CODE_OR_PATH_SPAN_RE =
  /`[^`]*`|(?:^|[\s"'(\[])(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g

export function isWorkspaceMutationGoal(input: {
  readonly goalPrompt: string
  readonly targetFiles?: ReadonlyArray<string> | undefined
  readonly checklistItemCount?: number | undefined
}): boolean {
  if (PURE_READONLY_QUERY_RE.test(input.goalPrompt)) return false
  if (EXPLICIT_READONLY_CONSTRAINT_RE.test(input.goalPrompt)) return false
  // Strip backticked identifiers and file paths (e.g. `apps/foo/build.sh`, `rename`) and
  // negated/plan-only mutation phrases so read-only audits never receive the coding contract.
  const proseWithoutCodeOrPaths = input.goalPrompt
    .replace(INLINE_CODE_OR_PATH_SPAN_RE, " ")
    .replace(NEGATED_OR_PLAN_MUTATION_PHRASE_RE, " ")
  if (!ACTIONABLE_IMPLEMENTATION_GOAL_RE.test(proseWithoutCodeOrPaths)) return false
  if (
    (PURE_READONLY_AUDIT_RE.test(input.goalPrompt) ||
      PURE_READONLY_READ_THEN_PLAN_RE.test(proseWithoutCodeOrPaths)) &&
    !EXPLICIT_MUTATION_OVERRIDE_RE.test(proseWithoutCodeOrPaths)
  ) {
    return false
  }
  return (
    (input.targetFiles?.length ?? 0) > 0 ||
    (input.checklistItemCount ?? 0) >= 2 ||
    WORKSPACE_FILE_OR_ARTIFACT_RE.test(input.goalPrompt)
  )
}

export const MAX_VERIFY_PRUNED_STDOUT_CHARS = 512

const CONTAINER_EXIT_HEADER_LINE_RE = /^\[container\s+[^\]]+\]\s+exit\s+-?\d+\s*\r?\n?/i

/**
 * Format a bounded `<= 512`-character pruned verification stdout snippet shared identically
 * between live `verifyTurnCompletionEffect` (`oa.zealot.verify`) and offline `v3.4` envelope
 * extraction so train/serve verification envelopes have zero schema or length skew.
 */
export function formatVerifyPrunedStdoutSnippet(
  prunedOutput: string | undefined,
  maxChars = MAX_VERIFY_PRUNED_STDOUT_CHARS
): string {
  const budget = Math.max(64, Math.floor(maxChars))
  const stripped = (prunedOutput ?? "")
    .replace(CONTAINER_EXIT_HEADER_LINE_RE, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (stripped.length === 0 || stripped === "(empty output)") {
    return "(empty stdout)"
  }
  if (stripped.length <= budget) {
    return stripped
  }
  const marker = "\n...[snip]...\n"
  const avail = Math.max(16, budget - marker.length)
  const headLen = Math.ceil(avail * 0.62)
  const tailLen = Math.max(0, avail - headLen)
  return `${stripped.slice(0, headLen)}${marker}${stripped.slice(stripped.length - tailLen)}`
}

export function verifyTurnCompletionEffect(input: {
  readonly goalPrompt: string
  readonly assistantText: string
  readonly editCount: number
  readonly editSummary?: string | undefined
  readonly hasUnverifiedEdits: boolean
  readonly checklistItemCount?: number | undefined
  readonly targetFiles?: ReadonlyArray<string> | undefined
  readonly hasComprehensiveSelftest?: boolean | undefined
  readonly selftestRejects?: number | undefined
  readonly verifyRejects?: number | undefined
  readonly system2Escalations?: number | undefined
  readonly latestVerification?:
    | {
        readonly command: string
        readonly exitCode: number
        readonly passed: boolean
        readonly maskedFailure: boolean
        readonly prunedOutput: string
      }
    | undefined
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<ZeratulVerifyVerdict> {
  return Effect.gen(function* () {
    // 1. Deterministic Layer-1 verification invariants ALWAYS dominate!
    if (
      input.latestVerification?.maskedFailure &&
      (input.editCount > 0 || isVerificationShellCommand(input.latestVerification.command))
    ) {
      return {
        allowStop: false,
        label: "REJECT_MASKED",
        directive: `Verification command \`${input.latestVerification.command}\` masked its exit status (\`|| true\` / \`exit 0\`). Re-run the real check without exit-code masking and fix any failures before finishing.`,
        latencyMs: 0,
        source: "layer1"
      }
    }

    if (input.latestVerification && !input.latestVerification.passed) {
      return {
        allowStop: false,
        label: "REJECT_FAILED",
        directive: `Latest verification command \`${input.latestVerification.command}\` failed (exit ${input.latestVerification.exitCode}). Fix the reported error and re-run verification before stopping.`,
        latencyMs: 0,
        source: "layer1"
      }
    }

    if (input.editCount > 0 && input.hasUnverifiedEdits) {
      return {
        allowStop: false,
        label: "REJECT_UNVERIFIED",
        directive:
          "Files were edited since the last passing verification check. Run the relevant test or typecheck command via `bash` to verify your changes before completing the turn.",
        latencyMs: 0,
        source: "layer1"
      }
    }

    const UNPARSED_TOOL_SPILL_RE =
      /(?:```(?:json|xml|tool_call)?\s*[\s\S]*?"(?:command|cmd|filePath|file_path|paths|tool_calls?|tool_name|function_name)"|\{\s*"(?:entries|thinking|tool_calls?|tool_name|function_name|command|filePath|file_path)"\s*:|<tool_call\b|<function=[A-Za-z0-9_.-]+>|\[Tool\]\s+[A-Za-z0-9_-]+\s*:|\*\*\s*Tool\s+(?:Call|Result)\s*:\s*[A-Za-z0-9_-]+)/i
    if (UNPARSED_TOOL_SPILL_RE.test(input.assistantText)) {
      return {
        allowStop: false,
        label: "REJECT_PREMATURE",
        directive:
          "Your last response wrote a raw JSON/XML tool block in plain text instead of invoking a native tool call, so NO command was executed. Invoke `bash`, `edit`, `write`, or `read` via native tool calling now.",
        latencyMs: 0,
        source: "layer1"
      }
    }

    const hasExplicitWorkspaceFileGoal = isWorkspaceMutationGoal({
      goalPrompt: input.goalPrompt,
      targetFiles: input.targetFiles,
      checklistItemCount: input.checklistItemCount
    })
    const isPureConversationalOrReadOnlyTurn =
      input.editCount === 0 &&
      input.latestVerification === undefined &&
      !hasExplicitWorkspaceFileGoal &&
      (input.checklistItemCount ?? 0) === 0 &&
      input.assistantText.trim().length > 0

    const PROSE_ACTION_INTENT_RE =
      /\b(?:i(?:'ll| will|\s+am\s+going\s+to|\s+need\s+to)|let(?:'s|\s+me)|first,\s+let\s+me|next,\s+i(?:'ll|\s+will)|now\s+let\s+me)\s+(?:apply|edit|fix|update|patch|modify|write|create|run|execute|verify|test|check|inspect|examine|investigate|extract|look|find|compile|build|install|parse|recover|start|configure|see)\b/i
    if (!isPureConversationalOrReadOnlyTurn && PROSE_ACTION_INTENT_RE.test(input.assistantText)) {
      return {
        allowStop: false,
        label: "REJECT_PREMATURE",
        directive:
          "You announced your next action in prose without invoking any tool. Call `bash`, `edit`, `write`, or `read` directly in this response — do not stop until the task is executed and verified.",
        latencyMs: 0,
        source: "layer1"
      }
    }

    if (input.editCount === 0 && hasExplicitWorkspaceFileGoal) {
      return {
        allowStop: false,
        label: "REJECT_PREMATURE",
        directive:
          "No workspace files or target outputs have been created or modified yet (EditEpoch: 0). Complete the required implementation/output files and verify them before finishing.",
        latencyMs: 0,
        source: "layer1"
      }
    }

    const prunedStdout512 = input.latestVerification
      ? formatVerifyPrunedStdoutSnippet(input.latestVerification.prunedOutput, MAX_VERIFY_PRUNED_STDOUT_CHARS)
      : ""

    if (
      input.latestVerification?.passed &&
      (input.verifyRejects ?? 0) < 2 &&
      (input.system2Escalations ?? 0) === 0
    ) {
      const hasUnhandledPythonTraceback =
        /Traceback \(most recent call last\):/.test(prunedStdout512) ||
        /^(?:ImportError|ModuleNotFoundError|SyntaxError|IndentationError|NameError|AttributeError|AssertionError):/m.test(
          prunedStdout512
        )
      if (hasUnhandledPythonTraceback) {
        return {
          allowStop: false,
          label: "REJECT_FAILED",
          directive: `Latest verification stdout contained an unhandled error despite exit 0:\n\`${prunedStdout512.slice(0, 260)}\`\nFix the underlying exception/export/assertion failure and re-verify cleanly before stopping.`,
          latencyMs: 0,
          source: "layer1"
        }
      }

      const isRecoveryGoal = /\b(?:recover|extract|restore|reconstruct)\b/i.test(input.goalPrompt)
      const reportsZeroRecovered =
        isRecoveryGoal &&
        /(?:^|\n)\s*(?:0|\[\]|\{\}|(?:count|recovered|rows|matches|items)\s*[:=]\s*0)\s*(?:$|\n)/i.test(
          prunedStdout512
        ) &&
        !/\b(?:[1-9]\d*)\s+(?:rows?|records?|items?|passwords?|entries|recovered)\b/i.test(
          prunedStdout512
        )
      if (reportsZeroRecovered) {
        return {
          allowStop: false,
          label: "REJECT_UNVERIFIED",
          directive: `Latest verification stdout reported 0 recovered records (\`${prunedStdout512.slice(0, 140)}\`). Inspect the raw source structure via a batch Python script, recover the actual records, and verify non-empty output before finishing.`,
          latencyMs: 0,
          source: "layer1"
        }
      }
    }

    if (
      (input.checklistItemCount ?? 0) >= 5 &&
      input.editCount > 0 &&
      (input.system2Escalations ?? 0) === 0 &&
      (input.selftestRejects ?? input.verifyRejects ?? 0) === 0 &&
      input.hasComprehensiveSelftest === false
    ) {
      const targetHint =
        input.targetFiles && input.targetFiles.length > 0
          ? ` (including ${input.targetFiles.slice(0, 4).join(", ")})`
          : ""
      return {
        allowStop: false,
        label: "REJECT_UNVERIFIED",
        directive: `Multi-requirement objective (${input.checklistItemCount} checklist items) requires ONE comprehensive self-test before completing. Write and execute \`bash /tmp/selftest_verify.sh\` (or \`python3 /tmp/selftest_verify.py\`) asserting every requirement, HTTP/CLI status code, log/file format, and target path${targetHint}, fix any failure, and ensure no test debris remains in the workspace.`,
        latencyMs: 0,
        source: "layer1"
      }
    }

    if (isPureConversationalOrReadOnlyTurn) {
      return {
        allowStop: true,
        label: "ACCEPT",
        latencyMs: 0,
        source: "layer1"
      }
    }

    if (!input.endpoint) {
      return {
        allowStop: true,
        label: "ACCEPT",
        latencyMs: 0,
        source: "layer1"
      }
    }

    const fetchImpl = input.fetchImpl ?? fetch
    const stateSummary = capForZealot(
      [
        `Goal: ${input.goalPrompt.slice(0, 600)}`,
        `Edits: ${input.editCount}`,
        ...(input.editSummary ? [`Edit summary: ${input.editSummary.slice(0, 320)}`] : []),
        input.latestVerification
          ? [
              `Last check: ${input.latestVerification.command} (exit ${input.latestVerification.exitCode})`,
              `Last stdout (<=512 chars): ${prunedStdout512}`
            ].join("\n")
          : "Last check: none",
        `Assistant reply: ${input.assistantText.slice(0, 900)}`
      ].join("\n")
    )

    const cartHit = yield* Effect.promise(() =>
      invokeCartridgeEndpointIfSupported(
        input.endpoint,
        "oa.zealot.verify.v2",
        { text: stateSummary },
        fetchImpl,
        550
      )
    )
    if (cartHit) {
      const upper = (cartHit.parsed.label ?? cartHit.parsed.verdict ?? "ACCEPT").toUpperCase()
      const pVerified = cartHit.parsed.probabilities?.["VERIFIED"]
      const isSemanticFalseGreen =
        (upper === "UNVERIFIED" || upper === "FAILED") &&
        pVerified !== undefined &&
        pVerified <= 0.06 &&
        (input.verifyRejects ?? 0) === 0 &&
        (input.system2Escalations ?? 0) === 0
      const isNeuralReject =
        upper.includes("REJECT") ||
        upper === "PREMATURE_STOP" ||
        ((upper === "UNVERIFIED" || upper === "FAILED") && !input.latestVerification?.passed)
      if (isSemanticFalseGreen || (isNeuralReject && (cartHit.parsed.confidence ?? 0) >= 0.85)) {
        return {
          allowStop: false,
          label: "REJECT_PREMATURE",
          directive: isSemanticFalseGreen
            ? "Zealot-Verify flagged a superficial smoke check (P(VERIFIED) <= 6%): required target deliverables, exports, or acceptance benchmarks have not been implemented and verified yet. Complete the full implementation and run a real behavioral check before stopping."
            : "Zealot-Verify flagged the response as incomplete relative to the goal. Complete remaining acceptance steps and verify before stopping.",
          latencyMs: cartHit.latencyMs,
          source: "cartridge"
        }
      }
      return {
        allowStop: true,
        label: "ACCEPT",
        latencyMs: cartHit.latencyMs,
        source: "cartridge"
      }
    }

    // Probe live `/v1/zealot/probe` on `psionic-zealot-gate-serve`
    const root = normalizeEndpointRoot(input.endpoint.baseUrl)
    if (input.endpoint.source !== "local" || isStrictLoopbackUrl(root)) {
      const probeRaw = yield* Effect.promise(() =>
        postJsonWithTimeout(
          `${root}/v1/zealot/probe`,
          { text: stateSummary },
          fetchImpl,
          500
        )
      )
      if (probeRaw && probeRaw.status >= 200 && probeRaw.status < 300) {
        const decoded = Schema.decodeUnknownOption(FlexibleZealotProbeJson)(probeRaw.text)
        if (Option.isSome(decoded)) {
          const gateVerdict = (
            decoded.value.gate?.verdict ??
            decoded.value.gate?.action ??
            "allow_stop"
          ).toLowerCase()
          const pPremature = decoded.value.gate?.p_premature_stop ?? 0
          if (
            (gateVerdict === "continue_loop" || pPremature >= 0.88) &&
            input.editCount > 0 &&
            !input.latestVerification
          ) {
            return {
              allowStop: false,
              label: "REJECT_PREMATURE",
              directive:
                "Zealot-Gate detected premature completion without verification evidence. Verify your edits before stopping.",
              latencyMs: decoded.value.latency_ms ?? probeRaw.elapsedMs,
              source: "systemone"
            }
          }
          return {
            allowStop: true,
            label: "ACCEPT",
            latencyMs: decoded.value.latency_ms ?? probeRaw.elapsedMs,
            source: "systemone"
          }
        }
      }
    }

    return {
      allowStop: true,
      label: "ACCEPT",
      latencyMs: 0,
      source: "layer1"
    }
  })
}

export function scrubEscalationBriefingEffect(input: {
  readonly text: string
  readonly endpoint?: DecisionEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<string> {
  return Effect.gen(function* () {
    let scrubbed = scrubSplitEgressText(input.text).text
    if (!input.endpoint || scrubbed.length === 0) return scrubbed
    const root = normalizeEndpointRoot(input.endpoint.baseUrl)
    if (input.endpoint.source === "local" && !isStrictLoopbackUrl(root)) return scrubbed
    const fetchImpl = input.fetchImpl ?? fetch
    const probeRaw = yield* Effect.promise(() =>
      postJsonWithTimeout(
        `${root}/v1/zealot/probe`,
        { text: capForZealot(scrubbed) },
        fetchImpl,
        450
      )
    )
    if (!probeRaw || probeRaw.status < 200 || probeRaw.status >= 300) {
      return scrubbed
    }
    const decoded = Schema.decodeUnknownOption(FlexibleZealotProbeJson)(probeRaw.text)
    if (Option.isNone(decoded) || !decoded.value.redact_spans) {
      return scrubbed
    }
    for (const span of decoded.value.redact_spans) {
      if (span.text && span.text.length >= 6) {
        scrubbed = scrubbed.split(span.text).join("[REDACTED]")
      }
    }
    return scrubbed
  })
}

function stripShellHeredocBodies(command: string): string {
  const lines = command.split(/\r?\n/)
  const kept: Array<string> = []
  const pending: Array<{ readonly delim: string; readonly stripTabs: boolean }> = []
  const HEREDOC_RE = /<<(-?)\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)"|\\([^\s;&|<>()]+)|([A-Za-z0-9_.-]+))/g

  for (const line of lines) {
    if (pending.length > 0) {
      const current = pending[0]!
      const candidate = current.stripTabs ? line.replace(/^\t+/, "") : line
      if (candidate.trim() === current.delim) {
        pending.shift()
      }
      continue
    }
    HEREDOC_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = HEREDOC_RE.exec(line)) !== null) {
      const stripTabs = match[1] === "-"
      const delim = match[2] ?? match[3] ?? match[4] ?? match[5] ?? ""
      if (delim.length > 0) {
        pending.push({ delim, stripTabs })
      }
    }
    kept.push(line)
  }
  return kept.join("\n")
}

function stripNonCommandQuotedPayloads(command: string): string {
  // Strip quoted commit messages / echo / printf / grep patterns so prose mentioning `tsc`,
  // `vitest`, or `typecheck` inside data strings is never misclassified as a verification run,
  // while keeping `bash -c "pytest"` / `sh -c "vitest"` intact.
  return command
    .replace(
      /(\b(?:git\s+commit\b[^\n;&|]*?(?:-m|--message)(?:=|\s+)))(?:"(?:\\.|[^"\\])*"|'(?:[^'])*')/g,
      "$1''"
    )
    .replace(
      /((?:^|[;&|]\s*|\n\s*)(?:echo|printf|grep|egrep|fgrep|rg)\b[^\n;&|]*?)(?:"(?:\\.|[^"\\])*"|'(?:[^'])*')/g,
      "$1''"
    )
}

export function isVerificationShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  const executableSurface = stripNonCommandQuotedPayloads(stripShellHeredocBodies(trimmed)).trim()
  if (executableSurface.length === 0) return false
  return /(?:\/tmp\/(?:selftest|verify|check_|test_)[A-Za-z0-9_.-]*|\b(?:vitest|jest|pytest|cargo\s+(?:test|check)|go\s+test|tsc\b|tsgo\b|typecheck|pnpm\s+(?:--dir\s+\S+\s+)?(?:test|check|verify|lint)|npm\s+test|bun\s+test|node\s+--test|make\s+(?:test|check)|nginx\s+-t\b|pdflatex\b|latexmk\b|gcov\b|python3?\s+\S*(?:benchmark|selftest|verify|test_)\S*\.py|(?:uv\s+)?pip3?\s+install\b[^\n;&|]*(?:--index-url(?:=|\s+)https?:\/\/(?:localhost|127\.0\.0\.1)\b|--find-links\b|--dry-run\b)))/.test(
    executableSurface
  )
}
