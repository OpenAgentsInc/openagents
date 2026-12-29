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
import { AsyncLocalStorage } from "node:async_hooks"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import {
  evaluateZealot96mCascadePolicy,
  shouldEscalateZealot96mToLarge,
  type Zealot96mProbeSnapshot,
  type ZealotCascadeDecisionReason
} from "../../sidecars/zealotCascadePolicy.ts"
import {
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneChoiceAnswer,
  type SystemOneNoulAnswer,
  type SystemOneQuestion
} from "../../providers/systemOneDecision.ts"
import { scrubSplitEgressText } from "../../sandbox/secretScrubber.ts"
import { detectIncompleteActionAnnouncement } from "./controllerGates.ts"
import {
  collapseWhitespace,
  extractAsciiWordsLower,
  extractFilePathsFromText,
  isAsciiDigit,
  isJsTsTestFilePath,
  isVerificationShellCommand as isVerificationShellCommandImpl,
  splitLines,
  stripBacktickSpans,
  stripTrailingSlashes,
  stripXmlTagBlocks
} from "./textAndShellSyntax.ts"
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
      probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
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

function collapseExcessBlankLines(text: string): string {
  const lines = splitLines(text)
  const out: Array<string> = []
  let blankRun = 0
  for (const line of lines) {
    if (line.length === 0) {
      blankRun += 1
      if (blankRun <= 1) out.push(line)
    } else {
      blankRun = 0
      out.push(line)
    }
  }
  return out.join("\n")
}

function isSkillsPreambleHeader(line: string): boolean {
  const l = line.trim().toLowerCase()
  return l.startsWith("## available skills") || l.startsWith("## skills")
}

function isSkillsPreambleMetaLine(line: string): boolean {
  const l = line.toLowerCase()
  if (
    l.startsWith("note:") ||
    l.startsWith("warning:") ||
    l.startsWith("invoke a skill") ||
    l.startsWith("call `skill(") ||
    l.startsWith("### skill") ||
    l.startsWith("### added") ||
    l.startsWith("### removed") ||
    l.startsWith("### updated")
  ) {
    return true
  }
  if (l.startsWith("r") && l.includes("=")) {
    const eq = l.indexOf("=")
    const left = l.slice(1, eq).trim()
    if (left.length > 0 && [...left].every((ch) => isAsciiDigit(ch.charCodeAt(0)))) {
      return l.slice(eq + 1).trim().length > 0
    }
  }
  return false
}

export function stripRouteGoalBoilerplate(
  rawPrompt: string,
  maxGoalChars = MAX_ROUTE_GOAL_CHARS
): string {
  const budget = Math.max(32, Math.min(MAX_ROUTE_GOAL_CHARS, Math.floor(maxGoalChars)))
  let text = stripXmlTagBlocks(rawPrompt, ["system-reminder"]).trim()
  const snapIdx = text.indexOf("[Step-0 Container Snapshot]")
  if (snapIdx >= 0) {
    text = text.slice(0, snapIdx).trim()
  }
  const taskIdx = text.indexOf("Task Instruction:")
  if (taskIdx >= 0) {
    text = text.slice(taskIdx + "Task Instruction:".length).trim()
  } else {
    const rawLines = splitLines(text)
    if (rawLines.length > 0 && isSkillsPreambleHeader(rawLines[0]!)) {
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
        if (isSkillsPreambleMetaLine(line)) {
          idx += 1
          continue
        }
        if (line.startsWith("- ") || line.startsWith("* ")) {
          sawItem = true
          idx += 1
          continue
        }
        break
      }
      const rest = rawLines.slice(idx).join("\n").trim()
      if (rest.length > 0) text = rest
    }
    text = splitLines(text)
      .filter((line) => {
        const trimmed = line.trim()
        return !ROUTE_HARNESS_BOILERPLATE_PREFIXES.some((p) => trimmed.startsWith(p))
      })
      .join("\n")
      .trim()
  }
  text = collapseExcessBlankLines(
    splitLines(text)
      .filter((line) => !line.trim().toLowerCase().startsWith("you have ") || !line.toLowerCase().includes("seconds to complete this task."))
      .join("\n")
  ).trim()
  if (text.length === 0) {
    text = collapseWhitespace(rawPrompt)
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
  const rawState = input.workingMemorySummary.replaceAll("\r\n", "\n").trim()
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
  let clean = stripTrailingSlashes(baseUrl.trim())
  if (clean.endsWith("/v1")) clean = clean.slice(0, -3)
  return clean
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

/**
 * Pure runtime-state offline route fallback (`#15161`): zero English-phrasing regexes.
 * Live routing runs on `oa.zealot.route.v2` / `oa.zealot.route-agy.v2` neural cartridges.
 */
export function classifyRouteDeterministic(input: {
  readonly prompt: string
  readonly consecutiveReadOnlyRounds: number
  readonly hasFailedVerification: boolean
  readonly roundsExecuted: number
}): ZeratulRouteDecision {
  if (input.roundsExecuted >= 4 && input.hasFailedVerification && input.consecutiveReadOnlyRounds >= 3) {
    return {
      route: "DEEP_FRONTIER",
      confidence: 0.78,
      recommendedEffort: "high",
      thrashRisk: 0.65,
      latencyMs: 0,
      source: "layer1"
    }
  }
  const hasFiles = extractFilePathsFromText(input.prompt).length > 0
  if (input.hasFailedVerification || hasFiles || input.roundsExecuted >= 1) {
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
  let text = stripXmlTagBlocks(rawPrompt, ["system-reminder"]).trim()
  const snapIdx = text.indexOf("[Step-0 Container Snapshot]")
  if (snapIdx >= 0) {
    text = text.slice(0, snapIdx).trim()
  }
  const taskIdx = text.indexOf("Task Instruction:")
  if (taskIdx >= 0) {
    text = text.slice(taskIdx + "Task Instruction:".length).trim()
  } else {
    text = splitLines(text)
      .filter((line) => {
        const trimmed = line.trim()
        return !ROUTE_HARNESS_BOILERPLATE_PREFIXES.some((p) => trimmed.startsWith(p))
      })
      .join("\n")
      .trim()
  }
  text = collapseExcessBlankLines(text).trim()
  if (text.length === 0) {
    text = collapseWhitespace(rawPrompt)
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

const LOW_SIGNAL_ROOT_FILES = new Set([
  "readme.md",
  "changelog.md",
  "license",
  "package-lock.json",
  "pnpm-lock.yaml"
])

function lexicalScoreCandidate(goal: string, cand: CandidateFileInput): number {
  const tokens = extractAsciiWordsLower(goal).filter((t) => t.length >= 3)
  if (tokens.length === 0) return 0.25
  const hayPath = cand.path.toLowerCase()
  const haySyms = cand.symbolSkeleton.toLowerCase()
  let hits = 0
  for (const tok of tokens) {
    if (hayPath.includes(tok)) hits += 2.0
    else if (haySyms.includes(tok)) hits += 1.0
  }
  const rootPenalty = LOW_SIGNAL_ROOT_FILES.has(hayPath) ? 0.25 : 1.0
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

const HIGH_SIGNAL_LOG_WORDS = new Set([
  "error", "fail", "failed", "failing", "exception", "panic", "fatal", "assert",
  "assertionerror", "typeerror", "syntaxerror", "referenceerror", "expected", "received"
])

function isHighSignalLogLine(line: string): boolean {
  const trimmed = line.trimStart()
  if (trimmed.startsWith("at ")) return true
  const lower = trimmed.toLowerCase()
  if (lower.includes("exit code") || lower.includes("err_")) return true
  // Check `:line:col` stack/diagnostic location
  const firstColon = trimmed.indexOf(":")
  if (firstColon > 0 && firstColon + 3 < trimmed.length && isAsciiDigit(trimmed.charCodeAt(firstColon + 1))) {
    const secondColon = trimmed.indexOf(":", firstColon + 1)
    if (secondColon > firstColon + 1 && isAsciiDigit(trimmed.charCodeAt(secondColon + 1))) {
      return true
    }
  }
  for (const w of extractAsciiWordsLower(trimmed)) {
    if (HIGH_SIGNAL_LOG_WORDS.has(w)) return true
    if ((w.startsWith("ts") || w.startsWith("e")) && w.length >= 5) {
      const rest = w.startsWith("ts") ? w.slice(2) : w.slice(1)
      if (rest.length === 4 && [...rest].every((ch) => isAsciiDigit(ch.charCodeAt(0)))) {
        return true
      }
    }
  }
  return false
}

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
    if (isHighSignalLogLine(lines[i]!)) {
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
  if (isJsTsTestFilePath(filePath, true)) return findings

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
    if (isJsTsTestFilePath(input.filePath, true)) {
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

export interface ZealotCascadeTelemetrySnapshot {
  readonly probe96mCalls: number
  readonly cascade350mCalls: number
  readonly cascade350mAdopted: number
  readonly cascade350mFallbacks: number
  readonly cascade96mSkipped: number
  readonly rejectedNonLoopbackUrls: number
  readonly lastDecisionReason?: ZealotCascadeDecisionReason | undefined
  readonly last350mVerdict?: string | undefined
}

interface MutableZealotCascadeTelemetry {
  probe96mCalls: number
  cascade350mCalls: number
  cascade350mAdopted: number
  cascade350mFallbacks: number
  cascade96mSkipped: number
  rejectedNonLoopbackUrls: number
  lastDecisionReason?: ZealotCascadeDecisionReason | undefined
  last350mVerdict?: string | undefined
}

interface ZealotCascadeScopeState {
  readonly zealot350mUrl: string | null | undefined
  readonly telemetry: MutableZealotCascadeTelemetry
}

const ZEALOT_350M_PROBE_TIMEOUT_MS = 250

const RECOGNIZED_ZEALOT_350M_GATE_VERDICTS = new Set([
  "allow_stop",
  "allow_continue",
  "nudge_unverified",
  "nudge_narration",
  "continue_loop",
  "one_shot_effort_boost",
  "wrap_up_selftest_thrash",
  "pause_blocked",
  "block_destructive"
])

function createMutableZealotCascadeTelemetry(): MutableZealotCascadeTelemetry {
  return {
    probe96mCalls: 0,
    cascade350mCalls: 0,
    cascade350mAdopted: 0,
    cascade350mFallbacks: 0,
    cascade96mSkipped: 0,
    rejectedNonLoopbackUrls: 0
  }
}

function snapshotZealotCascadeTelemetry(
  src: MutableZealotCascadeTelemetry
): ZealotCascadeTelemetrySnapshot {
  return {
    probe96mCalls: src.probe96mCalls,
    cascade350mCalls: src.cascade350mCalls,
    cascade350mAdopted: src.cascade350mAdopted,
    cascade350mFallbacks: src.cascade350mFallbacks,
    cascade96mSkipped: src.cascade96mSkipped,
    rejectedNonLoopbackUrls: src.rejectedNonLoopbackUrls,
    ...(src.lastDecisionReason !== undefined ? { lastDecisionReason: src.lastDecisionReason } : {}),
    ...(src.last350mVerdict !== undefined ? { last350mVerdict: src.last350mVerdict } : {})
  }
}

const globalZealotCascadeTelemetry: MutableZealotCascadeTelemetry =
  createMutableZealotCascadeTelemetry()

const zealotCascadeScopeAls = new AsyncLocalStorage<ZealotCascadeScopeState>()

function mutateZealotCascadeTelemetry(
  updater: (t: MutableZealotCascadeTelemetry) => void
): void {
  updater(globalZealotCascadeTelemetry)
  const scope = zealotCascadeScopeAls.getStore()
  if (scope) {
    updater(scope.telemetry)
  }
}

export function getZealotCascadeTelemetrySnapshot(): ZealotCascadeTelemetrySnapshot {
  return snapshotZealotCascadeTelemetry(globalZealotCascadeTelemetry)
}

export function resetZealotCascadeTelemetry(): void {
  globalZealotCascadeTelemetry.probe96mCalls = 0
  globalZealotCascadeTelemetry.cascade350mCalls = 0
  globalZealotCascadeTelemetry.cascade350mAdopted = 0
  globalZealotCascadeTelemetry.cascade350mFallbacks = 0
  globalZealotCascadeTelemetry.cascade96mSkipped = 0
  globalZealotCascadeTelemetry.rejectedNonLoopbackUrls = 0
  globalZealotCascadeTelemetry.lastDecisionReason = undefined
  globalZealotCascadeTelemetry.last350mVerdict = undefined
}

/**
 * Run an async trial/operation under a concurrency-safe per-trial Zealot 96M->350M cascade
 * override & telemetry scope (prevents `OA_ZEALOT_350M_URL` env races under `--concurrency > 1`).
 *
 * - `zealot350mUrl: null` explicitly disables 350M escalation inside this scope (champion arm).
 * - `zealot350mUrl: "http://127.0.0.1:18294"` pins 350M URL inside this scope (candidate arm).
 * - `zealot350mUrl: undefined` inherits `process.env.OA_ZEALOT_350M_URL`.
 */
export async function runWithZealotCascadeContext<T>(
  options: { readonly zealot350mUrl?: string | null | undefined },
  fn: () => Promise<T>
): Promise<{ readonly result: T; readonly telemetry: ZealotCascadeTelemetrySnapshot }> {
  const scope: ZealotCascadeScopeState = {
    zealot350mUrl: options.zealot350mUrl,
    telemetry: createMutableZealotCascadeTelemetry()
  }
  const result = await zealotCascadeScopeAls.run(scope, fn)
  return {
    result,
    telemetry: snapshotZealotCascadeTelemetry(scope.telemetry)
  }
}

function resolveValidatedZealot350mRoot(
  explicitUrl: string | null | undefined
): string | undefined {
  let raw: string | null | undefined
  if (explicitUrl !== undefined) {
    raw = explicitUrl
  } else {
    const scope = zealotCascadeScopeAls.getStore()
    if (scope && scope.zealot350mUrl !== undefined) {
      raw = scope.zealot350mUrl
    } else {
      raw = process.env["OA_ZEALOT_350M_URL"]
    }
  }
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const normalized = normalizeEndpointRoot(trimmed)
  if (!isStrictLoopbackUrl(normalized)) {
    mutateZealotCascadeTelemetry((t) => {
      t.rejectedNonLoopbackUrls += 1
    })
    return undefined
  }
  return normalized
}

export interface ZeratulVerifyCascadeMeta {
  readonly escalated: boolean
  readonly reason: ZealotCascadeDecisionReason
  readonly model350mCalled: boolean
  readonly model350mAdopted: boolean
  readonly verdict350m?: string | undefined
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
  readonly cascade?: ZeratulVerifyCascadeMeta | undefined
}

const READONLY_QUERY_PREFIXES: ReadonlyArray<string> = [
  "explain ", "what is ", "what does ", "how does ", "how do ", "why does ", "why did ",
  "summarize ", "describe ", "tell me ", "show me "
]

const READONLY_AUDIT_PREFIXES: ReadonlyArray<string> = [
  "audit ", "inspect ", "inventory ", "review ", "analyze ", "analyse ", "check ",
  "design ", "specify ", "outline ", "plan ", "draft "
]

const READONLY_CONSTRAINT_PHRASES: ReadonlyArray<string> = [
  "read-only", "readonly", "do not modify", "do not edit", "do not change",
  "do not write", "do not mutate", "do not touch", "don't modify", "don't edit",
  "don't change", "don't write", "don't mutate", "don't touch"
]

const IMPERATIVE_EDIT_VERBS = new Set([
  "fix", "implement", "create", "write", "recover", "compile", "build", "install",
  "configure", "optimize", "merge", "extract", "generate", "restore", "update",
  "patch", "modify", "start", "serve", "edit", "refactor"
])

const EXPLICIT_MUTATION_OVERRIDE_VERBS = new Set([
  "fix", "edit", "patch", "modify", "refactor", "implement", "create", "write"
])

export function isWorkspaceMutationGoal(input: {
  readonly goalPrompt: string
  readonly targetFiles?: ReadonlyArray<string> | undefined
  readonly checklistItemCount?: number | undefined
}): boolean {
  const lower = input.goalPrompt.trim().toLowerCase()
  if (lower.length === 0) return false
  if (READONLY_CONSTRAINT_PHRASES.some((p) => lower.includes(p))) return false

  let strippedLead = lower
  for (const polite of ["can you ", "could you ", "would you ", "please "]) {
    if (strippedLead.startsWith(polite)) {
      strippedLead = strippedLead.slice(polite.length).trimStart()
      break
    }
  }
  if (READONLY_QUERY_PREFIXES.some((p) => strippedLead.startsWith(p))) return false

  // Remove backticked code/path spans and file paths before checking verbs
  const prose = stripBacktickSpans(input.goalPrompt)
    .split(" ")
    .filter((tok) => !tok.includes("/"))
    .join(" ")
    .toLowerCase()
    .replaceAll("fix plan", " ")
    .replaceAll("patch plan", " ")
    .replaceAll("edit plan", " ")
    .replaceAll("implementation plan", " ")
    .replaceAll("remediation plan", " ")
  const words = extractAsciiWordsLower(prose)
  const hasEditVerb = words.some((w) => IMPERATIVE_EDIT_VERBS.has(w))
  if (!hasEditVerb) return false
  if (
    READONLY_AUDIT_PREFIXES.some((p) => strippedLead.startsWith(p)) &&
    !words.some((w) => EXPLICIT_MUTATION_OVERRIDE_VERBS.has(w))
  ) {
    return false
  }

  return (
    (input.targetFiles?.length ?? 0) > 0 ||
    (input.checklistItemCount ?? 0) >= 2 ||
    extractFilePathsFromText(input.goalPrompt).length > 0
  )
}

export const MAX_VERIFY_PRUNED_STDOUT_CHARS = 512

function stripContainerExitHeaderLine(text: string): string {
  const trimmed = text.trimStart()
  if (!trimmed.toLowerCase().startsWith("[container ")) return text
  const closeBracket = trimmed.indexOf("]")
  if (closeBracket < 0) return text
  const after = trimmed.slice(closeBracket + 1).trimStart()
  if (!after.toLowerCase().startsWith("exit ")) return text
  const nl = trimmed.indexOf("\n")
  return nl >= 0 ? trimmed.slice(nl + 1) : ""
}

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
  const stripped = collapseExcessBlankLines(
    stripContainerExitHeaderLine(prunedOutput ?? "")
  ).trim()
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

const UNPARSED_TOOL_SPILL_MARKERS: ReadonlyArray<string> = [
  "<tool_call",
  "<function=",
  "**tool call:",
  "**tool result:",
  "\"tool_calls\"",
  "\"tool_name\"",
  "\"function_name\""
]

function hasUnparsedToolSpill(text: string): boolean {
  const lower = text.toLowerCase()
  if (UNPARSED_TOOL_SPILL_MARKERS.some((m) => lower.includes(m))) return true
  if (lower.includes("[tool] ")) return true
  if (lower.includes("```json") || lower.includes("```tool_call") || lower.includes("```xml")) {
    if (
      lower.includes('"command"') ||
      lower.includes('"cmd"') ||
      lower.includes('"filepath"') ||
      lower.includes('"file_path"')
    ) {
      return true
    }
  }
  return false
}

const PYTHON_EXCEPTION_PREFIXES: ReadonlyArray<string> = [
  "ImportError:",
  "ModuleNotFoundError:",
  "SyntaxError:",
  "IndentationError:",
  "NameError:",
  "AttributeError:",
  "AssertionError:"
]

function hasUnhandledPythonException(stdout: string): boolean {
  if (stdout.includes("Traceback (most recent call last):")) return true
  for (const rawLine of splitLines(stdout)) {
    const line = rawLine.trimStart()
    if (PYTHON_EXCEPTION_PREFIXES.some((p) => line.startsWith(p))) return true
  }
  return false
}

const RECOVERY_VERBS = new Set(["recover", "extract", "restore", "reconstruct"])
const ZERO_OUTPUT_LINES = new Set(["0", "[]", "{}", "count: 0", "count=0", "recovered: 0", "rows: 0", "matches: 0", "items: 0"])

function reportsZeroRecoveredRows(goalPrompt: string, stdout: string): boolean {
  const goalWords = extractAsciiWordsLower(goalPrompt)
  if (!goalWords.some((w) => RECOVERY_VERBS.has(w))) return false
  const lines = splitLines(stdout).map((l) => l.trim().toLowerCase()).filter((l) => l.length > 0)
  return lines.some((l) => ZERO_OUTPUT_LINES.has(l))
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
  readonly zealot350mUrl?: string | null | undefined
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

    if (hasUnparsedToolSpill(input.assistantText)) {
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

    if (!isPureConversationalOrReadOnlyTurn && detectIncompleteActionAnnouncement(input.assistantText)) {
      return {
        allowStop: false,
        label: "REJECT_PREMATURE",
        directive:
          "You announced your next action in prose without invoking any tool. Call `bash`, `edit`, `write`, or `read` directly in this response — do not stop until the task is executed and verified.",
        latencyMs: 0,
        source: "layer1"
      }
    }

    if (
      !isPureConversationalOrReadOnlyTurn &&
      input.editCount === 0 &&
      hasExplicitWorkspaceFileGoal
    ) {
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
      if (hasUnhandledPythonException(prunedStdout512)) {
        return {
          allowStop: false,
          label: "REJECT_FAILED",
          directive: `Latest verification stdout contained an unhandled error despite exit 0:\n\`${prunedStdout512.slice(0, 260)}\`\nFix the underlying exception/export/assertion failure and re-verify cleanly before stopping.`,
          latencyMs: 0,
          source: "layer1"
        }
      }
      if (reportsZeroRecoveredRows(input.goalPrompt, prunedStdout512)) {
        return {
          allowStop: false,
          label: "REJECT_UNVERIFIED",
          directive: `Latest verification stdout reported 0 recovered records (\`${prunedStdout512.slice(0, 140)}\`). Inspect the raw source structure, recover the actual records, and verify non-empty output before finishing.`,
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

    const zealot350mRoot = resolveValidatedZealot350mRoot(input.zealot350mUrl)

    const cartHit = yield* Effect.promise(() =>
      invokeCartridgeEndpointIfSupported(
        input.endpoint,
        "oa.zealot.verify.v2",
        { text: stateSummary },
        fetchImpl,
        550
      )
    )
    let cartVerdict: ZeratulVerifyVerdict | undefined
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
        cartVerdict = {
          allowStop: false,
          label: "REJECT_PREMATURE",
          directive: isSemanticFalseGreen
            ? "Zealot-Verify flagged a superficial smoke check (P(VERIFIED) <= 6%): required target deliverables, exports, or acceptance benchmarks have not been implemented and verified yet. Complete the full implementation and run a real behavioral check before stopping."
            : "Zealot-Verify flagged the response as incomplete relative to the goal. Complete remaining acceptance steps and verify before stopping.",
          latencyMs: cartHit.latencyMs,
          source: "cartridge"
        }
      } else {
        cartVerdict = {
          allowStop: true,
          label: "ACCEPT",
          latencyMs: cartHit.latencyMs,
          source: "cartridge"
        }
      }
      // Preserve exact zero-overhead existing behavior when OA_ZEALOT_350M_URL is unset.
      if (!zealot350mRoot) {
        return cartVerdict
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
          const probe96 = decoded.value
          const lat96Ms = probe96.latency_ms ?? probeRaw.elapsedMs
          const gateVerdict = (
            probe96.gate?.verdict ??
            probe96.gate?.action ??
            "allow_stop"
          ).toLowerCase()
          const pPremature = probe96.gate?.p_premature_stop ?? 0
          const probe96Verdict: ZeratulVerifyVerdict =
            (gateVerdict === "continue_loop" || pPremature >= 0.88) &&
            input.editCount > 0 &&
            !input.latestVerification
              ? {
                  allowStop: false,
                  label: "REJECT_PREMATURE",
                  directive:
                    "Zealot-Gate detected premature completion without verification evidence. Verify your edits before stopping.",
                  latencyMs: lat96Ms,
                  source: "systemone"
                }
              : {
                  allowStop: true,
                  label: "ACCEPT",
                  latencyMs: lat96Ms,
                  source: "systemone"
                }

          if (zealot350mRoot) {
            const probe96Snapshot: Zealot96mProbeSnapshot = {
              conformal_decision: probe96.conformal_decision,
              gate: probe96.gate
                ? {
                    verdict: probe96.gate.verdict ?? probe96.gate.action,
                    probabilities: probe96.gate.probabilities
                  }
                : undefined,
              watchdog: probe96.watchdog
                ? {
                    verdict: probe96.watchdog.verdict ?? probe96.watchdog.state,
                    thrash_risk: probe96.watchdog.thrash_risk
                  }
                : undefined
            }
            const cascadeDecision = evaluateZealot96mCascadePolicy(probe96Snapshot)
            const escalateTo350m =
              cascadeDecision.escalate && shouldEscalateZealot96mToLarge(probe96Snapshot)
            mutateZealotCascadeTelemetry((t) => {
              t.probe96mCalls += 1
              t.lastDecisionReason = cascadeDecision.reason
            })

            if (escalateTo350m) {
              mutateZealotCascadeTelemetry((t) => {
                t.cascade350mCalls += 1
              })
              const probe350Raw = yield* Effect.promise(() =>
                postJsonWithTimeout(
                  `${zealot350mRoot}/v1/zealot/probe`,
                  { text: stateSummary },
                  fetchImpl,
                  ZEALOT_350M_PROBE_TIMEOUT_MS
                )
              )
              if (probe350Raw && probe350Raw.status >= 200 && probe350Raw.status < 300) {
                const decoded350 = Schema.decodeUnknownOption(FlexibleZealotProbeJson)(
                  probe350Raw.text
                )
                if (Option.isSome(decoded350)) {
                  const p350 = decoded350.value
                  const rawVerdict350 = (
                    p350.gate?.verdict ??
                    p350.gate?.action ??
                    ""
                  )
                    .trim()
                    .toLowerCase()
                  const conformal350 = (p350.conformal_decision ?? "").trim().toLowerCase()
                  const hasValid350Verdict =
                    conformal350 === "block_destructive" ||
                    RECOGNIZED_ZEALOT_350M_GATE_VERDICTS.has(rawVerdict350)
                  if (hasValid350Verdict) {
                    const verdict350 =
                      rawVerdict350.length > 0 ? rawVerdict350 : "block_destructive"
                    const pPremature350 = p350.gate?.p_premature_stop ?? 0
                    const totalLatencyMs = lat96Ms + (p350.latency_ms ?? probe350Raw.elapsedMs)
                    mutateZealotCascadeTelemetry((t) => {
                      t.cascade350mAdopted += 1
                      t.last350mVerdict = verdict350
                    })
                    const cascadeMeta: ZeratulVerifyCascadeMeta = {
                      escalated: true,
                      reason: cascadeDecision.reason,
                      model350mCalled: true,
                      model350mAdopted: true,
                      verdict350m: verdict350
                    }
                    if (
                      conformal350 === "block_destructive" ||
                      verdict350 === "block_destructive"
                    ) {
                      return {
                        allowStop: false,
                        label: "REJECT_FAILED",
                        directive:
                          "Zealot-Large-350M conformal cascade flagged a potentially destructive completion. Verify workspace integrity and resolve safety issues before stopping.",
                        latencyMs: totalLatencyMs,
                        source: "systemone",
                        cascade: cascadeMeta
                      }
                    }
                    const is350Intervention =
                      verdict350 === "nudge_unverified" ||
                      verdict350 === "nudge_narration" ||
                      verdict350 === "continue_loop" ||
                      verdict350 === "one_shot_effort_boost" ||
                      verdict350 === "wrap_up_selftest_thrash" ||
                      verdict350 === "pause_blocked" ||
                      pPremature350 >= 0.88
                    if (is350Intervention && (input.verifyRejects ?? 0) < 2) {
                      return {
                        allowStop: false,
                        label:
                          verdict350 === "nudge_unverified"
                            ? "REJECT_UNVERIFIED"
                            : "REJECT_PREMATURE",
                        directive:
                          verdict350 === "nudge_unverified"
                            ? "Zealot-Large-350M conformal cascade detected unverified deliverables. Run a real behavioral check verifying every acceptance requirement before stopping."
                            : `Zealot-Large-350M conformal cascade flagged incomplete completion (${verdict350}). Complete remaining requirements and verify cleanly before stopping.`,
                        latencyMs: totalLatencyMs,
                        source: "systemone",
                        cascade: cascadeMeta
                      }
                    }
                    return {
                      allowStop: true,
                      label: "ACCEPT",
                      latencyMs: totalLatencyMs,
                      source: "systemone",
                      cascade: cascadeMeta
                    }
                  }
                }
              }
              // Fail-safe fallback on 350M timeout, error, or malformed response.
              mutateZealotCascadeTelemetry((t) => {
                t.cascade350mFallbacks += 1
              })
              const fallbackVerdict = cartVerdict ?? probe96Verdict
              return {
                ...fallbackVerdict,
                cascade: {
                  escalated: true,
                  reason: cascadeDecision.reason,
                  model350mCalled: true,
                  model350mAdopted: false
                }
              }
            }

            mutateZealotCascadeTelemetry((t) => {
              t.cascade96mSkipped += 1
            })
            const skippedMeta: ZeratulVerifyCascadeMeta = {
              escalated: false,
              reason: cascadeDecision.reason,
              model350mCalled: false,
              model350mAdopted: false
            }
            if (cascadeDecision.reason === "conformal_block_destructive") {
              return {
                allowStop: false,
                label: "REJECT_FAILED",
                directive:
                  "Zealot-96M conformal gate blocked a potentially destructive completion. Verify workspace integrity and resolve safety issues before stopping.",
                latencyMs: lat96Ms,
                source: "systemone",
                cascade: skippedMeta
              }
            }
            const baseVerdict = cartVerdict ?? probe96Verdict
            return {
              ...baseVerdict,
              cascade: skippedMeta
            }
          }

          return probe96Verdict
        }
      }
    }

    if (cartVerdict) {
      return cartVerdict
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

export function isVerificationShellCommand(command: string): boolean {
  return isVerificationShellCommandImpl(command)
}
