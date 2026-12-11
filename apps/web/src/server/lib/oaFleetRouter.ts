/**
 * Unified `oa-fleet-router` v0 (`IE-13` / TPU Milestone `M3` — `openagents#14647`).
 *
 * Mirrors the `#authority` invariants in `runtime/gateway/fleet-router-policy.coax`:
 *   1. Hard Privacy & Context Steering: `--zdr`, `@tier:tee` (or higher than `private`),
 *      `confidential/psionic-qwen4`, and `> 32,768`-token prompts route strictly to
 *      hardware-attested Confidential GPU replicas (`oa-conf-h100-*`, `oa-conf-g4-*`)
 *      and NEVER leak to non-TEE Cloud TPU slices.
 *   2. Standard Non-TEE Routing (`<= 32K`): Routes to `oa-serve-us` (`v5litepod-8`,
 *      `$1.64/1M`) first, spills over to `oa-serve-asia` (`v6e-8`, `< 35s` dual-mode flip)
 *      on slot saturation (`>= 85%`), queue backpressure, sustained `60s` high load,
 *      backfill wake, or `>= 2` failed `5s` health probes, and absorbs `req#1` wake turns
 *      onto Confidential GPU replicas when TPUs are flipping (`0` dropped requests).
 *   3. Sticky KV-Prefix + LoRA Affinity: Uses `HMAC-SHA256(tenantSalt, prefixBlocks[0..3])`
 *      with Rendezvous consistent hashing (and deterministic Canary weight bucketing for
 *      `IE-14` `5% -> 25% -> 50% -> 100%` rollouts) to keep multi-turn coding chats on warm
 *      `G1` VRAM / HBM nodes unless queue wait delta exceeds `250 ms`.
 *   4. Token-Weighted Queue Backpressure: Scores candidate replicas by
 *      `(inflightPrefillTokens + 4 * activeDecodeSlots) / capacity` and estimated millisecond
 *      wait `(inflightPrefillTokens * 1000 / prefillTps) + decodePenalty + queuePenalty + coldLora`.
 */
import crypto from "node:crypto"
import { Duration, Effect } from "effect"
import type { MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"

export const FLEET_TPU_MAX_CTX_TOKENS = 32_768
export const FLEET_GPU_MAX_CTX_TOKENS = 1_048_576
export const DEFAULT_MAX_AFFINITY_WAIT_MS = 250
export const COLD_LORA_RELOAD_PENALTY_MS = 2_150
export const DEFAULT_US_QUEUE_SPILLOVER_THRESHOLD = 8
export const DEFAULT_HEALTH_POLL_INTERVAL_MS = 5_000
export const ASIA_CALM_DRAIN_HYSTERESIS_SEC = 600
export const US_SUSTAINED_HIGH_LOAD_SEC = 60

export type FleetBackendTier = "tee_gpu" | "tpu_us" | "tpu_asia"
export type FleetGpuProfile = "h100-tdx" | "g4-sev"
export type FleetRequestPriority =
  | "P0_interactive_paid"
  | "P1_interactive_spillover"
  | "P2_surgical_lora_train"
  | "P3_offline_eval_rsi"

export type AsiaSupervisorMode =
  | "TRAIN_PRIMARY"
  | "WAKING_SPILLOVER"
  | "SERVE_SPILLOVER"

export interface FleetBackendConfig {
  readonly id: string
  readonly tier: FleetBackendTier
  readonly chatCompletionsUrl: string
  readonly healthUrl: string
  readonly metricsUrl: string
  readonly token: string
  readonly zone: string
  readonly gpuProfile?: FleetGpuProfile | undefined
  readonly canaryWeight: number
  readonly maxSlots: number
  readonly prefillTps: number
  readonly decodeSlotWeightMs: number
  readonly queuePenaltyMs: number
}

export interface FleetBackendRuntimeState {
  healthy: boolean
  unhealthySinceMs: number | null
  consecutiveFailures: number
  reportedActiveSlots: number
  reportedMaxSlots: number
  reportedQueueDepth: number
  reportedP95TtftMs: number
  wakingFromBackfill: boolean
  asiaServeReady: boolean
  warmLoras: Set<string>
  inflightPrefillTokens: number
  inflightDecodeSlots: number
  lastHealthCheckMs: number
}

export interface FleetRouterSelectInput {
  readonly requireTee: boolean
  readonly effectiveMinTier: MeshPrivacyTier
  readonly estimatedPromptTokens: number
  readonly affinityKey: string
  readonly requestedLoraId?: string | undefined
  readonly priority?: FleetRequestPriority | undefined
  readonly preferredZone?: string | undefined
}

export interface SelectedFleetCandidate {
  readonly backend: FleetBackendConfig
  readonly servedTier: MeshPrivacyTier
  readonly teeHeaderValue: string | null
  readonly tokenLoadRatio: number
  readonly estimatedWaitMs: number
  readonly stickyHit: boolean
  readonly routeReason:
    | "tee_sticky"
    | "tee_canary_weighted"
    | "tee_least_loaded"
    | "tpu_us_primary"
    | "tpu_asia_spillover"
    | "tee_wake_absorption"
}

export interface FleetRoutePlan {
  readonly ok: boolean
  readonly candidates: ReadonlyArray<SelectedFleetCandidate>
  readonly asiaMode: AsiaSupervisorMode
  readonly spilloverActive: boolean
  readonly errorCode?: "inference_not_configured" | "priority_rejected" | "context_exceeded" | undefined
  readonly errorMessage?: string | undefined
}

export interface InflightTurnLease {
  readonly backendId: string
  readonly markFirstToken: () => void
  readonly release: (outcome: { readonly ok: boolean; readonly status: number }) => void
}

const normalizeChatCompletionsUrl = (rawUrl: string): string => {
  const stripped = rawUrl.trim().replace(/\/+$/, "")
  if (stripped.endsWith("/chat/completions")) return stripped
  if (stripped.endsWith("/v1")) return `${stripped}/chat/completions`
  return `${stripped}/v1/chat/completions`
}

const deriveBaseOriginEndpoint = (chatCompletionsUrl: string, suffix: string): string => {
  const idx = chatCompletionsUrl.indexOf("/v1/chat/completions")
  if (idx !== -1) {
    return `${chatCompletionsUrl.slice(0, idx)}${suffix}`
  }
  const url = new URL(chatCompletionsUrl)
  return `${url.origin}${suffix}`
}

/**
 * Pure `#authority` mirror of `fr_node_admits` (`runtime/gateway/fleet-router-policy.coax`).
 */
export const fleetNodeAdmitsRequest = (input: {
  readonly nodeTier: FleetBackendTier
  readonly healthy: boolean
  readonly requireTee: boolean
  readonly estimatedCtx: number
  readonly priority: FleetRequestPriority
}): boolean => {
  if (!input.healthy || input.estimatedCtx < 0) return false
  if (
    input.priority !== "P0_interactive_paid" &&
    input.priority !== "P1_interactive_spillover"
  ) {
    return false
  }
  if (input.nodeTier === "tee_gpu") {
    return input.estimatedCtx <= FLEET_GPU_MAX_CTX_TOKENS
  }
  if (input.nodeTier === "tpu_us" || input.nodeTier === "tpu_asia") {
    return !input.requireTee && input.estimatedCtx <= FLEET_TPU_MAX_CTX_TOKENS
  }
  return false
}

/**
 * Pure `#authority` mirror of `fr_asia_should_spillover`.
 */
export const shouldAsiaSpillover = (input: {
  readonly usHealthy: boolean
  readonly usConsecFailures: number
  readonly usWakingFromBackfill: boolean
  readonly usLoadPct: number
  readonly usQueueDepth: number
  readonly queueThreshold: number
  readonly usSustainedHighSec: number
}): boolean => {
  if (!input.usHealthy || input.usConsecFailures >= 2 || input.usWakingFromBackfill) {
    return true
  }
  if (input.usLoadPct >= 85 || input.usSustainedHighSec >= US_SUSTAINED_HIGH_LOAD_SEC) {
    return true
  }
  return input.queueThreshold > 0 && input.usQueueDepth > input.queueThreshold
}

/**
 * Pure `#authority` mirror of `fr_asia_next_mode`.
 */
export const nextAsiaSupervisorMode = (input: {
  readonly currentMode: AsiaSupervisorMode
  readonly spilloverNeeded: boolean
  readonly asiaServeReady: boolean
  readonly calmSec: number
  readonly usLoadPct: number
  readonly usP95TtftMs: number
}): AsiaSupervisorMode => {
  if (input.spilloverNeeded) {
    return input.asiaServeReady ? "SERVE_SPILLOVER" : "WAKING_SPILLOVER"
  }
  if (input.currentMode === "TRAIN_PRIMARY") return "TRAIN_PRIMARY"
  if (
    input.calmSec >= ASIA_CALM_DRAIN_HYSTERESIS_SEC &&
    input.usLoadPct <= 40 &&
    input.usP95TtftMs < 350
  ) {
    return "TRAIN_PRIMARY"
  }
  return input.asiaServeReady ? "SERVE_SPILLOVER" : "WAKING_SPILLOVER"
}

/**
 * Pure `#authority` mirror of `fr_replica_wait_ms`.
 */
export const computeReplicaWaitMs = (input: {
  readonly inflightPrefillTokens: number
  readonly prefillTps: number
  readonly activeDecodeSlots: number
  readonly decodeSlotWeightMs: number
  readonly queueDepth: number
  readonly queuePenaltyMs: number
  readonly needsLora: boolean
  readonly loraWarm: boolean
}): number => {
  const tok = Math.max(0, Math.trunc(input.inflightPrefillTokens))
  const tps = input.prefillTps > 0 ? Math.trunc(input.prefillTps) : 1_000
  const dec =
    Math.max(0, Math.trunc(input.activeDecodeSlots)) *
    Math.max(0, Math.trunc(input.decodeSlotWeightMs))
  const queue =
    Math.max(0, Math.trunc(input.queueDepth)) * Math.max(0, Math.trunc(input.queuePenaltyMs))
  const lora = input.needsLora && !input.loraWarm ? COLD_LORA_RELOAD_PENALTY_MS : 0
  return Math.floor((tok * 1_000) / tps) + dec + queue + lora
}

/**
 * Pure `#authority` mirror of `fr_prefer_sticky`.
 */
export const preferStickyReplica = (input: {
  readonly stickyEligible: boolean
  readonly stickyLoadPct: number
  readonly stickyWaitMs: number
  readonly bestWaitMs: number
  readonly maxAffinityWaitMs?: number | undefined
}): boolean => {
  const budget = input.maxAffinityWaitMs ?? DEFAULT_MAX_AFFINITY_WAIT_MS
  if (!input.stickyEligible || input.stickyLoadPct >= 95) return false
  return input.stickyWaitMs - input.bestWaitMs <= budget
}

/**
 * Computes unspoofable per-tenant `X-Psionic-Cache-Salt` (`64` hex chars).
 * Caller headers can NEVER override or spoof another tenant's cache salt.
 */
export const deriveTenantCacheSalt = (
  accountId: string,
  saltSecret = "oa-conf-cache-v1"
): string =>
  crypto
    .createHmac("sha256", saltSecret.length > 0 ? saltSecret : "oa-conf-cache-v1")
    .update(`oa-psionic-salt-v1:${accountId.trim()}`)
    .digest("hex")

const extractMessageTextChars = (msg: unknown): { readonly chars: number; readonly digestChunk: string } => {
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
    return { chars: 0, digestChunk: "" }
  }
  const rec = msg as Record<string, unknown>
  const role = typeof rec["role"] === "string" ? rec["role"] : ""
  const content = rec["content"]
  let textAcc = ""
  if (typeof content === "string") {
    textAcc = content
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === "object" && part !== null && !Array.isArray(part)) {
        const partRec = part as Record<string, unknown>
        if (typeof partRec["text"] === "string") {
          textAcc += partRec["text"]
        }
      }
    }
  }
  const toolCalls = Array.isArray(rec["tool_calls"]) ? JSON.stringify(rec["tool_calls"]) : ""
  const combined = `${role}:${textAcc}${toolCalls}`
  const blockHead = combined.slice(0, 4_096)
  const blockDigest = crypto.createHash("sha256").update(blockHead).digest("hex").slice(0, 24)
  return {
    chars: combined.length,
    digestChunk: `${role}:${blockDigest}`
  }
}

/**
 * Estimates prompt token count from OpenAI Chat Completions payload (`~3.5 chars/token`
 * conservative coding-trace ratio, plus explicit `prompt_tokens_hint` if provided).
 */
export const estimateChatPromptTokens = (body: Readonly<Record<string, unknown>>): number => {
  const explicitHint = body["prompt_tokens_hint"]
  if (typeof explicitHint === "number" && Number.isFinite(explicitHint) && explicitHint >= 0) {
    return Math.trunc(explicitHint)
  }
  let totalChars = 0
  const messages = body["messages"]
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      totalChars += extractMessageTextChars(msg).chars + 16
    }
  }
  if (Array.isArray(body["tools"]) && body["tools"].length > 0) {
    totalChars += JSON.stringify(body["tools"]).length
  }
  return Math.max(1, Math.ceil(totalChars / 3.5))
}

/**
 * Computes non-PII sticky prefix affinity key `HMAC-SHA256(tenantSalt, prefixBlocks[0..3])`.
 * Uses ONLY the static prefix blocks `0..min(3, N-1)` (or explicit `conversationHint`) so
 * Turn 1, Turn 2, ... Turn K of a growing multi-turn coding chat produce the EXACT SAME
 * affinity key and stay glued to the warm `G1` VRAM / HBM node!
 */
export const computePrefixAffinityKey = (input: {
  readonly tenantSalt: string
  readonly body: Readonly<Record<string, unknown>>
  readonly conversationHint?: string | undefined
}): string => {
  const cleanHint = (input.conversationHint ?? "").trim()
  const messages = Array.isArray(input.body["messages"]) ? input.body["messages"] : []
  const prefixBlocks: Array<string> = []
  // Anchor on static prefix blocks: if >= 2 messages exist, hash up to the first 2 anchor
  // blocks (typically system + initial user prompt) so appending assistant/tool/user turns
  // in Turns 2..N never mutates the prefix hash!
  const anchorCount = messages.length >= 2 ? Math.min(2, messages.length) : Math.min(1, messages.length)
  for (let i = 0; i < anchorCount; i++) {
    prefixBlocks.push(extractMessageTextChars(messages[i]).digestChunk)
  }
  const toolsDigest =
    Array.isArray(input.body["tools"]) && input.body["tools"].length > 0
      ? crypto
          .createHash("sha256")
          .update(JSON.stringify(input.body["tools"]))
          .digest("hex")
          .slice(0, 16)
      : "notools"

  const material =
    cleanHint.length > 0
      ? `conv:${cleanHint}|tools:${toolsDigest}`
      : `prefix:${prefixBlocks.join("|")}|tools:${toolsDigest}`

  return crypto.createHmac("sha256", input.tenantSalt).update(material).digest("hex")
}

const hashToUint32 = (input: string): number => {
  const digest = crypto.createHash("sha256").update(input).digest()
  return digest.readUInt32BE(0)
}

/**
 * Parses replica specifications of the form:
 *   - `https://34-46-111-79.sslip.io`
 *   - `oa-conf-h100-us-1=https://34-46-111-79.sslip.io@weight=95@zone=us-central1-a@profile=h100-tdx`
 *   - `oa-conf-g4-us-1=https://10.0.0.5:8093@weight=5@zone=us-south1-a@profile=g4-sev`
 */
export const parseFleetReplicaSpecs = (input: {
  readonly rawList: string | undefined
  readonly fallbackSingleUrl?: string | undefined
  readonly tier: FleetBackendTier
  readonly defaultIdPrefix: string
  readonly defaultToken: string
  readonly defaultZone: string
  readonly defaultMaxSlots: number
  readonly defaultPrefillTps: number
  readonly defaultGpuProfile?: FleetGpuProfile | undefined
}): ReadonlyArray<FleetBackendConfig> => {
  const rawCombined =
    input.rawList && input.rawList.trim().length > 0
      ? input.rawList.trim()
      : (input.fallbackSingleUrl ?? "").trim()
  if (rawCombined.length === 0) return []

  const specs: Array<FleetBackendConfig> = []
  const parts = rawCombined.split(",")
  for (let idx = 0; idx < parts.length; idx++) {
    const entry = (parts[idx] ?? "").trim()
    if (entry.length === 0) continue

    let id = idx === 0 && parts.length === 1 ? input.defaultIdPrefix : `${input.defaultIdPrefix}-${idx + 1}`
    let rest = entry
    const eqPos = entry.indexOf("=")
    const protoPos = entry.indexOf("://")
    if (eqPos > 0 && (protoPos === -1 || eqPos < protoPos)) {
      id = entry.slice(0, eqPos).trim()
      rest = entry.slice(eqPos + 1).trim()
    }

    const segments = rest.split("@")
    const baseUrl = (segments[0] ?? "").trim()
    if (baseUrl.length === 0) continue

    let weight = 100
    let zone = input.defaultZone
    let maxSlots = input.defaultMaxSlots
    let prefillTps = input.defaultPrefillTps
    let token = input.defaultToken
    let gpuProfile = input.defaultGpuProfile

    for (let s = 1; s < segments.length; s++) {
      const seg = (segments[s] ?? "").trim()
      const kvEq = seg.indexOf("=")
      if (kvEq <= 0) continue
      const k = seg.slice(0, kvEq).trim().toLowerCase()
      const v = seg.slice(kvEq + 1).trim()
      if (k === "weight") {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 0) weight = Math.trunc(n)
      } else if (k === "zone" && v.length > 0) {
        zone = v
      } else if (k === "slots" || k === "max_slots") {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 1) maxSlots = Math.trunc(n)
      } else if (k === "prefill_tps") {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 1) prefillTps = Math.trunc(n)
      } else if (k === "token" && v.length > 0) {
        token = v
      } else if (k === "profile" && (v === "h100-tdx" || v === "g4-sev")) {
        gpuProfile = v
      }
    }

    const chatCompletionsUrl = normalizeChatCompletionsUrl(baseUrl)
    specs.push({
      id,
      tier: input.tier,
      chatCompletionsUrl,
      healthUrl: deriveBaseOriginEndpoint(chatCompletionsUrl, "/health"),
      metricsUrl: deriveBaseOriginEndpoint(chatCompletionsUrl, "/metrics"),
      token,
      zone,
      ...(gpuProfile !== undefined ? { gpuProfile } : {}),
      canaryWeight: weight,
      maxSlots,
      prefillTps,
      decodeSlotWeightMs: input.tier === "tee_gpu" ? 18 : 12,
      queuePenaltyMs: 30
    })
  }
  return specs
}

export const buildFleetBackendsFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<FleetBackendConfig> => {
  const confToken = (env["OA_CONFIDENTIAL_QWEN4_TOKEN"] ?? "").trim()
  const tpuUsToken = (env["OA_TPU_US_TOKEN"] ?? env["OA_TPU_TOKEN"] ?? "").trim()
  const tpuAsiaToken = (env["OA_TPU_ASIA_TOKEN"] ?? env["OA_TPU_TOKEN"] ?? "").trim()

  const confReplicas = parseFleetReplicaSpecs({
    rawList: env["OA_CONFIDENTIAL_QWEN4_URLS"],
    fallbackSingleUrl: env["OA_CONFIDENTIAL_QWEN4_URL"],
    tier: "tee_gpu",
    defaultIdPrefix: "oa-conf-h100-us-1",
    defaultToken: confToken,
    defaultZone: "us-central1-a",
    defaultMaxSlots: 32,
    defaultPrefillTps: 2_800,
    defaultGpuProfile: "h100-tdx"
  })

  const tpuUsReplicas = parseFleetReplicaSpecs({
    rawList: env["OA_TPU_US_URLS"],
    fallbackSingleUrl: env["OA_TPU_US_URL"],
    tier: "tpu_us",
    defaultIdPrefix: "oa-serve-us",
    defaultToken: tpuUsToken,
    defaultZone: "us-south1-a",
    defaultMaxSlots: 128,
    defaultPrefillTps: 3_333
  })

  const tpuAsiaReplicas = parseFleetReplicaSpecs({
    rawList: env["OA_TPU_ASIA_URLS"],
    fallbackSingleUrl: env["OA_TPU_ASIA_URL"],
    tier: "tpu_asia",
    defaultIdPrefix: "oa-serve-asia",
    defaultToken: tpuAsiaToken,
    defaultZone: "asia-northeast1-b",
    defaultMaxSlots: 64,
    defaultPrefillTps: 4_894
  })

  return [...confReplicas, ...tpuUsReplicas, ...tpuAsiaReplicas]
}

export interface ParsedBackendHealthSnapshot {
  readonly healthy: boolean
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly queueDepth?: number | undefined
  readonly p95TtftMs?: number | undefined
  readonly wakingFromBackfill?: boolean | undefined
  readonly asiaServeReady?: boolean | undefined
  readonly warmLoras?: ReadonlyArray<string> | undefined
}

const parsePromMetricFirstNumber = (text: string, metricName: string): number | undefined => {
  const lines = text.split("\n")
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#")) continue
    if (line.startsWith(metricName)) {
      const after = line.slice(metricName.length)
      if (after.length > 0 && !after.startsWith(" ") && !after.startsWith("{") && !after.startsWith("\t")) {
        continue
      }
      const tokens = line.split(/\s+/)
      const val = Number(tokens[tokens.length - 1])
      if (Number.isFinite(val)) return val
    }
  }
  return undefined
}

export const parsePsionicHealthPayload = (
  status: number,
  bodyText: string
): ParsedBackendHealthSnapshot => {
  if (status < 200 || status >= 300) {
    return { healthy: false }
  }
  const trimmed = bodyText.trim()
  if (trimmed.startsWith("{")) {
    try {
      const json = JSON.parse(trimmed) as Record<string, unknown>
      const statusField = typeof json["status"] === "string" ? json["status"].toLowerCase() : "ok"
      const modeField =
        typeof json["supervisor_mode"] === "string" ? json["supervisor_mode"].toUpperCase() : ""
      const waking =
        statusField === "waking" ||
        modeField === "TRAIN_BACKFILL" ||
        json["waking_from_backfill"] === true
      const asiaServeReady =
        modeField === "" ||
        modeField === "SERVE_PRIMARY" ||
        modeField === "SERVE_SPILLOVER"
      const healthy =
        statusField === "ok" || statusField === "ready" || statusField === "healthy"
      const activeSlots =
        typeof json["active_slots"] === "number" && Number.isFinite(json["active_slots"])
          ? Math.max(0, Math.trunc(json["active_slots"]))
          : undefined
      const maxSlots =
        typeof json["max_slots"] === "number" && Number.isFinite(json["max_slots"])
          ? Math.max(1, Math.trunc(json["max_slots"]))
          : undefined
      const queueDepth =
        typeof json["queue_depth"] === "number" && Number.isFinite(json["queue_depth"])
          ? Math.max(0, Math.trunc(json["queue_depth"]))
          : undefined
      const p95TtftMs =
        typeof json["ttft_p95_ms"] === "number" && Number.isFinite(json["ttft_p95_ms"])
          ? Math.max(0, json["ttft_p95_ms"])
          : undefined
      const warmLoras = Array.isArray(json["warm_loras"])
        ? json["warm_loras"].filter((x): x is string => typeof x === "string")
        : typeof json["active_lora"] === "string" && json["active_lora"].trim().length > 0
          ? [json["active_lora"].trim()]
          : undefined
      return {
        healthy,
        ...(activeSlots !== undefined ? { activeSlots } : {}),
        ...(maxSlots !== undefined ? { maxSlots } : {}),
        ...(queueDepth !== undefined ? { queueDepth } : {}),
        ...(p95TtftMs !== undefined ? { p95TtftMs } : {}),
        wakingFromBackfill: waking,
        asiaServeReady,
        ...(warmLoras !== undefined ? { warmLoras } : {})
      }
    } catch {
      return { healthy: true }
    }
  }
  const activeSlots = parsePromMetricFirstNumber(trimmed, "psionic_active_slots")
  const queueDepth = parsePromMetricFirstNumber(trimmed, "psionic_queue_depth")
  return {
    healthy: true,
    ...(activeSlots !== undefined ? { activeSlots: Math.max(0, Math.trunc(activeSlots)) } : {}),
    ...(queueDepth !== undefined ? { queueDepth: Math.max(0, Math.trunc(queueDepth)) } : {})
  }
}

export interface OaFleetRouterOptions {
  readonly backends: ReadonlyArray<FleetBackendConfig>
  readonly maxAffinityWaitMs?: number | undefined
  readonly usQueueSpilloverThreshold?: number | undefined
  readonly unhealthyCooldownMs?: number | undefined
  readonly nowMs?: (() => number) | undefined
}

export class OaFleetRouter {
  private readonly backends: ReadonlyArray<FleetBackendConfig>
  private readonly states = new Map<string, FleetBackendRuntimeState>()
  private readonly maxAffinityWaitMs: number
  private readonly usQueueThreshold: number
  private readonly unhealthyCooldownMs: number
  private readonly nowMs: () => number
  private asiaMode: AsiaSupervisorMode = "TRAIN_PRIMARY"
  private usSustainedHighSec = 0
  private asiaCalmSec = 0
  private lastSupervisorTickMs: number | null = null

  constructor(options: OaFleetRouterOptions) {
    this.backends = options.backends
    this.maxAffinityWaitMs = options.maxAffinityWaitMs ?? DEFAULT_MAX_AFFINITY_WAIT_MS
    this.usQueueThreshold =
      options.usQueueSpilloverThreshold ?? DEFAULT_US_QUEUE_SPILLOVER_THRESHOLD
    this.unhealthyCooldownMs = options.unhealthyCooldownMs ?? 10_000
    this.nowMs = options.nowMs ?? (() => Date.now())

    for (const b of this.backends) {
      this.states.set(b.id, {
        healthy: true,
        unhealthySinceMs: null,
        consecutiveFailures: 0,
        reportedActiveSlots: 0,
        reportedMaxSlots: b.maxSlots,
        reportedQueueDepth: 0,
        reportedP95TtftMs: 0,
        wakingFromBackfill: false,
        asiaServeReady: true,
        warmLoras: new Set<string>(),
        inflightPrefillTokens: 0,
        inflightDecodeSlots: 0,
        lastHealthCheckMs: 0
      })
    }
  }

  getBackends(): ReadonlyArray<FleetBackendConfig> {
    return this.backends
  }

  getAsiaSupervisorMode(): AsiaSupervisorMode {
    return this.asiaMode
  }

  getBackendState(backendId: string): Readonly<FleetBackendRuntimeState> | null {
    return this.states.get(backendId) ?? null
  }

  private effectiveActiveSlots(st: FleetBackendRuntimeState): number {
    return Math.max(st.reportedActiveSlots, st.inflightDecodeSlots)
  }

  private computeLoadPct(b: FleetBackendConfig, st: FleetBackendRuntimeState): number {
    const cap = Math.max(1, st.reportedMaxSlots || b.maxSlots)
    const active = this.effectiveActiveSlots(st) + (st.inflightPrefillTokens > 0 ? 1 : 0)
    return Math.min(100, Math.floor((active * 100) / cap))
  }

  /**
   * Token-weighted queue backpressure ratio (`IE-13` Step 2):
   * `(inflight_prefill_tokens + 4 * active_decode_slots) / capacity`
   */
  private computeTokenLoadRatio(b: FleetBackendConfig, st: FleetBackendRuntimeState): number {
    const slotCap = Math.max(1, st.reportedMaxSlots || b.maxSlots)
    const tokenCap = slotCap * 256
    const activeDecode = this.effectiveActiveSlots(st)
    return (st.inflightPrefillTokens + 4 * activeDecode + st.reportedQueueDepth * 64) / tokenCap
  }

  private computeWaitMs(
    b: FleetBackendConfig,
    st: FleetBackendRuntimeState,
    requestedLoraId: string | undefined
  ): number {
    const needsLora = typeof requestedLoraId === "string" && requestedLoraId.trim().length > 0
    const loraWarm = needsLora ? st.warmLoras.has(requestedLoraId.trim()) : true
    return computeReplicaWaitMs({
      inflightPrefillTokens: st.inflightPrefillTokens,
      prefillTps: b.prefillTps,
      activeDecodeSlots: this.effectiveActiveSlots(st),
      decodeSlotWeightMs: b.decodeSlotWeightMs,
      queueDepth: st.reportedQueueDepth,
      queuePenaltyMs: b.queuePenaltyMs,
      needsLora,
      loraWarm
    })
  }

  applyHealthSnapshot(
    backendId: string,
    snapshot: ParsedBackendHealthSnapshot,
    elapsedTickSec?: number
  ): void {
    const st = this.states.get(backendId)
    const cfg = this.backends.find((b) => b.id === backendId)
    if (!st || !cfg) return

    st.lastHealthCheckMs = this.nowMs()
    if (snapshot.healthy) {
      st.healthy = true
      st.unhealthySinceMs = null
      st.consecutiveFailures = 0
    } else {
      st.consecutiveFailures += 1
      if (st.consecutiveFailures >= 2 || cfg.tier === "tee_gpu") {
        st.healthy = false
        if (st.unhealthySinceMs === null) st.unhealthySinceMs = st.lastHealthCheckMs
      }
    }
    if (snapshot.activeSlots !== undefined) st.reportedActiveSlots = snapshot.activeSlots
    if (snapshot.maxSlots !== undefined) st.reportedMaxSlots = snapshot.maxSlots
    if (snapshot.queueDepth !== undefined) st.reportedQueueDepth = snapshot.queueDepth
    if (snapshot.p95TtftMs !== undefined) st.reportedP95TtftMs = snapshot.p95TtftMs
    if (snapshot.wakingFromBackfill !== undefined) {
      st.wakingFromBackfill = snapshot.wakingFromBackfill
    }
    if (snapshot.asiaServeReady !== undefined) {
      st.asiaServeReady = snapshot.asiaServeReady
    }
    if (snapshot.warmLoras !== undefined) {
      st.warmLoras = new Set(snapshot.warmLoras)
    }

    this.recomputeSupervisorState(elapsedTickSec)
  }

  private recomputeSupervisorState(explicitDeltaSec?: number): void {
    const now = this.nowMs()
    const deltaSec =
      explicitDeltaSec !== undefined
        ? Math.max(0, explicitDeltaSec)
        : this.lastSupervisorTickMs === null
          ? 0
          : Math.max(0, Math.floor((now - this.lastSupervisorTickMs) / 1_000))
    this.lastSupervisorTickMs = now

    const usNodes = this.backends.filter((b) => b.tier === "tpu_us")
    if (usNodes.length === 0) return

    const primaryUs = usNodes[0]!
    const usSt = this.states.get(primaryUs.id)!
    const usLoadPct = this.computeLoadPct(primaryUs, usSt)

    if (usLoadPct >= 75 || usSt.reportedP95TtftMs > 800) {
      this.usSustainedHighSec += deltaSec
    } else {
      this.usSustainedHighSec = 0
    }

    const spillover = shouldAsiaSpillover({
      usHealthy: usSt.healthy,
      usConsecFailures: usSt.consecutiveFailures,
      usWakingFromBackfill: usSt.wakingFromBackfill,
      usLoadPct,
      usQueueDepth: usSt.reportedQueueDepth,
      queueThreshold: this.usQueueThreshold,
      usSustainedHighSec: this.usSustainedHighSec
    })

    if (
      !spillover &&
      usSt.healthy &&
      usSt.consecutiveFailures === 0 &&
      !usSt.wakingFromBackfill &&
      usLoadPct <= 40 &&
      usSt.reportedP95TtftMs < 350
    ) {
      this.asiaCalmSec += deltaSec
    } else if (spillover) {
      this.asiaCalmSec = 0
    }

    const asiaNode = this.backends.find((b) => b.tier === "tpu_asia")
    const asiaReady = asiaNode ? (this.states.get(asiaNode.id)?.asiaServeReady ?? false) : false

    this.asiaMode = nextAsiaSupervisorMode({
      currentMode: this.asiaMode,
      spilloverNeeded: spillover,
      asiaServeReady: asiaReady,
      calmSec: this.asiaCalmSec,
      usLoadPct,
      usP95TtftMs: usSt.reportedP95TtftMs
    })
  }

  private rankPoolCandidates(input: {
    readonly pool: ReadonlyArray<FleetBackendConfig>
    readonly affinityKey: string
    readonly requestedLoraId?: string | undefined
    readonly preferredZone?: string | undefined
    readonly baseReason:
      | "tee_least_loaded"
      | "tpu_us_primary"
      | "tpu_asia_spillover"
      | "tee_wake_absorption"
  }): ReadonlyArray<SelectedFleetCandidate> {
    const activePool = input.pool.filter((b) => b.canaryWeight > 0)
    if (activePool.length === 0) return []

    const scored = activePool.map((backend) => {
      const st = this.states.get(backend.id)!
      const waitMs = this.computeWaitMs(backend, st, input.requestedLoraId)
      const zonePenaltyMs =
        input.preferredZone && backend.zone !== input.preferredZone ? 5 : 0
      const effectiveWaitMs = waitMs + zonePenaltyMs
      const loadPct = this.computeLoadPct(backend, st)
      const tokenLoadRatio = this.computeTokenLoadRatio(backend, st)
      const rendezvousScore = hashToUint32(`${input.affinityKey}:${backend.id}`)
      const servedTier: MeshPrivacyTier = backend.tier === "tee_gpu" ? "tee" : "private"
      const teeHeaderValue =
        backend.tier === "tee_gpu"
          ? backend.gpuProfile === "g4-sev"
            ? "amd-sev+nvidia-blackwell-cc"
            : "intel-tdx+nvidia-h100-cc"
          : null
      return {
        backend,
        st,
        effectiveWaitMs,
        loadPct,
        tokenLoadRatio,
        rendezvousScore,
        servedTier,
        teeHeaderValue
      }
    })

    if (scored.length === 1) {
      const only = scored[0]!
      return [
        {
          backend: only.backend,
          servedTier: only.servedTier,
          teeHeaderValue: only.teeHeaderValue,
          tokenLoadRatio: only.tokenLoadRatio,
          estimatedWaitMs: only.effectiveWaitMs,
          stickyHit: true,
          routeReason:
            only.backend.tier === "tee_gpu" && input.baseReason === "tee_least_loaded"
              ? "tee_sticky"
              : input.baseReason
        }
      ]
    }

    const byLeastLoaded = [...scored].sort((a, b) => {
      if (a.effectiveWaitMs !== b.effectiveWaitMs) return a.effectiveWaitMs - b.effectiveWaitMs
      if (a.tokenLoadRatio !== b.tokenLoadRatio) return a.tokenLoadRatio - b.tokenLoadRatio
      return b.rendezvousScore - a.rendezvousScore
    })
    const bestWaitMs = byLeastLoaded[0]!.effectiveWaitMs

    // Check if distinct Canary weights are configured (`IE-14` 5% -> 25% -> 50% -> 100%).
    const firstWeight = scored[0]!.backend.canaryWeight
    const hasDistinctCanaryWeights = scored.some((s) => s.backend.canaryWeight !== firstWeight)

    let primaryPick = byLeastLoaded[0]!
    let stickyUsed = false
    let primaryReason: SelectedFleetCandidate["routeReason"] = input.baseReason

    if (hasDistinctCanaryWeights) {
      const totalWeight = scored.reduce((acc, s) => acc + s.backend.canaryWeight, 0)
      const bucket = hashToUint32(`canary:${input.affinityKey}`) % Math.max(1, totalWeight)
      let cursor = 0
      let weightedTarget = scored[0]!
      for (const s of scored) {
        cursor += s.backend.canaryWeight
        if (bucket < cursor) {
          weightedTarget = s
          break
        }
      }
      if (
        preferStickyReplica({
          stickyEligible: true,
          stickyLoadPct: weightedTarget.loadPct,
          stickyWaitMs: weightedTarget.effectiveWaitMs,
          bestWaitMs,
          maxAffinityWaitMs: this.maxAffinityWaitMs
        })
      ) {
        primaryPick = weightedTarget
        stickyUsed = true
        primaryReason =
          weightedTarget.backend.tier === "tee_gpu" ? "tee_canary_weighted" : input.baseReason
      }
    } else {
      // Rendezvous / HRW consistent hashing across equal-weight replicas for sticky G1 cache hits.
      const byRendezvous = [...scored].sort((a, b) => b.rendezvousScore - a.rendezvousScore)
      const stickyCandidate = byRendezvous[0]!
      if (
        preferStickyReplica({
          stickyEligible: true,
          stickyLoadPct: stickyCandidate.loadPct,
          stickyWaitMs: stickyCandidate.effectiveWaitMs,
          bestWaitMs,
          maxAffinityWaitMs: this.maxAffinityWaitMs
        })
      ) {
        primaryPick = stickyCandidate
        stickyUsed = true
        primaryReason =
          stickyCandidate.backend.tier === "tee_gpu" && input.baseReason === "tee_least_loaded"
            ? "tee_sticky"
            : input.baseReason
      }
    }

    const remaining = byLeastLoaded.filter((s) => s.backend.id !== primaryPick.backend.id)
    return [
      {
        backend: primaryPick.backend,
        servedTier: primaryPick.servedTier,
        teeHeaderValue: primaryPick.teeHeaderValue,
        tokenLoadRatio: primaryPick.tokenLoadRatio,
        estimatedWaitMs: primaryPick.effectiveWaitMs,
        stickyHit: stickyUsed,
        routeReason: primaryReason
      },
      ...remaining.map((s) => ({
        backend: s.backend,
        servedTier: s.servedTier,
        teeHeaderValue: s.teeHeaderValue,
        tokenLoadRatio: s.tokenLoadRatio,
        estimatedWaitMs: s.effectiveWaitMs,
        stickyHit: false,
        routeReason: input.baseReason
      }))
    ]
  }

  selectRoutePlan(input: FleetRouterSelectInput): FleetRoutePlan {
    const priority = input.priority ?? "P0_interactive_paid"
    if (priority !== "P0_interactive_paid" && priority !== "P1_interactive_spillover") {
      return {
        ok: false,
        candidates: [],
        asiaMode: this.asiaMode,
        spilloverActive: false,
        errorCode: "priority_rejected",
        errorMessage: `Priority "${priority}" cannot be scheduled onto interactive serving slots.`
      }
    }

    if (input.estimatedPromptTokens > FLEET_GPU_MAX_CTX_TOKENS) {
      return {
        ok: false,
        candidates: [],
        asiaMode: this.asiaMode,
        spilloverActive: false,
        errorCode: "context_exceeded",
        errorMessage: `Estimated prompt context (${input.estimatedPromptTokens} tokens) exceeds maximum fleet window (${FLEET_GPU_MAX_CTX_TOKENS}).`
      }
    }

    const mustUseTee =
      input.requireTee ||
      (input.effectiveMinTier !== "auto" && input.effectiveMinTier !== "private") ||
      input.estimatedPromptTokens > FLEET_TPU_MAX_CTX_TOKENS

    const now = this.nowMs()
    for (const st of this.states.values()) {
      if (
        !st.healthy &&
        st.unhealthySinceMs !== null &&
        now - st.unhealthySinceMs >= this.unhealthyCooldownMs
      ) {
        st.healthy = true
        st.unhealthySinceMs = null
        st.consecutiveFailures = 1
      }
    }
    this.recomputeSupervisorState(0)

    const eligibleTee = this.backends.filter((b) => {
      const st = this.states.get(b.id)!
      return (
        b.tier === "tee_gpu" &&
        fleetNodeAdmitsRequest({
          nodeTier: b.tier,
          healthy: st.healthy,
          requireTee: mustUseTee,
          estimatedCtx: input.estimatedPromptTokens,
          priority
        })
      )
    })

    // Hard Privacy & Context Boundary: NEVER allow TEE / --zdr / >32K turns onto TPU tiers.
    if (mustUseTee) {
      const rankedTee = this.rankPoolCandidates({
        pool: eligibleTee,
        affinityKey: input.affinityKey,
        requestedLoraId: input.requestedLoraId,
        preferredZone: input.preferredZone,
        baseReason: "tee_least_loaded"
      })
      if (rankedTee.length > 0) {
        return {
          ok: true,
          candidates: rankedTee,
          asiaMode: this.asiaMode,
          spilloverActive: false
        }
      }
      // If all configured TEE nodes were temporarily marked unhealthy, allow 1 live attempt
      // against configured TEE nodes rather than deadlocking, still NEVER touching TPU!
      const fallbackConfiguredTee = this.backends.filter(
        (b) => b.tier === "tee_gpu" && b.canaryWeight > 0
      )
      if (fallbackConfiguredTee.length > 0) {
        return {
          ok: true,
          candidates: this.rankPoolCandidates({
            pool: fallbackConfiguredTee,
            affinityKey: input.affinityKey,
            requestedLoraId: input.requestedLoraId,
            preferredZone: input.preferredZone,
            baseReason: "tee_least_loaded"
          }),
          asiaMode: this.asiaMode,
          spilloverActive: false
        }
      }
      return {
        ok: false,
        candidates: [],
        asiaMode: this.asiaMode,
        spilloverActive: false,
        errorCode: "inference_not_configured",
        errorMessage: "Confidential Cloud Psionic Qwen 4 Abliterated upstream is not configured."
      }
    }

    // Standard Non-TEE <= 32K Routing: oa-serve-us primary -> oa-serve-asia spillover -> TEE wake absorption.
    const eligibleUs = this.backends.filter((b) => {
      const st = this.states.get(b.id)!
      return (
        b.tier === "tpu_us" &&
        !st.wakingFromBackfill &&
        fleetNodeAdmitsRequest({
          nodeTier: b.tier,
          healthy: st.healthy,
          requireTee: false,
          estimatedCtx: input.estimatedPromptTokens,
          priority
        })
      )
    })

    const eligibleAsia = this.backends.filter((b) => {
      const st = this.states.get(b.id)!
      return (
        b.tier === "tpu_asia" &&
        st.asiaServeReady &&
        fleetNodeAdmitsRequest({
          nodeTier: b.tier,
          healthy: st.healthy,
          requireTee: false,
          estimatedCtx: input.estimatedPromptTokens,
          priority
        })
      )
    })

    const usConfigured = this.backends.filter((b) => b.tier === "tpu_us")
    let usSaturatedOrDown = usConfigured.length === 0 || eligibleUs.length === 0
    if (!usSaturatedOrDown) {
      const allSaturated = eligibleUs.every((b) => {
        const st = this.states.get(b.id)!
        return shouldAsiaSpillover({
          usHealthy: st.healthy,
          usConsecFailures: st.consecutiveFailures,
          usWakingFromBackfill: st.wakingFromBackfill,
          usLoadPct: this.computeLoadPct(b, st),
          usQueueDepth: st.reportedQueueDepth,
          queueThreshold: this.usQueueThreshold,
          usSustainedHighSec: this.usSustainedHighSec
        })
      })
      if (allSaturated) usSaturatedOrDown = true
    }

    const rankedUs = this.rankPoolCandidates({
      pool: eligibleUs,
      affinityKey: input.affinityKey,
      requestedLoraId: input.requestedLoraId,
      preferredZone: input.preferredZone,
      baseReason: "tpu_us_primary"
    })
    const rankedAsia = this.rankPoolCandidates({
      pool: eligibleAsia,
      affinityKey: input.affinityKey,
      requestedLoraId: input.requestedLoraId,
      preferredZone: input.preferredZone,
      baseReason: "tpu_asia_spillover"
    })
    const rankedWakeTee = this.rankPoolCandidates({
      pool: eligibleTee,
      affinityKey: input.affinityKey,
      requestedLoraId: input.requestedLoraId,
      preferredZone: input.preferredZone,
      baseReason: "tee_wake_absorption"
    })

    const ordered: Array<SelectedFleetCandidate> = usSaturatedOrDown
      ? [...rankedAsia, ...rankedUs, ...rankedWakeTee]
      : [...rankedUs, ...rankedAsia, ...rankedWakeTee]

    if (ordered.length > 0) {
      return {
        ok: true,
        candidates: ordered,
        asiaMode: this.asiaMode,
        spilloverActive: usSaturatedOrDown && rankedAsia.length > 0
      }
    }

    // Last-resort attempt if configured nodes exist so transient probe blips self-heal on live 200 OK.
    const anyConfigured = this.backends.filter((b) => b.canaryWeight > 0)
    if (anyConfigured.length > 0) {
      return {
        ok: true,
        candidates: this.rankPoolCandidates({
          pool: anyConfigured,
          affinityKey: input.affinityKey,
          requestedLoraId: input.requestedLoraId,
          preferredZone: input.preferredZone,
          baseReason: "tpu_us_primary"
        }),
        asiaMode: this.asiaMode,
        spilloverActive: usSaturatedOrDown
      }
    }

    return {
      ok: false,
      candidates: [],
      asiaMode: this.asiaMode,
      spilloverActive: false,
      errorCode: "inference_not_configured",
      errorMessage: "Psionic fleet upstreams are not configured on this control plane."
    }
  }

  beginInflightTurn(backendId: string, estimatedPromptTokens: number): InflightTurnLease {
    const st = this.states.get(backendId)
    const safePromptTok = Math.max(0, Math.trunc(estimatedPromptTokens))
    if (st) {
      st.inflightPrefillTokens += safePromptTok
    }
    let transitionedToDecode = false
    let released = false

    return {
      backendId,
      markFirstToken: () => {
        if (released || transitionedToDecode || !st) return
        transitionedToDecode = true
        st.inflightPrefillTokens = Math.max(0, st.inflightPrefillTokens - safePromptTok)
        st.inflightDecodeSlots += 1
      },
      release: (outcome) => {
        if (released) return
        released = true
        if (st) {
          if (!transitionedToDecode) {
            st.inflightPrefillTokens = Math.max(0, st.inflightPrefillTokens - safePromptTok)
          } else {
            st.inflightDecodeSlots = Math.max(0, st.inflightDecodeSlots - 1)
          }
        }
        this.recordBackendOutcome(backendId, outcome.ok, outcome.status)
      }
    }
  }

  recordBackendOutcome(backendId: string, ok: boolean, status: number): void {
    const st = this.states.get(backendId)
    if (!st) return
    if (ok && status >= 200 && status < 500 && status !== 429) {
      st.healthy = true
      st.unhealthySinceMs = null
      st.consecutiveFailures = 0
      return
    }
    if (!ok || status === 502 || status === 503 || status === 504 || status === 0) {
      st.consecutiveFailures += 1
      if (st.consecutiveFailures >= 2 || status === 0 || status === 502) {
        st.healthy = false
        if (st.unhealthySinceMs === null) st.unhealthySinceMs = this.nowMs()
      }
      this.recomputeSupervisorState(0)
    }
  }

  async pollHealthOnce(fetchImpl: typeof fetch): Promise<void> {
    await Promise.all(
      this.backends.map(async (b) => {
        const headers: Record<string, string> = {}
        if (b.token.length > 0) {
          headers["authorization"] = `Bearer ${b.token}`
        }
        try {
          const res = await fetchImpl(b.healthUrl, { method: "GET", headers })
          const body = await res.text()
          const parsed = parsePsionicHealthPayload(res.status, body)
          this.applyHealthSnapshot(b.id, parsed, 5)
        } catch {
          this.applyHealthSnapshot(b.id, { healthy: false }, 5)
        }
      })
    )
  }

  startHealthPollFiber(
    fetchImpl: typeof fetch,
    intervalMs = DEFAULT_HEALTH_POLL_INTERVAL_MS
  ) {
    const safeInterval = Math.max(250, Math.trunc(intervalMs))
    return Effect.forkScoped(
      Effect.forever(
        Effect.tryPromise({
          try: () => this.pollHealthOnce(fetchImpl),
          catch: () => "poll_failed" as const
        }).pipe(
          Effect.ignore,
          Effect.andThen(Effect.sleep(Duration.millis(safeInterval)))
        )
      )
    )
  }
}
