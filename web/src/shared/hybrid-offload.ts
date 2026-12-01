import { Schema } from "effect"
import type { CloudChatEvent, CloudSyncEventInput } from "./cloud-wire.ts"

/**
 * Shared wire & domain contracts for ADE-6 (#54):
 *  - Hybrid Frontier + Local Open-Weight System-One Offloading (`Neon + Inkling` / Ollama / Pylon)
 *  - `Fire Loop` Early Unproductive-Run Stopping & Root-Cause Evidence Receipts
 *
 * Strictly zero X402 / micropayment concepts. Browser + Node safe.
 */

// ---- System-One Offload Contracts ----

export const SYSTEM_ONE_TASK_KINDS = [
  "slop_score",
  "email_triage",
  "prompt_suggestion",
  "grep_briefing",
  "intent_classify",
  "summary_compress",
  "conversation_title",
  "btw_question"
] as const

export const SystemOneTaskKind = Schema.Literals([...SYSTEM_ONE_TASK_KINDS])
export type SystemOneTaskKind = typeof SystemOneTaskKind.Type

export const LOCAL_GPU_RUNTIME_KINDS = [
  "ollama",
  "inkling",
  "vllm",
  "mlx",
  "llama_cpp"
] as const

export const LocalGpuRuntimeKind = Schema.Literals([...LOCAL_GPU_RUNTIME_KINDS])
export type LocalGpuRuntimeKind = typeof LocalGpuRuntimeKind.Type

export const LocalGpuRuntimeDiscovery = Schema.Struct({
  runtimeKind: LocalGpuRuntimeKind,
  baseUrl: Schema.String,
  models: Schema.Array(Schema.String),
  gpuLabel: Schema.String,
  available: Schema.Boolean,
  desktopHostId: Schema.optional(Schema.String),
  latencyMs: Schema.optional(Schema.Number),
  checkedAtMs: Schema.optional(Schema.Number)
})
export type LocalGpuRuntimeDiscovery = typeof LocalGpuRuntimeDiscovery.Type

export const OffloadPolicyConfig = Schema.Struct({
  enabled: Schema.Boolean,
  preferredLocalRuntimeId: Schema.optional(Schema.NullOr(Schema.String)),
  preferredPylonEndpoint: Schema.optional(Schema.NullOr(Schema.String)),
  offloadTaskKinds: Schema.Array(SystemOneTaskKind),
  maxLatencyMs: Schema.Number,
  fallbackToFrontier: Schema.Boolean,
  frontierBaselineCostPer1kMicros: Schema.Number,
  localCostPer1kMicros: Schema.Number
})
export type OffloadPolicyConfig = typeof OffloadPolicyConfig.Type

export const OffloadPolicyPatch = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  preferredLocalRuntimeId: Schema.optional(Schema.NullOr(Schema.String)),
  preferredPylonEndpoint: Schema.optional(Schema.NullOr(Schema.String)),
  offloadTaskKinds: Schema.optional(Schema.Array(SystemOneTaskKind)),
  maxLatencyMs: Schema.optional(Schema.Number),
  fallbackToFrontier: Schema.optional(Schema.Boolean),
  frontierBaselineCostPer1kMicros: Schema.optional(Schema.Number),
  localCostPer1kMicros: Schema.optional(Schema.Number)
})
export type OffloadPolicyPatch = typeof OffloadPolicyPatch.Type

export const DEFAULT_OFFLOAD_POLICY_CONFIG: OffloadPolicyConfig = {
  enabled: false,
  preferredLocalRuntimeId: null,
  preferredPylonEndpoint: null,
  offloadTaskKinds: [...SYSTEM_ONE_TASK_KINDS],
  maxLatencyMs: 2_500,
  fallbackToFrontier: true,
  frontierBaselineCostPer1kMicros: 15_000, // $0.015 per 1k tokens
  localCostPer1kMicros: 0
}

export const OffloadRouteTarget = Schema.Literals([
  "local_open_weight",
  "pylon_gpu",
  "frontier"
])
export type OffloadRouteTarget = typeof OffloadRouteTarget.Type

export const OffloadDecision = Schema.Struct({
  taskKind: SystemOneTaskKind,
  routedTo: OffloadRouteTarget,
  targetRuntimeId: Schema.String,
  modelLabel: Schema.String,
  reason: Schema.String,
  fallbackUsed: Schema.Boolean,
  estimatedTokens: Schema.Number,
  estimatedSavedUsdMicros: Schema.Number,
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  baseUrl: Schema.optional(Schema.NullOr(Schema.String)),
  decidedAtMs: Schema.Number
})
export type OffloadDecision = typeof OffloadDecision.Type

export const OffloadSavingsTaskBreakdown = Schema.Struct({
  taskKind: SystemOneTaskKind,
  offloadedCalls: Schema.Number,
  frontierFallbackCalls: Schema.Number,
  tokensOffloaded: Schema.Number,
  savedUsdMicros: Schema.Number
})
export type OffloadSavingsTaskBreakdown = typeof OffloadSavingsTaskBreakdown.Type

export const OffloadSavingsSummary = Schema.Struct({
  accountId: Schema.String,
  totalSubTasks: Schema.Number,
  offloadedCalls: Schema.Number,
  localOpenWeightCalls: Schema.Number,
  pylonGpuCalls: Schema.Number,
  frontierCalls: Schema.Number,
  frontierFallbackCalls: Schema.Number,
  totalTokensOffloaded: Schema.Number,
  totalEstimatedSavedUsdMicros: Schema.Number,
  offloadRatePct: Schema.Number,
  byTaskKind: Schema.Array(OffloadSavingsTaskBreakdown),
  updatedAtMs: Schema.Number
})
export type OffloadSavingsSummary = typeof OffloadSavingsSummary.Type

// ---- Fire Loop Early Failure Stopping Contracts ----

export const FIRE_LOOP_TRIGGER_KINDS = [
  "repeated_tool_failure",
  "circular_actions",
  "zero_progress",
  "token_burn_spike"
] as const

export const FireLoopTriggerKind = Schema.Literals([...FIRE_LOOP_TRIGGER_KINDS])
export type FireLoopTriggerKind = typeof FireLoopTriggerKind.Type

export const FireLoopConfig = Schema.Struct({
  enabled: Schema.Boolean,
  maxRepeatedToolFailures: Schema.Number,
  maxCircularActionCycles: Schema.Number,
  maxZeroProgressTurns: Schema.Number,
  maxTokenVelocityPerMin: Schema.Number,
  tokenCostPer1kMicros: Schema.optional(Schema.Number)
})
export type FireLoopConfig = typeof FireLoopConfig.Type

export const DEFAULT_FIRE_LOOP_CONFIG: FireLoopConfig = {
  enabled: true,
  maxRepeatedToolFailures: 3,
  maxCircularActionCycles: 3,
  maxZeroProgressTurns: 4,
  maxTokenVelocityPerMin: 24_000,
  tokenCostPer1kMicros: 15_000
}

export const FireLoopVerdict = Schema.Struct({
  shouldHalt: Schema.Boolean,
  triggerKind: Schema.NullOr(FireLoopTriggerKind),
  summary: Schema.String,
  rootCause: Schema.String,
  suggestedNextStep: Schema.String,
  evidence: Schema.Array(Schema.String),
  tokensBurned: Schema.Number,
  estimatedCostUsdMicros: Schema.Number,
  estimatedSavedUsdMicros: Schema.optional(Schema.Number)
})
export type FireLoopVerdict = typeof FireLoopVerdict.Type

// ---- Canonical Event Wire Helpers (`fire_loop_halt`) ----

export const FIRE_LOOP_HALT_EVENT_TYPE = "fire_loop_halt"

export const encodeFireLoopHaltCloudEvent = (
  verdict: FireLoopVerdict,
  opts?: { readonly createdAtMs?: number | undefined }
): CloudSyncEventInput => ({
  kind: "unknown",
  toolName: FIRE_LOOP_HALT_EVENT_TYPE,
  toolArgs: JSON.stringify(verdict),
  text: verdict.summary,
  failed: true,
  stopReason: FIRE_LOOP_HALT_EVENT_TYPE,
  createdAtMs: opts?.createdAtMs ?? Date.now()
})

export const decodeFireLoopHaltCloudEvent = (
  ev: Pick<CloudChatEvent, "kind" | "toolName" | "toolArgs" | "stopReason">
): FireLoopVerdict | null => {
  if (
    ev.stopReason !== FIRE_LOOP_HALT_EVENT_TYPE &&
    ev.toolName !== FIRE_LOOP_HALT_EVENT_TYPE
  ) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(ev.toolArgs)
    const decoded = Schema.decodeUnknownSync(FireLoopVerdict)(parsed)
    return decoded
  } catch {
    return null
  }
}

// ---- Normalization, Cost Math, and Desktop Capability Codec Helpers ----

const clampInt = (
  val: number | undefined,
  fallback: number,
  min: number,
  max: number
): number => {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback
  return Math.max(min, Math.min(max, Math.round(val)))
}

const sanitizeOptionalStringOrNull = (
  val: string | null | undefined,
  fallback: string | null | undefined,
  maxLen = 256
): string | null => {
  if (val === undefined) return fallback ?? null
  if (val === null) return null
  const trimmed = val.trim().slice(0, maxLen)
  return trimmed.length > 0 ? trimmed : null
}

const isSystemOneTaskKind = (raw: string): raw is SystemOneTaskKind =>
  (SYSTEM_ONE_TASK_KINDS as ReadonlyArray<string>).includes(raw)

export const normalizeOffloadPolicy = (
  base: OffloadPolicyConfig,
  patch?: OffloadPolicyPatch | undefined
): OffloadPolicyConfig => {
  const rawKinds = patch?.offloadTaskKinds ?? base.offloadTaskKinds
  const dedupedKinds: Array<SystemOneTaskKind> = []
  for (const kind of rawKinds) {
    if (isSystemOneTaskKind(kind) && !dedupedKinds.includes(kind)) {
      dedupedKinds.push(kind)
    }
  }
  const preferredLocalRuntimeId = sanitizeOptionalStringOrNull(
    patch?.preferredLocalRuntimeId,
    base.preferredLocalRuntimeId
  )
  const preferredPylonEndpoint = sanitizeOptionalStringOrNull(
    patch?.preferredPylonEndpoint,
    base.preferredPylonEndpoint,
    512
  )
  return {
    enabled: patch?.enabled ?? base.enabled,
    preferredLocalRuntimeId,
    preferredPylonEndpoint,
    offloadTaskKinds: dedupedKinds,
    maxLatencyMs: clampInt(patch?.maxLatencyMs, base.maxLatencyMs, 50, 60_000),
    fallbackToFrontier: patch?.fallbackToFrontier ?? base.fallbackToFrontier,
    frontierBaselineCostPer1kMicros: clampInt(
      patch?.frontierBaselineCostPer1kMicros,
      base.frontierBaselineCostPer1kMicros,
      0,
      10_000_000
    ),
    localCostPer1kMicros: clampInt(
      patch?.localCostPer1kMicros,
      base.localCostPer1kMicros,
      0,
      10_000_000
    )
  }
}

export const normalizeFireLoopConfig = (
  base: FireLoopConfig = DEFAULT_FIRE_LOOP_CONFIG,
  patch?: Partial<FireLoopConfig> | undefined
): FireLoopConfig => ({
  enabled: patch?.enabled ?? base.enabled,
  maxRepeatedToolFailures: clampInt(
    patch?.maxRepeatedToolFailures,
    base.maxRepeatedToolFailures,
    2,
    25
  ),
  maxCircularActionCycles: clampInt(
    patch?.maxCircularActionCycles,
    base.maxCircularActionCycles,
    2,
    20
  ),
  maxZeroProgressTurns: clampInt(
    patch?.maxZeroProgressTurns,
    base.maxZeroProgressTurns,
    2,
    25
  ),
  maxTokenVelocityPerMin: clampInt(
    patch?.maxTokenVelocityPerMin,
    base.maxTokenVelocityPerMin,
    1_000,
    1_000_000
  ),
  tokenCostPer1kMicros: clampInt(
    patch?.tokenCostPer1kMicros,
    base.tokenCostPer1kMicros ?? DEFAULT_FIRE_LOOP_CONFIG.tokenCostPer1kMicros ?? 15_000,
    0,
    10_000_000
  )
})

export const computeEstimatedSavedUsdMicros = (input: {
  readonly estimatedTokens: number
  readonly frontierBaselineCostPer1kMicros: number
  readonly targetCostPer1kMicros: number
}): number => {
  const safeTokens = Math.max(0, Number.isFinite(input.estimatedTokens) ? input.estimatedTokens : 0)
  const deltaPer1k = Math.max(
    0,
    input.frontierBaselineCostPer1kMicros - input.targetCostPer1kMicros
  )
  return Math.round((safeTokens / 1000) * deltaPer1k)
}

export const formatUsdMicros = (micros: number): string => {
  const safe = Math.max(0, Number.isFinite(micros) ? micros : 0)
  if (safe === 0) return "$0.00"
  const dollars = safe / 1_000_000
  if (dollars < 0.01) {
    return `$${dollars.toFixed(4)}`
  }
  return `$${dollars.toFixed(2)}`
}

export const formatCompactTokens = (tokens: number): string => {
  const safe = Math.max(0, Math.round(Number.isFinite(tokens) ? tokens : 0))
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M tok`
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k tok`
  return `${safe} tok`
}

export const fireLoopTriggerLabel = (triggerKind: FireLoopTriggerKind | null): string => {
  switch (triggerKind) {
    case "repeated_tool_failure":
      return "Repeated tool failure"
    case "circular_actions":
      return "Circular action cycle"
    case "zero_progress":
      return "Zero-progress loop"
    case "token_burn_spike":
      return "Token burn spike"
    case null:
      return "Run guard"
  }
}

export const LOCAL_LLM_CAPABILITY_PREFIX = "local_llm:v1:"

const isLocalGpuRuntimeKind = (raw: string): raw is LocalGpuRuntimeKind =>
  (LOCAL_GPU_RUNTIME_KINDS as ReadonlyArray<string>).includes(raw)

/**
 * Decodes passive `local_llm:v1:<runtimeKind>|<baseUrl>|<gpuLabel>|<model1,model2>`
 * tags advertised in desktop host bridge heartbeats.
 */
export const parseLocalModelCapabilityTags = (
  capabilities: ReadonlyArray<string> | undefined,
  desktopHostId?: string | undefined
): ReadonlyArray<LocalGpuRuntimeDiscovery> => {
  const out: Array<LocalGpuRuntimeDiscovery> = []
  for (const raw of capabilities ?? []) {
    if (typeof raw !== "string" || !raw.startsWith(LOCAL_LLM_CAPABILITY_PREFIX)) continue
    const body = raw.slice(LOCAL_LLM_CAPABILITY_PREFIX.length)
    const [rawKind, rawBaseUrl, rawGpuLabel, rawModels] = body.split("|")
    const kind = (rawKind ?? "").trim().toLowerCase()
    const baseUrl = (rawBaseUrl ?? "").trim()
    const gpuLabel = (rawGpuLabel ?? "").trim() || "Local GPU"
    if (!isLocalGpuRuntimeKind(kind) || baseUrl.length === 0) continue
    const models = (rawModels ?? "")
      .split(",")
      .map((m) => m.trim())
      .filter((m) => m.length > 0)
    out.push({
      runtimeKind: kind,
      baseUrl,
      models,
      gpuLabel,
      available: models.length > 0,
      ...(desktopHostId !== undefined ? { desktopHostId } : {})
    })
  }
  return out
}

// ---- Electron Local Psionic Loopback Discovery & Live /health Probe ----

export interface LocalPsionicEndpointInfo {
  readonly baseUrl: string
  readonly modelLabel?: string | undefined
  readonly gpuLabel?: string | undefined
  readonly psionicLocalModels?: boolean | undefined
  readonly desktopHostId?: string | undefined
}

export interface PsionicHealthProbeResult {
  readonly ok: boolean
  readonly busy: boolean
  readonly engine: string | null
  readonly model: string | null
  readonly ctx: number | null
  readonly latencyMs: number
  readonly reason?: string | undefined
}

const ACCEPTED_PSIONIC_HEALTH_ENGINES = new Set(["psionic-metal", "psionic-cuda"])

export const isLoopbackPsionicUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== "http:") return false
    const host = parsed.hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]"
  } catch {
    return false
  }
}

export const normalizeLoopbackPsionicBaseUrl = (raw: string): string | null => {
  if (!isLoopbackPsionicUrl(raw)) return null
  const trimmed = raw.trim().replace(/\/+$/, "")
  return trimmed.endsWith("/v1") ? trimmed.slice(0, -3) : trimmed
}

/**
 * Checks live `GET /health` on a loopback `psionic-inkling-serve` instance (`status === "ok"`
 * and `busy === false`) within a strict timeout so System-One offload falls back immediately
 * to Cloud Neon whenever the local server is stopped, unreachable, or busy.
 */
export const probeLocalPsionicHealth = async (
  baseUrl: string,
  opts?: {
    readonly fetchFn?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
  }
): Promise<PsionicHealthProbeResult> => {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now()
  const elapsedMs = () =>
    Math.max(
      0,
      Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt)
    )

  const cleanBase = normalizeLoopbackPsionicBaseUrl(baseUrl)
  if (cleanBase === null) {
    return {
      ok: false,
      busy: false,
      engine: null,
      model: null,
      ctx: null,
      latencyMs: elapsedMs(),
      reason: `Local Psionic endpoint "${baseUrl}" is not a loopback http:// URL.`
    }
  }

  const fetchImpl = opts?.fetchFn ?? fetch
  const timeoutMs = Math.max(50, Math.min(10_000, Math.round(opts?.timeoutMs ?? 750)))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetchImpl(`${cleanBase}/health`, {
      method: "GET",
      signal: controller.signal
    })
    const latencyMs = elapsedMs()
    if (!res.ok) {
      return {
        ok: false,
        busy: false,
        engine: null,
        model: null,
        ctx: null,
        latencyMs,
        reason: `Local Psionic /health returned HTTP ${res.status}.`
      }
    }
    const body = (await res.json()) as Record<string, unknown>
    const status = typeof body["status"] === "string" ? body["status"] : ""
    const engine = typeof body["engine"] === "string" ? body["engine"] : ""
    if (status !== "ok" || !ACCEPTED_PSIONIC_HEALTH_ENGINES.has(engine)) {
      return {
        ok: false,
        busy: false,
        engine: engine || null,
        model: null,
        ctx: null,
        latencyMs,
        reason: `Local Psionic /health reported unexpected status/engine (${status || "unknown"}/${engine || "unknown"}).`
      }
    }
    const busy = body["busy"] === true
    const model = typeof body["model"] === "string" && body["model"].trim().length > 0 ? body["model"].trim() : null
    const ctx = typeof body["ctx"] === "number" && Number.isFinite(body["ctx"]) ? body["ctx"] : null
    return {
      ok: true,
      busy,
      engine,
      model,
      ctx,
      latencyMs,
      ...(busy ? { reason: "Local Psionic server is currently busy." } : {})
    }
  } catch {
    return {
      ok: false,
      busy: false,
      engine: null,
      model: null,
      ctx: null,
      latencyMs: elapsedMs(),
      reason: `Local Psionic server at ${cleanBase} is stopped or unreachable.`
    }
  } finally {
    clearTimeout(timer)
  }
}
