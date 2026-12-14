/**
 * Stateless 4-Plane Fleet Types, Model Selector & SignedCacheAffinity Parsers,
 * Swarm Candidate Dispatch Hook (`OO-01` -> `OO-02`), Vertex OAuth2 Token Minting
 * & SSE Frame Parsers (`openagents#14647`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import { performance } from "node:perf_hooks"
import { Data } from "effect"
import type { OaciAtLevel } from "@openagentsinc/agent"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import { parseDesktopHostTelemetry } from "@openagentsinc/shared/desktop-host-telemetry.ts"
import type { Oa3eCryptoProvider, OaciCryptoPolicy } from "@openagentsinc/shared/e2ee-v3.ts"
import { resolveStrongerMeshPrivacyTier, type MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"
import {
  dispatchOaciSwarmCompletion,
  type OaciEndpointPath,
  type OaciSwarmDispatcher,
  type SwarmAuditEnvelope
} from "./oaciSwarmDispatch.ts"
import {
  buildSignedPlane0InferHeaders,
  derivePlane0GrantSecret32,
  extractPlane0HostInferAuth,
  isEndpointReachableFromHostedCloud,
  isTailscaleCgnatIpv4,
  selectOwnedHostEndpointUrl,
  type DesktopHostPresenceWithInferAuth,
  type Plane0HostInferAuth,
  type ProjectOwnedHostCandidatesOptions
} from "./plane0HostInferSigning.ts"

export {
  buildSignedPlane0InferHeaders,
  derivePlane0GrantSecret32,
  isEndpointReachableFromHostedCloud,
  isTailscaleCgnatIpv4,
  type DesktopHostPresenceWithInferAuth,
  type Plane0HostInferAuth,
  type ProjectOwnedHostCandidatesOptions,
  type SwarmAuditEnvelope
}

export const FLEET_TPU_MAX_CTX_TOKENS = 32_768
export const FLEET_TPU_EXTENDED_MAX_CTX_TOKENS = 65_536
export const FLEET_GPU_MAX_CTX_TOKENS = 1_048_576
export const FLEET_INKLING_BASE_MAX_CTX_TOKENS = 524_288
export const PYLON_GOSSIP_MAX_TTL_MS = 300_000
export const PYLON_GOSSIP_MAX_SKEW_MS = 30_000
export const PYLON_PROD_MASK_REMOTE_WHOLE = 1
export const PYLON_PROD_MASK_REPLICATED = 2
export const PYLON_PROD_MASK_DENSE_SPLIT = 4
export const PYLON_PROD_MASK_SPARSE_EXPERT = 8

export type FleetComputePlane = 0 | 1 | 2 | 3
export type FleetAtLevel = 1 | 2 | 3 | 4
export type FleetSwarmMode = "S1_whole" | "S2_split" | "S3_moa"
export type FleetBackendTier = "owned" | "tee_gpu" | "tpu_us" | "tpu_asia" | "pylon_swarm"
export type FleetGpuProfile = "h100-tdx" | "g4-sev"
export type FleetModelFamily = "qwen4" | "deepseek_v41" | "inkling2_mini" | "inkling2_mini_base"
export const DEFAULT_FLEET_MODEL_FAMILY: FleetModelFamily = "qwen4"
export type AsiaSupervisorMode = "TRAIN_PRIMARY" | "WAKING_SPILLOVER" | "SERVE_SPILLOVER"

export const parseFleetModelFamily = (raw: unknown): FleetModelFamily | undefined => {
  if (typeof raw !== "string") return undefined
  const norm = raw.trim().toLowerCase()
  if (norm === "qwen4" || norm === "qwen4_35b" || norm === "qwen4-35b-a3b") return "qwen4"
  if (
    norm === "deepseek_v41" ||
    norm === "deepseek-v41" ||
    norm === "deepseek-v4.1" ||
    norm === "deepseek-v4.1-flash" ||
    norm === "deepseek-v4.1-flash-1017" ||
    norm === "psionic-deepseek-v41" ||
    norm === "deepseek_v41_flash"
  ) {
    return "deepseek_v41"
  }
  if (
    norm === "inkling2_mini" ||
    norm === "inkling-2-mini" ||
    norm === "inkling2-mini" ||
    norm === "inkling_mini"
  ) {
    return "inkling2_mini"
  }
  if (
    norm === "inkling2_mini_base" ||
    norm === "inkling-2-mini-base" ||
    norm === "inkling2-mini-base" ||
    norm === "inkling_base"
  ) {
    return "inkling2_mini_base"
  }
  return undefined
}

export type FleetRequestPriority =
  | "P0_interactive_paid"
  | "P1_interactive_spillover"
  | "P2_surgical_lora_train"
  | "P3_offline_eval_rsi"

export type FleetRouteReason =
  | "owned_private"
  | "owned_preferred"
  | "tee_sticky"
  | "tee_canary_weighted"
  | "tee_least_loaded"
  | "tpu_us_primary"
  | "tpu_asia_spillover"
  | "pylon_sovereign_tier"
  | "pylon_swarm_sticky"
  | "pylon_swarm_overflow"
  | "pylon_explicit_mode"
  | "tee_wake_absorption"

export interface SignedCacheAffinityHint {
  readonly peerId: string
  readonly prefixHashes: ReadonlyArray<string>
  readonly seq: number
  readonly issuedAtMs: number
  readonly ttlMs: number
  readonly signatureValid: boolean
}

export interface FleetOwnedNodeCandidate {
  readonly id: string
  readonly accountId: string
  readonly label?: string | undefined
  readonly endpointUrl: string
  readonly token?: string | undefined
  readonly zone?: string | undefined
  readonly healthy: boolean
  readonly ownerAllowlisted: boolean
  readonly maxCtxTokens: number
  readonly maxSlots?: number | undefined
  readonly activeSlots?: number | undefined
  readonly queueDepth?: number | undefined
  readonly prefillTps?: number | undefined
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly modelFamily?: FleetModelFamily | undefined
  readonly supportsCompletions?: boolean | undefined
  readonly supportsVision?: boolean | undefined
  readonly supportsDynamicLora?: boolean | undefined
  readonly hostAuth?: Plane0HostInferAuth | undefined
}

export interface FleetPylonSwarmCandidate {
  readonly pylonId: string
  readonly pylonPubkey?: string | undefined
  readonly label?: string | undefined
  readonly endpointUrl: string
  readonly oaciKeysUrl?: string | undefined
  readonly oaciEnabled?: boolean | undefined
  readonly token?: string | undefined
  readonly region: string
  readonly healthy: boolean
  readonly atLevel: FleetAtLevel
  readonly zdrCapable: boolean
  readonly pylonXpLevel: number
  readonly strikes: number
  readonly maxCtxTokens: number
  readonly productMask: number
  readonly swarmMode?: FleetSwarmMode | undefined
  readonly rttMs?: number | undefined
  readonly estimatedTtftMs: number
  readonly modelMerkleRoot: string
  readonly loraSha256?: string | null | undefined
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly modelFamily?: FleetModelFamily | undefined
  readonly supportsCompletions?: boolean | undefined
  readonly supportsVision?: boolean | undefined
  readonly supportsDynamicLora?: boolean | undefined
  readonly signedCacheAffinity?: SignedCacheAffinityHint | undefined
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly inflightPrefillTokens?: number | undefined
  readonly prefillTps?: number | undefined
  readonly queueDepth?: number | undefined
}

export interface FleetBackendConfig {
  readonly id: string
  readonly tier: FleetBackendTier
  readonly modelFamily?: FleetModelFamily | undefined
  readonly supportsCompletions?: boolean | undefined
  readonly supportsVision?: boolean | undefined
  readonly supportsDynamicLora?: boolean | undefined
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly chatCompletionsUrl: string
  readonly oaciKeysUrl?: string | undefined
  readonly oaciEnabled?: boolean | undefined
  readonly healthUrl: string
  readonly metricsUrl: string
  readonly token: string
  readonly zone: string
  readonly gpuProfile?: FleetGpuProfile | undefined
  readonly canaryWeight: number
  readonly maxSlots: number
  readonly maxCtxTokens?: number | undefined
  readonly prefillTps: number
  readonly decodeSlotWeightMs: number
  readonly queuePenaltyMs: number
  readonly ownerAccountId?: string | undefined
  readonly hostAuth?: Plane0HostInferAuth | undefined
  readonly pylonMeta?: FleetPylonSwarmCandidate | undefined
}

export interface SelectedFleetCandidate {
  readonly plane: FleetComputePlane
  readonly backend: FleetBackendConfig
  readonly servedTier: MeshPrivacyTier
  readonly teeHeaderValue: string | null
  readonly tokenLoadRatio: number
  readonly estimatedWaitMs: number
  readonly stickyHit: boolean
  readonly routeReason: FleetRouteReason
}

export interface InflightTurnLease {
  readonly backendId: string
  readonly markFirstToken: () => void
  readonly release: (outcome: { readonly ok: boolean; readonly status: number }) => void
}

export interface FleetTurnLeaseTracker {
  beginInflightTurn(backendId: string, estimatedPromptTokens: number): InflightTurnLease
}

export interface ParsedFleetSelector {
  readonly baseModel: string
  readonly isPrivate: boolean
  readonly effectiveMinTier: MeshPrivacyTier
  readonly minAtLevel: FleetAtLevel
  readonly explicitSwarmMode: FleetSwarmMode | null
}

export type ParseFleetSelectorResult =
  | { readonly ok: true; readonly value: ParsedFleetSelector }
  | { readonly ok: false; readonly code: "invalid_privacy_tier"; readonly error: string }

export const normalizeChatCompletionsUrl = (rawUrl: string): string => {
  const stripped = rawUrl.trim().replace(/\/+$/, "")
  if (stripped.endsWith("/chat/completions")) return stripped
  if (stripped.endsWith("/v1")) return `${stripped}/chat/completions`
  return `${stripped}/v1/chat/completions`
}

export const deriveBaseOriginEndpoint = (chatCompletionsUrl: string, suffix: string): string => {
  const idx = chatCompletionsUrl.indexOf("/v1/chat/completions")
  if (idx !== -1) return `${chatCompletionsUrl.slice(0, idx)}${suffix}`
  return `${new URL(chatCompletionsUrl).origin}${suffix}`
}

export const logicalPlaneOfTier = (tier: FleetBackendTier): FleetComputePlane => {
  if (tier === "owned") return 0
  if (tier === "tee_gpu") return 1
  if (tier === "tpu_us" || tier === "tpu_asia") return 2
  return 3
}

export const meshTierToAtLevel = (tier: MeshPrivacyTier): FleetAtLevel => {
  if (tier === "tee") return 4
  if (tier === "bare-metal") return 3
  if (tier === "hardened-os") return 2
  return 1
}

export const atLevelToMeshTier = (atLevel: FleetAtLevel): MeshPrivacyTier => {
  if (atLevel === 4) return "tee"
  if (atLevel === 3) return "bare-metal"
  if (atLevel === 2) return "hardened-os"
  return "private"
}

export const resolveEffectiveTpuMaxCtx = (configuredMaxCtx?: number): number => {
  if (configuredMaxCtx === undefined || !Number.isFinite(configuredMaxCtx) || configuredMaxCtx <= 0) {
    return FLEET_TPU_MAX_CTX_TOKENS
  }
  return Math.min(FLEET_TPU_EXTENDED_MAX_CTX_TOKENS, Math.trunc(configuredMaxCtx))
}

const parseSingleTierToken = (
  raw: string
): { readonly meshTier: MeshPrivacyTier; readonly atLevel: FleetAtLevel } | null => {
  const norm = raw.trim().toLowerCase()
  if (norm === "auto" || norm === "open") return { meshTier: "auto", atLevel: 1 }
  if (norm === "private") return { meshTier: "private", atLevel: 1 }
  if (norm === "hardened-os") return { meshTier: "hardened-os", atLevel: 2 }
  if (norm === "measured-bare-metal" || norm === "bare-metal") {
    return { meshTier: "bare-metal", atLevel: 3 }
  }
  if (norm === "tee" || norm === "tee-gpu" || norm === "tee-cloud") {
    return { meshTier: "tee", atLevel: 4 }
  }
  return null
}

/**
 * Mirrors `pylon_parse_model_selector` (`runtime/local/pylon-route-policy.coax`) while
 * preserving `MeshPrivacyTier` compatibility and Zero Downgrade `keyMinTier` enforcement.
 */
export const parseFleetModelSelector = (input: {
  readonly rawModel: string
  readonly headerMinTier?: string | undefined
  readonly keyMinTier?: MeshPrivacyTier | undefined
}): ParseFleetSelectorResult => {
  const raw = input.rawModel.trim()
  if (raw.length === 0) {
    return { ok: false, code: "invalid_privacy_tier", error: "Model selector must be non-empty." }
  }
  let baseModel = raw
  let isPrivate = false
  let minAtLevel: FleetAtLevel = 1
  let effectiveMinTier: MeshPrivacyTier = "auto"
  let explicitSwarmMode: FleetSwarmMode | null = null

  const firstAt = raw.indexOf("@")
  if (firstAt === 0) {
    return {
      ok: false,
      code: "invalid_privacy_tier",
      error: `Malformed model selector "${raw}": missing base model before "@".`
    }
  }
  if (firstAt > 0) {
    baseModel = raw.slice(0, firstAt).trim()
    if (baseModel.length === 0) {
      return { ok: false, code: "invalid_privacy_tier", error: `Empty base model in "${raw}".` }
    }
    for (const tokRaw of raw.slice(firstAt + 1).split("@")) {
      const tok = tokRaw.trim().toLowerCase()
      if (tok.length === 0) {
        return { ok: false, code: "invalid_privacy_tier", error: `Empty "@" suffix in "${raw}".` }
      }
      if (tok === "private" || tok === "incognito") {
        isPrivate = true
      } else if (tok === "split" || tok === "dense-split" || tok === "sparse-expert") {
        explicitSwarmMode = "S2_split"
      } else if (tok === "moa" || tok === "mesh-moa") {
        explicitSwarmMode = "S3_moa"
      } else if (tok.startsWith("tier:")) {
        const parsed = parseSingleTierToken(tok.slice(5))
        if (parsed === null) {
          return {
            ok: false,
            code: "invalid_privacy_tier",
            error: `Unsupported privacy tier "${tok.slice(5)}".`
          }
        }
        if (parsed.atLevel > minAtLevel) minAtLevel = parsed.atLevel
        effectiveMinTier = resolveStrongerMeshPrivacyTier(effectiveMinTier, parsed.meshTier)
      } else {
        return {
          ok: false,
          code: "invalid_privacy_tier",
          error: `Unsupported model selector suffix "@${tokRaw}" in "${raw}".`
        }
      }
    }
  }

  const lowerBase = baseModel.toLowerCase()
  if (
    lowerBase === "mesh-moa" ||
    lowerBase === "openagents/mesh-moa" ||
    lowerBase === "psionic/mesh-moa"
  ) {
    explicitSwarmMode = "S3_moa"
  }

  if (typeof input.headerMinTier === "string" && input.headerMinTier.trim().length > 0) {
    const parsedHeader = parseSingleTierToken(input.headerMinTier)
    if (parsedHeader === null) {
      return {
        ok: false,
        code: "invalid_privacy_tier",
        error: `Unsupported X-OpenAgents-Min-Tier header "${input.headerMinTier.trim()}".`
      }
    }
    if (parsedHeader.atLevel > minAtLevel) minAtLevel = parsedHeader.atLevel
    effectiveMinTier = resolveStrongerMeshPrivacyTier(effectiveMinTier, parsedHeader.meshTier)
  }

  if (input.keyMinTier !== undefined) {
    const keyLevel = meshTierToAtLevel(input.keyMinTier)
    if (keyLevel > minAtLevel) minAtLevel = keyLevel
    effectiveMinTier = resolveStrongerMeshPrivacyTier(effectiveMinTier, input.keyMinTier)
  }

  return { ok: true, value: { baseModel, isPrivate, effectiveMinTier, minAtLevel, explicitSwarmMode } }
}

/**
 * Mirrors `pylon_admit_signed_gossip` (`runtime/local/pylon-route-policy.coax`) for
 * origin-signed `SignedCacheAffinity` gossip records.
 */
export const admitSignedCacheAffinity = (input: {
  readonly hint: SignedCacheAffinityHint
  readonly nowMs: number
  readonly prevSeq?: number | undefined
}): boolean => {
  const { hint, nowMs, prevSeq } = input
  if (!hint.signatureValid) return false
  if (
    hint.prefixHashes.length === 0 ||
    hint.issuedAtMs <= 0 ||
    hint.ttlMs <= 0 ||
    hint.ttlMs > PYLON_GOSSIP_MAX_TTL_MS
  ) {
    return false
  }
  if (hint.seq <= 0 || (prevSeq !== undefined && hint.seq <= prevSeq)) return false
  if (hint.issuedAtMs > nowMs + PYLON_GOSSIP_MAX_SKEW_MS) return false
  if (nowMs > hint.issuedAtMs + hint.ttlMs) return false
  return true
}

export const projectOwnedHostCandidates = (
  hosts: ReadonlyArray<DesktopHostPresence | DesktopHostPresenceWithInferAuth>,
  requestingAccountId: string,
  opts?: ProjectOwnedHostCandidatesOptions
): ReadonlyArray<FleetOwnedNodeCandidate> => {
  const cleanAccount = requestingAccountId.trim()
  if (cleanAccount.length === 0) return []
  const hostedCloud = opts?.hostedCloud === true
  const out: Array<FleetOwnedNodeCandidate> = []
  for (const host of hosts) {
    const inf = host.inference
    const tel = parseDesktopHostTelemetry(host.capabilities)
    const explicitUrlTag = host.capabilities
      .find((c) => c.startsWith("infer_url="))
      ?.slice("infer_url=".length)
      .trim()
    const hasInferCap =
      (inf !== undefined && inf.enabled) ||
      host.capabilities.includes("infer") ||
      (tel.inferBackend !== undefined && tel.inferBackend !== "none") ||
      Boolean(explicitUrlTag)
    if (!hasInferCap) continue

    const rawEndpoint = selectOwnedHostEndpointUrl({
      host,
      tel,
      explicitUrlTag,
      hostedCloud
    })
    if (rawEndpoint.length === 0) continue

    const effectiveInferState = inf?.state ?? tel.inferState
    const infReady =
      effectiveInferState === undefined ||
      effectiveInferState === "ready" ||
      effectiveInferState === "busy"
    const effectiveDrain = host.drainState ?? tel.drainState
    const healthy =
      host.online && effectiveDrain !== "draining" && effectiveDrain !== "drained" && infReady
    const maxCtxTokens =
      inf && inf.models.length > 0
        ? Math.max(FLEET_TPU_MAX_CTX_TOKENS, ...inf.models.map((m) => Math.trunc(m.contextTokens)))
        : tel.inferCtx !== undefined && tel.inferCtx > 0
          ? Math.trunc(tel.inferCtx)
          : FLEET_TPU_MAX_CTX_TOKENS
    const prefillTps =
      inf && inf.models.length > 0
        ? Math.max(
            400,
            ...inf.models.map((m) =>
              typeof m.measuredTokPerSec === "number" && Number.isFinite(m.measuredTokPerSec)
                ? Math.trunc(m.measuredTokPerSec * 8)
                : 1_200
            )
          )
        : tel.inferTokPerSec !== undefined && tel.inferTokPerSec > 0
          ? Math.max(400, Math.trunc(tel.inferTokPerSec * 8))
          : 1_200
    const hostAuth = extractPlane0HostInferAuth(host as DesktopHostPresenceWithInferAuth, opts?.nowMs)
    out.push({
      id: `owned:${host.id}`,
      accountId: host.accountId,
      label: host.label || host.hostname || host.id,
      endpointUrl: rawEndpoint,
      zone: "tailnet-private",
      healthy,
      ownerAllowlisted: host.accountId === cleanAccount,
      maxCtxTokens,
      maxSlots: Math.max(1, host.maxRuns ?? 4),
      activeSlots: Math.max(0, host.activeRuns ?? 0),
      queueDepth: Math.max(0, inf?.queueDepth ?? 0),
      prefillTps,
      ...(hostAuth !== undefined ? { hostAuth } : {})
    })
  }
  return out
}

const EPHEMERAL_PSIONIC_SALT_SECRET = crypto.randomBytes(32).toString("hex")

export const resolvePsionicSaltSecret = (
  explicitSaltSecret?: string | undefined,
  sessionFallbackSecret?: string | undefined
): string => {
  const explicit = (explicitSaltSecret ?? "").trim()
  if (explicit.length > 0) return explicit
  const session = (sessionFallbackSecret ?? "").trim()
  if (session.length > 0) {
    return crypto.createHmac("sha256", session).update("oa-psionic-cache-salt-v1", "utf8").digest("hex")
  }
  return EPHEMERAL_PSIONIC_SALT_SECRET
}

export const deriveTenantCacheSalt = (accountId: string, saltSecret?: string | undefined): string =>
  crypto
    .createHmac("sha256", resolvePsionicSaltSecret(saltSecret))
    .update(`oa-psionic-salt-v1:${accountId.trim()}`)
    .digest("hex")

const extractMessageTextChars = (
  msg: unknown
): { readonly chars: number; readonly digestChunk: string } => {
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
        if (typeof partRec["text"] === "string") textAcc += partRec["text"]
      }
    }
  }
  const toolCalls = Array.isArray(rec["tool_calls"]) ? JSON.stringify(rec["tool_calls"]) : ""
  const combined = `${role}:${textAcc}${toolCalls}`
  const blockDigest = crypto
    .createHash("sha256")
    .update(combined.slice(0, 4_096))
    .digest("hex")
    .slice(0, 24)
  return { chars: combined.length, digestChunk: `${role}:${blockDigest}` }
}

export const estimateChatPromptTokens = (body: Readonly<Record<string, unknown>>): number => {
  const explicitHint = body["prompt_tokens_hint"]
  if (typeof explicitHint === "number" && Number.isFinite(explicitHint) && explicitHint >= 0) {
    return Math.trunc(explicitHint)
  }
  let totalChars = 0
  const messages = body["messages"]
  if (Array.isArray(messages)) {
    for (const msg of messages) totalChars += extractMessageTextChars(msg).chars + 16
  }
  if (Array.isArray(body["tools"]) && body["tools"].length > 0) {
    totalChars += JSON.stringify(body["tools"]).length
  }
  return Math.max(1, Math.ceil(totalChars / 3.5))
}

export const computePrefixAffinityKey = (input: {
  readonly tenantSalt: string
  readonly body: Readonly<Record<string, unknown>>
  readonly conversationHint?: string | undefined
}): string => {
  const cleanHint = (input.conversationHint ?? "").trim()
  const messages = Array.isArray(input.body["messages"]) ? input.body["messages"] : []
  const prefixBlocks: Array<string> = []
  const anchorCount =
    messages.length >= 2 ? Math.min(2, messages.length) : Math.min(1, messages.length)
  for (let i = 0; i < anchorCount; i++) {
    prefixBlocks.push(extractMessageTextChars(messages[i]).digestChunk)
  }
  const toolsDigest =
    Array.isArray(input.body["tools"]) && input.body["tools"].length > 0
      ? crypto.createHash("sha256").update(JSON.stringify(input.body["tools"])).digest("hex").slice(0, 16)
      : "notools"
  const material =
    cleanHint.length > 0
      ? `conv:${cleanHint}|tools:${toolsDigest}`
      : `prefix:${prefixBlocks.join("|")}|tools:${toolsDigest}`
  return crypto.createHmac("sha256", input.tenantSalt).update(material).digest("hex")
}

export const parseFleetReplicaSpecs = (input: {
  readonly rawList: string | undefined
  readonly fallbackSingleUrl?: string | undefined
  readonly tier: FleetBackendTier
  readonly defaultIdPrefix: string
  readonly defaultToken: string
  readonly defaultZone: string
  readonly defaultMaxSlots: number
  readonly defaultPrefillTps: number
  readonly defaultMaxCtxTokens?: number | undefined
  readonly defaultGpuProfile?: FleetGpuProfile | undefined
  readonly defaultModelFamily?: FleetModelFamily | undefined
  readonly defaultSupportsCompletions?: boolean | undefined
  readonly defaultSupportsVision?: boolean | undefined
  readonly defaultSupportsDynamicLora?: boolean | undefined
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
    let maxCtxTokens = input.defaultMaxCtxTokens
    let prefillTps = input.defaultPrefillTps
    let token = input.defaultToken
    let gpuProfile = input.defaultGpuProfile
    let modelFamily: FleetModelFamily = input.defaultModelFamily ?? DEFAULT_FLEET_MODEL_FAMILY
    let supportsCompletions = input.defaultSupportsCompletions ?? true
    let supportsVision = input.defaultSupportsVision ?? (modelFamily === "inkling2_mini")
    let supportsDynamicLora = input.defaultSupportsDynamicLora ?? true

    for (let s = 1; s < segments.length; s++) {
      const seg = (segments[s] ?? "").trim()
      const kvEq = seg.indexOf("=")
      if (kvEq <= 0) continue
      const k = seg.slice(0, kvEq).trim().toLowerCase()
      const v = seg.slice(kvEq + 1).trim()
      if (k === "weight") {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 0) weight = Math.trunc(n)
      } else if (k === "zone" && v.length > 0) zone = v
      else if (k === "slots" || k === "max_slots") {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 1) maxSlots = Math.trunc(n)
      } else if (k === "max_ctx") {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 1) maxCtxTokens = Math.trunc(n)
      } else if (k === "prefill_tps") {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 1) prefillTps = Math.trunc(n)
      } else if (k === "token" && v.length > 0) token = v
      else if (k === "profile" && (v === "h100-tdx" || v === "g4-sev")) gpuProfile = v
      else if (k === "family" || k === "model_family") {
        const parsedFam = parseFleetModelFamily(v)
        if (parsedFam !== undefined) {
          modelFamily = parsedFam
          if (parsedFam === "inkling2_mini_base") {
            supportsVision = false
            if (maxCtxTokens === undefined) maxCtxTokens = FLEET_INKLING_BASE_MAX_CTX_TOKENS
          } else if (parsedFam === "inkling2_mini") {
            supportsVision = true
          } else if (parsedFam === "deepseek_v41") {
            supportsCompletions = false
            supportsVision = false
            supportsDynamicLora = false
          }
        }
      } else if (k === "completions") {
        supportsCompletions = v === "1" || v.toLowerCase() === "true"
      } else if (k === "vision") {
        supportsVision = v === "1" || v.toLowerCase() === "true"
      } else if (k === "lora" || k === "dynamic_lora") {
        supportsDynamicLora = v === "1" || v.toLowerCase() === "true"
      }
    }

    const chatCompletionsUrl = normalizeChatCompletionsUrl(baseUrl)
    specs.push({
      id,
      tier: input.tier,
      modelFamily,
      supportsCompletions,
      supportsVision,
      supportsDynamicLora,
      chatCompletionsUrl,
      healthUrl: deriveBaseOriginEndpoint(chatCompletionsUrl, "/health"),
      metricsUrl: deriveBaseOriginEndpoint(chatCompletionsUrl, "/metrics"),
      token,
      zone,
      ...(gpuProfile !== undefined ? { gpuProfile } : {}),
      canaryWeight: weight,
      maxSlots,
      ...(maxCtxTokens !== undefined ? { maxCtxTokens } : {}),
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
  const inklingToken = (
    env["PSIONIC_INKLING_TOKEN"] ??
    env["OA_INKLING_TOKEN"] ??
    env["OA_CONFIDENTIAL_INKLING_TOKEN"] ??
    confToken
  ).trim()
  const tpuUsToken = (env["OA_TPU_US_TOKEN"] ?? env["OA_TPU_TOKEN"] ?? "").trim()
  const tpuAsiaToken = (env["OA_TPU_ASIA_TOKEN"] ?? env["OA_TPU_TOKEN"] ?? "").trim()
  const tpuDeepseekToken = (env["OA_TPU_DEEPSEEK_TOKEN"] ?? env["OA_TPU_TOKEN"] ?? "").trim()
  const tpuMaxCtxRaw = Number(env["OA_TPU_MAX_CTX_TOKENS"])
  const tpuMaxCtx = resolveEffectiveTpuMaxCtx(
    Number.isFinite(tpuMaxCtxRaw) && tpuMaxCtxRaw > 0 ? tpuMaxCtxRaw : undefined
  )
  return [
    ...parseFleetReplicaSpecs({
      rawList: env["OA_CONFIDENTIAL_QWEN4_URLS"],
      fallbackSingleUrl: env["OA_CONFIDENTIAL_QWEN4_URL"],
      tier: "tee_gpu",
      defaultIdPrefix: "oa-conf-h100-us-1",
      defaultToken: confToken,
      defaultZone: "us-central1-a",
      defaultMaxSlots: 32,
      defaultMaxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      defaultPrefillTps: 2_800,
      defaultGpuProfile: "h100-tdx",
      defaultModelFamily: "qwen4",
      defaultSupportsCompletions: true,
      defaultSupportsVision: false,
      defaultSupportsDynamicLora: true
    }),
    ...parseFleetReplicaSpecs({
      rawList:
        env["PSIONIC_INKLING_MINI_URLS"] ??
        env["OA_INKLING_MINI_URLS"] ??
        env["PSIONIC_INKLING_URLS"] ??
        env["OA_INKLING_URLS"],
      fallbackSingleUrl:
        env["PSIONIC_INKLING_MINI_URL"] ??
        env["OA_INKLING_MINI_URL"] ??
        env["PSIONIC_INKLING_URL"] ??
        env["OA_INKLING_URL"] ??
        env["OA_CONFIDENTIAL_INKLING_URL"],
      tier: "tee_gpu",
      defaultIdPrefix: "oa-inkling-mini-g4-1",
      defaultToken: inklingToken,
      defaultZone: "us-south1-a",
      defaultMaxSlots: 32,
      defaultMaxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      defaultPrefillTps: 3_200,
      defaultGpuProfile: "g4-sev",
      defaultModelFamily: "inkling2_mini",
      defaultSupportsCompletions: true,
      defaultSupportsVision: true,
      defaultSupportsDynamicLora: true
    }),
    ...parseFleetReplicaSpecs({
      rawList: env["PSIONIC_INKLING_BASE_URLS"] ?? env["OA_INKLING_BASE_URLS"],
      fallbackSingleUrl: env["PSIONIC_INKLING_BASE_URL"] ?? env["OA_INKLING_BASE_URL"],
      tier: "tee_gpu",
      defaultIdPrefix: "oa-inkling-base-g4-1",
      defaultToken: inklingToken,
      defaultZone: "us-south1-a",
      defaultMaxSlots: 32,
      defaultMaxCtxTokens: FLEET_INKLING_BASE_MAX_CTX_TOKENS,
      defaultPrefillTps: 3_200,
      defaultGpuProfile: "g4-sev",
      defaultModelFamily: "inkling2_mini_base",
      defaultSupportsCompletions: true,
      defaultSupportsVision: false,
      defaultSupportsDynamicLora: true
    }),
    ...parseFleetReplicaSpecs({
      rawList: env["PSIONIC_INKLING_FLEET_REPLICAS"] ?? env["OA_INKLING_FLEET_REPLICAS"],
      tier: "tee_gpu",
      defaultIdPrefix: "oa-inkling-replica",
      defaultToken: inklingToken,
      defaultZone: "us-south1-a",
      defaultMaxSlots: 32,
      defaultMaxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      defaultPrefillTps: 3_200,
      defaultGpuProfile: "g4-sev",
      defaultModelFamily: "inkling2_mini",
      defaultSupportsCompletions: true,
      defaultSupportsVision: true,
      defaultSupportsDynamicLora: true
    }),
    ...parseFleetReplicaSpecs({
      rawList: env["OA_TPU_US_URLS"],
      fallbackSingleUrl: env["OA_TPU_US_URL"],
      tier: "tpu_us",
      defaultIdPrefix: "oa-serve-us",
      defaultToken: tpuUsToken,
      defaultZone: "us-south1-a",
      defaultMaxSlots: 128,
      defaultMaxCtxTokens: tpuMaxCtx,
      defaultPrefillTps: 3_333,
      defaultModelFamily: "qwen4",
      defaultSupportsCompletions: true,
      defaultSupportsVision: false,
      defaultSupportsDynamicLora: true
    }),
    ...parseFleetReplicaSpecs({
      rawList: env["OA_TPU_DEEPSEEK_URLS"],
      fallbackSingleUrl: env["OA_TPU_DEEPSEEK_URL"],
      tier: "tpu_us",
      defaultIdPrefix: "oa-serve-deepseek",
      defaultToken: tpuDeepseekToken,
      defaultZone: "us-east5-a",
      defaultMaxSlots: 16,
      defaultMaxCtxTokens: tpuMaxCtx,
      defaultPrefillTps: 4_000,
      defaultModelFamily: "deepseek_v41",
      defaultSupportsCompletions: false,
      defaultSupportsVision: false,
      defaultSupportsDynamicLora: false
    }),
    ...parseFleetReplicaSpecs({
      rawList: env["OA_TPU_ASIA_URLS"],
      fallbackSingleUrl: env["OA_TPU_ASIA_URL"],
      tier: "tpu_asia",
      defaultIdPrefix: "oa-serve-asia",
      defaultToken: tpuAsiaToken,
      defaultZone: "asia-northeast1-b",
      defaultMaxSlots: 64,
      defaultMaxCtxTokens: tpuMaxCtx,
      defaultPrefillTps: 4_894,
      defaultModelFamily: "qwen4",
      defaultSupportsCompletions: true,
      defaultSupportsVision: false,
      defaultSupportsDynamicLora: true
    })
  ]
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
  readonly modelFamily?: FleetModelFamily | undefined
  readonly supportsCompletions?: boolean | undefined
  readonly supportsVision?: boolean | undefined
  readonly supportsDynamicLora?: boolean | undefined
  readonly hostAuth?: Plane0HostInferAuth | undefined
}

const parsePromMetricFirstNumber = (text: string, metricName: string): number | undefined => {
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#") || !line.startsWith(metricName)) continue
    const after = line.slice(metricName.length)
    if (after.length > 0 && !after.startsWith(" ") && !after.startsWith("{") && !after.startsWith("\t")) {
      continue
    }
    const tokens = line.split(/\s+/)
    const val = Number(tokens[tokens.length - 1])
    if (Number.isFinite(val)) return val
  }
  return undefined
}

export const parsePsionicHealthPayload = (
  status: number,
  bodyText: string
): ParsedBackendHealthSnapshot => {
  if (status < 200 || status >= 300) return { healthy: false }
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
        modeField === "" || modeField === "SERVE_PRIMARY" || modeField === "SERVE_SPILLOVER"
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
      const modelFamily = parseFleetModelFamily(json["model_family"])
      const supportsCompletions =
        typeof json["supports_completions"] === "boolean"
          ? json["supports_completions"]
          : typeof json["supports_completions"] === "number"
            ? json["supports_completions"] !== 0
            : undefined
      const supportsVision =
        typeof json["supports_vision"] === "boolean"
          ? json["supports_vision"]
          : typeof json["supports_vision"] === "number"
            ? json["supports_vision"] !== 0
            : undefined
      const supportsDynamicLora =
        typeof json["supports_dynamic_lora"] === "boolean"
          ? json["supports_dynamic_lora"]
          : typeof json["supports_dynamic_lora"] === "number"
            ? json["supports_dynamic_lora"] !== 0
            : undefined
      return {
        healthy,
        ...(activeSlots !== undefined ? { activeSlots } : {}),
        ...(maxSlots !== undefined ? { maxSlots } : {}),
        ...(queueDepth !== undefined ? { queueDepth } : {}),
        ...(p95TtftMs !== undefined ? { p95TtftMs } : {}),
        wakingFromBackfill: waking,
        asiaServeReady,
        ...(warmLoras !== undefined ? { warmLoras } : {}),
        ...(modelFamily !== undefined ? { modelFamily } : {}),
        ...(supportsCompletions !== undefined ? { supportsCompletions } : {}),
        ...(supportsVision !== undefined ? { supportsVision } : {}),
        ...(supportsDynamicLora !== undefined ? { supportsDynamicLora } : {})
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

export const injectPlaneIntoOaTiming = (
  formatted: string,
  plane: FleetComputePlane | null
): string => (plane === null ? formatted : formatted.replace(",backend=", `,plane=${plane},backend=`))

// ---------------------------------------------------------------------------
// Vertex OAuth2 & Upstream Dispatch (`dispatchSwarmCandidate` Hook)
// ---------------------------------------------------------------------------

const VERTEX_TOKEN_TTL_MS = 45 * 60 * 1000
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"
const CLOUD_PLATFORM_SCOPE = "https://www.googleapis.com/auth/cloud-platform"

class VertexTokenExchangeError extends Data.TaggedError("VertexTokenExchangeError")<{
  readonly message: string
}> {}

interface VertexServiceAccount {
  readonly client_email: string
  readonly private_key: string
  readonly project_id?: string | undefined
  readonly token_uri?: string | undefined
}

interface CachedVertexToken {
  readonly cacheKey: string
  readonly accessToken: string
  readonly expiresAtMs: number
}

let cachedVertexToken: CachedVertexToken | null = null
let inFlightTokenPromise: Promise<string> | null = null
const monotonicEpochNowMs = (): number => performance.timeOrigin + performance.now()

export const resetInferenceTokenCacheForTests = (): void => {
  cachedVertexToken = null
  inFlightTokenPromise = null
}

const parseServiceAccountJson = (raw: string): VertexServiceAccount | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const candidates = trimmed.startsWith("{")
    ? [trimmed]
    : [Buffer.from(trimmed, "base64").toString("utf8").trim(), trimmed]
  for (const candidate of candidates) {
    if (!candidate.startsWith("{")) continue
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>
      const clientEmail =
        typeof parsed["client_email"] === "string" ? parsed["client_email"].trim() : ""
      const privateKey =
        typeof parsed["private_key"] === "string" ? parsed["private_key"].trim() : ""
      if (!clientEmail || !privateKey) continue
      const projectId =
        typeof parsed["project_id"] === "string" && parsed["project_id"].trim().length > 0
          ? parsed["project_id"].trim()
          : undefined
      const tokenUri =
        typeof parsed["token_uri"] === "string" && parsed["token_uri"].trim().length > 0
          ? parsed["token_uri"].trim()
          : undefined
      return {
        client_email: clientEmail,
        private_key: privateKey,
        ...(projectId !== undefined ? { project_id: projectId } : {}),
        ...(tokenUri !== undefined ? { token_uri: tokenUri } : {})
      }
    } catch {
      continue
    }
  }
  return null
}

const loadVertexServiceAccount = (
  env: Readonly<Record<string, string | undefined>>
): VertexServiceAccount | null => {
  const inlineRaw = env["OA_VERTEX_SERVICE_ACCOUNT_JSON"]
  if (inlineRaw && inlineRaw.trim().length > 0) {
    const parsed = parseServiceAccountJson(inlineRaw)
    if (parsed) return parsed
  }
  const keyPath = (env["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim()
  if (keyPath.length > 0) {
    try {
      return parseServiceAccountJson(fs.readFileSync(keyPath, "utf8"))
    } catch {
      return null
    }
  }
  return null
}

const signServiceAccountJwt = (sa: VertexServiceAccount, nowSec: number): string => {
  const tokenUri = sa.token_uri ?? DEFAULT_TOKEN_URI
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
  const payload = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: CLOUD_PLATFORM_SCOPE,
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600
    })
  ).toString("base64url")
  const unsigned = `${header}.${payload}`
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(unsigned), sa.private_key)
    .toString("base64url")
  return `${unsigned}.${signature}`
}

const mintVertexAccessToken = async (
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  forceRefresh: boolean
): Promise<{ readonly token: string; readonly fromServiceAccount: boolean } | null> => {
  const staticToken = (env["OA_INFERENCE_TOKEN"] ?? "").trim()
  if (staticToken.length > 0) return { token: staticToken, fromServiceAccount: false }
  const sa = loadVertexServiceAccount(env)
  if (!sa) return null

  const cacheKey = `${sa.client_email}:${sa.project_id ?? ""}`
  const nowMs = monotonicEpochNowMs()
  if (
    !forceRefresh &&
    cachedVertexToken !== null &&
    cachedVertexToken.cacheKey === cacheKey &&
    cachedVertexToken.expiresAtMs > nowMs
  ) {
    return { token: cachedVertexToken.accessToken, fromServiceAccount: true }
  }
  if (!forceRefresh && inFlightTokenPromise !== null) {
    return { token: await inFlightTokenPromise, fromServiceAccount: true }
  }

  const doMint = async (): Promise<string> => {
    const assertion = signServiceAccountJwt(sa, Math.floor(monotonicEpochNowMs() / 1000))
    const tokenUri = sa.token_uri ?? DEFAULT_TOKEN_URI
    const res = await fetchImpl(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      })
    })
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 240)
      throw new VertexTokenExchangeError({
        message: `Vertex OAuth token exchange failed (HTTP ${res.status}): ${detail}`
      })
    }
    const data = (await res.json()) as Record<string, unknown>
    const accessToken = typeof data["access_token"] === "string" ? data["access_token"].trim() : ""
    if (accessToken.length === 0) {
      throw new VertexTokenExchangeError({
        message: "Vertex OAuth token exchange returned an empty access_token."
      })
    }
    cachedVertexToken = {
      cacheKey,
      accessToken,
      expiresAtMs: monotonicEpochNowMs() + VERTEX_TOKEN_TTL_MS
    }
    return accessToken
  }

  const promise = doMint()
  inFlightTokenPromise = promise
  try {
    return { token: await promise, fromServiceAccount: true }
  } finally {
    if (inFlightTokenPromise === promise) inFlightTokenPromise = null
  }
}

export const resolveConfidentialQwen4Upstream = (
  env: Readonly<Record<string, string | undefined>>
): { readonly url: string; readonly token: string } | null => {
  const rawUrl = (env["OA_CONFIDENTIAL_QWEN4_URL"] ?? "").trim()
  if (rawUrl.length === 0) return null
  return {
    url: normalizeChatCompletionsUrl(rawUrl),
    token: (env["OA_CONFIDENTIAL_QWEN4_TOKEN"] ?? "").trim()
  }
}

const cancelResponseBodySafely = async (res: Response): Promise<boolean> => {
  if (!res.body) return false
  try {
    await res.body.cancel()
    return true
  } catch {
    return false
  }
}

export const shouldFallbackToNextEndpoint = (status: number): boolean =>
  status === 429 || status === 500 || status === 502 || status === 503 || status === 504

export interface SwarmCandidateRequestInit {
  readonly url: string
  readonly method: "POST"
  readonly headers: Readonly<Record<string, string>>
  readonly bodyText: string
  readonly signal: AbortSignal
  readonly cacheSalt: string
  readonly fetchImpl: typeof fetch
  readonly endpointPath?: OaciEndpointPath | undefined
  readonly onSwarmTurnCompleted?: ((envelope: SwarmAuditEnvelope) => void | Promise<void>) | undefined
}

export type DispatchSwarmCandidateFn = (
  candidate: SelectedFleetCandidate,
  reqInit: SwarmCandidateRequestInit
) => Promise<Response>

export const meshTierToOaciAtLevel = (tier: MeshPrivacyTier): OaciAtLevel => {
  if (tier === "tee") return "tee"
  if (tier === "bare-metal") return "measured-bare-metal"
  if (tier === "hardened-os") return "hardened-os"
  return "open"
}

const resolveCandidateOaciKeysUrl = (candidate: SelectedFleetCandidate): string | undefined =>
  candidate.backend.oaciKeysUrl ?? candidate.backend.pylonMeta?.oaciKeysUrl

const isOaciSwarmCandidateEnabled = (candidate: SelectedFleetCandidate): boolean =>
  candidate.plane === 3 &&
  (resolveCandidateOaciKeysUrl(candidate) !== undefined ||
    candidate.backend.oaciEnabled === true ||
    candidate.backend.pylonMeta?.oaciEnabled === true ||
    candidate.backend.chatCompletionsUrl.includes("/v1/oaci/"))

export interface PsionicFleetFetchSuccess {
  readonly ok: true
  readonly response: Response
  readonly candidate: SelectedFleetCandidate
  readonly lease: InflightTurnLease
}

export type PsionicFleetFetchResult =
  | PsionicFleetFetchSuccess
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }

export const performPsionicFleetFetch = async (input: {
  readonly fleetRouter: FleetTurnLeaseTracker
  readonly candidates: ReadonlyArray<SelectedFleetCandidate>
  readonly estimatedPromptTokens: number
  readonly bodyText: string
  readonly fetchImpl: typeof fetch
  readonly signal: AbortSignal
  readonly cacheSalt: string
  readonly endpointPath?: OaciEndpointPath | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly dispatchSwarmCandidate?: DispatchSwarmCandidateFn | undefined
  readonly onSwarmTurnCompleted?: ((envelope: SwarmAuditEnvelope) => void | Promise<void>) | undefined
  readonly oaciDispatcher?: OaciSwarmDispatcher | undefined
  readonly oaciRequestedMinTier?: OaciAtLevel | undefined
  readonly oaciZdrRequired?: boolean | undefined
  readonly oaciCryptoPolicy?: OaciCryptoPolicy | undefined
  readonly oaciAdmittedReleaseIds?: ReadonlyArray<string> | undefined
  readonly oaciAllowedMeasurements?: ReadonlyArray<string> | undefined
  readonly oaciAllowUnquotedOpenTier?: boolean | undefined
  readonly oaciProvider?: Oa3eCryptoProvider | undefined
  readonly oaciNowMs?: (() => number) | undefined
}): Promise<PsionicFleetFetchResult> => {
  let lastErrorResp: {
    readonly response: Response
    readonly candidate: SelectedFleetCandidate
    readonly lease: InflightTurnLease
  } | null = null

  const endpointPath: OaciEndpointPath = input.endpointPath ?? "/v1/chat/completions"

  for (let i = 0; i < input.candidates.length; i++) {
    const candidate = input.candidates[i]!
    const hasNext = i + 1 < input.candidates.length
    const lease = input.fleetRouter.beginInflightTurn(
      candidate.backend.id,
      input.estimatedPromptTokens
    )

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...(input.extraHeaders ?? {})
      }
      if (candidate.backend.token.length > 0) {
        headers["authorization"] = `Bearer ${candidate.backend.token}`
      }
      if (input.cacheSalt.length > 0) {
        headers["x-psionic-cache-salt"] = input.cacheSalt
      }
      const targetUrl =
        endpointPath === "/v1/completions"
          ? deriveBaseOriginEndpoint(candidate.backend.chatCompletionsUrl, "/v1/completions")
          : candidate.backend.chatCompletionsUrl
      if (candidate.plane === 0 && candidate.backend.hostAuth !== undefined) {
        const signedHostHeaders = buildSignedPlane0InferHeaders({
          auth: candidate.backend.hostAuth,
          method: "POST",
          url: targetUrl,
          bodyText: input.bodyText,
          ...(input.oaciNowMs !== undefined ? { nowMs: input.oaciNowMs() } : {})
        })
        if (signedHostHeaders !== null) {
          Object.assign(headers, signedHostHeaders)
        }
      }

      const oaciKeysUrl = resolveCandidateOaciKeysUrl(candidate)
      const res =
        candidate.plane === 3 && input.dispatchSwarmCandidate !== undefined
          ? await input.dispatchSwarmCandidate(candidate, {
              url: targetUrl,
              method: "POST",
              headers,
              bodyText: input.bodyText,
              signal: input.signal,
              cacheSalt: input.cacheSalt,
              fetchImpl: input.fetchImpl,
              endpointPath,
              onSwarmTurnCompleted: input.onSwarmTurnCompleted
            })
          : isOaciSwarmCandidateEnabled(candidate)
            ? await dispatchOaciSwarmCompletion(
                {
                  candidate: {
                    backend: {
                      id: candidate.backend.id,
                      chatCompletionsUrl: targetUrl,
                      ...(oaciKeysUrl !== undefined ? { oaciKeysUrl } : {}),
                      token: candidate.backend.token
                    },
                    ...(candidate.backend.pylonMeta?.modelMerkleRoot
                      ? { expectedModelMerkleRoot: candidate.backend.pylonMeta.modelMerkleRoot }
                      : {}),
                    ...(candidate.backend.pylonMeta?.loraSha256 !== undefined
                      ? { expectedLoraSha256: candidate.backend.pylonMeta.loraSha256 }
                      : {})
                  },
                  bodyText: input.bodyText,
                  endpointPath,
                  requestedMinTier:
                    input.oaciRequestedMinTier ?? meshTierToOaciAtLevel(candidate.servedTier),
                  zdrRequired: input.oaciZdrRequired ?? candidate.servedTier === "tee",
                  ...(input.oaciCryptoPolicy !== undefined
                    ? { cryptoPolicy: input.oaciCryptoPolicy }
                    : {}),
                  ...(input.oaciAdmittedReleaseIds !== undefined
                    ? { admittedReleaseIds: input.oaciAdmittedReleaseIds }
                    : {}),
                  ...(input.oaciAllowedMeasurements !== undefined
                    ? { allowedMeasurements: input.oaciAllowedMeasurements }
                    : {}),
                  ...(input.oaciAllowUnquotedOpenTier !== undefined
                    ? { allowUnquotedOpenTier: input.oaciAllowUnquotedOpenTier }
                    : {}),
                  ...(input.onSwarmTurnCompleted !== undefined
                    ? { onSwarmTurnCompleted: input.onSwarmTurnCompleted }
                    : {}),
                  signal: input.signal,
                  fetchImpl: input.fetchImpl,
                  ...(input.oaciProvider !== undefined ? { provider: input.oaciProvider } : {}),
                  ...(input.oaciNowMs !== undefined ? { nowMs: input.oaciNowMs } : {})
                },
                input.oaciDispatcher
              )
            : await input.fetchImpl(targetUrl, {
                method: "POST",
                headers,
                body: input.bodyText,
                signal: input.signal
              })

      if (hasNext && shouldFallbackToNextEndpoint(res.status)) {
        await cancelResponseBodySafely(res)
        lease.release({ ok: false, status: res.status })
        lastErrorResp = { response: res, candidate, lease }
        continue
      }
      return { ok: true, response: res, candidate, lease }
    } catch (err) {
      lease.release({ ok: false, status: 0 })
      if (input.signal.aborted) {
        return {
          ok: false,
          status: 499,
          code: "client_closed",
          error: "Inference request cancelled."
        }
      }
      if (!hasNext) {
        return {
          ok: false,
          status: 502,
          code: "upstream_unreachable",
          error:
            err instanceof Error
              ? `Confidential Cloud Psionic Qwen 4 Abliterated was not reached: ${err.message}`
              : "Confidential Cloud Psionic Qwen 4 Abliterated was not reached"
        }
      }
    }
  }

  if (lastErrorResp) {
    return {
      ok: true,
      response: lastErrorResp.response,
      candidate: lastErrorResp.candidate,
      lease: lastErrorResp.lease
    }
  }
  return {
    ok: false,
    status: 502,
    code: "upstream_unreachable",
    error: "Psionic fleet upstream was not reached"
  }
}

export const resolveInferenceUpstreamUrls = (
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> => {
  const configured = (env["OA_INFERENCE_URL"] ?? "").trim()
  const fallback = (env["OA_INFERENCE_FALLBACK_URL"] ?? "").trim()
  if (configured.length > 0) return fallback.length > 0 ? [configured, fallback] : [configured]
  const sa = loadVertexServiceAccount(env)
  const project = (
    env["OA_VERTEX_PROJECT"] ??
    env["GOOGLE_CLOUD_PROJECT"] ??
    sa?.project_id ??
    ""
  ).trim()
  if (project.length === 0) return []
  const encodedProject = encodeURIComponent(project)
  return [
    `https://aiplatform.us.rep.googleapis.com/v1/projects/${encodedProject}/locations/us/endpoints/openapi/chat/completions`,
    `https://aiplatform.googleapis.com/v1/projects/${encodedProject}/locations/global/endpoints/openapi/chat/completions`
  ]
}

const deriveVertexBackendId = (url: string, index: number): string => {
  if (url.includes("/locations/us/")) return "vertex-us"
  if (url.includes("/locations/global/")) return "vertex-global"
  return index === 0 ? "vertex-primary" : `vertex-fallback-${index}`
}

export const performUpstreamFetch = async (
  urls: ReadonlyArray<string>,
  bodyText: string,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<
  | { readonly ok: true; readonly response: Response; readonly backendId: string }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> => {
  const initialAuth = await mintVertexAccessToken(env, fetchImpl, false)
  if (!initialAuth) {
    return {
      ok: false,
      status: 503,
      code: "inference_not_configured",
      error: "Hosted inference credentials are not configured on this control plane."
    }
  }
  let token = initialAuth.token
  const canRefresh = initialAuth.fromServiceAccount
  let refreshedOnce = false
  let lastResponse: Response | null = null
  let lastBackendId = "vertex-primary"

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i]!
    const backendId = deriveVertexBackendId(url, i)
    const hasNext = i + 1 < urls.length
    try {
      let res = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: bodyText,
        signal
      })

      if (res.status === 401 && canRefresh && !refreshedOnce) {
        refreshedOnce = true
        await cancelResponseBodySafely(res)
        const refreshed = await mintVertexAccessToken(env, fetchImpl, true)
        if (refreshed) {
          token = refreshed.token
          res = await fetchImpl(url, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: bodyText,
            signal
          })
        }
      }

      if (hasNext && shouldFallbackToNextEndpoint(res.status)) {
        await cancelResponseBodySafely(res)
        lastResponse = res
        lastBackendId = backendId
        continue
      }
      return { ok: true, response: res, backendId }
    } catch (err) {
      if (signal.aborted) {
        return {
          ok: false,
          status: 499,
          code: "client_closed",
          error: "Inference request cancelled."
        }
      }
      if (!hasNext) {
        return {
          ok: false,
          status: 502,
          code: "upstream_unreachable",
          error:
            err instanceof Error
              ? `the model was not reached: ${err.message}`
              : "the model was not reached"
        }
      }
    }
  }

  if (lastResponse) return { ok: true, response: lastResponse, backendId: lastBackendId }
  return {
    ok: false,
    status: 502,
    code: "upstream_unreachable",
    error: "the model was not reached"
  }
}

export interface ParsedInferenceUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  /** Thinking / reasoning tokens included inside `outputTokens` (billed at output rate). */
  readonly reasoningTokens?: number | undefined
}

const parseUsageObject = (
  raw: unknown,
  envelope?: Record<string, unknown> | null
): ParsedInferenceUsage | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const inputTokens =
    typeof rec["prompt_tokens"] === "number" && Number.isFinite(rec["prompt_tokens"])
      ? Math.max(0, Math.trunc(rec["prompt_tokens"]))
      : typeof rec["input_tokens"] === "number" && Number.isFinite(rec["input_tokens"])
        ? Math.max(0, Math.trunc(rec["input_tokens"]))
        : 0
  const outputTokens =
    typeof rec["completion_tokens"] === "number" && Number.isFinite(rec["completion_tokens"])
      ? Math.max(0, Math.trunc(rec["completion_tokens"]))
      : typeof rec["output_tokens"] === "number" && Number.isFinite(rec["output_tokens"])
        ? Math.max(0, Math.trunc(rec["output_tokens"]))
        : 0
  const details =
    typeof rec["prompt_tokens_details"] === "object" &&
    rec["prompt_tokens_details"] !== null &&
    !Array.isArray(rec["prompt_tokens_details"])
      ? (rec["prompt_tokens_details"] as Record<string, unknown>)
      : null
  const cachedInputTokens =
    details && typeof details["cached_tokens"] === "number" && Number.isFinite(details["cached_tokens"])
      ? Math.max(0, Math.trunc(details["cached_tokens"]))
      : 0
  const completionDetails =
    typeof rec["completion_tokens_details"] === "object" &&
    rec["completion_tokens_details"] !== null &&
    !Array.isArray(rec["completion_tokens_details"])
      ? (rec["completion_tokens_details"] as Record<string, unknown>)
      : typeof rec["output_tokens_details"] === "object" &&
          rec["output_tokens_details"] !== null &&
          !Array.isArray(rec["output_tokens_details"])
        ? (rec["output_tokens_details"] as Record<string, unknown>)
        : null
  const psionicMetrics =
    envelope &&
    typeof envelope["psionic_metrics"] === "object" &&
    envelope["psionic_metrics"] !== null &&
    !Array.isArray(envelope["psionic_metrics"])
      ? (envelope["psionic_metrics"] as Record<string, unknown>)
      : null
  const rawReasoning =
    completionDetails &&
    typeof completionDetails["reasoning_tokens"] === "number" &&
    Number.isFinite(completionDetails["reasoning_tokens"])
      ? completionDetails["reasoning_tokens"]
      : typeof rec["reasoning_tokens"] === "number" && Number.isFinite(rec["reasoning_tokens"])
        ? rec["reasoning_tokens"]
        : typeof rec["thoughtTokens"] === "number" && Number.isFinite(rec["thoughtTokens"])
          ? rec["thoughtTokens"]
          : psionicMetrics &&
              typeof psionicMetrics["think_tokens"] === "number" &&
              Number.isFinite(psionicMetrics["think_tokens"])
            ? psionicMetrics["think_tokens"]
            : 0
  const reasoningTokens = Math.min(outputTokens, Math.max(0, Math.trunc(rawReasoning)))
  if (inputTokens === 0 && outputTokens === 0) return null
  return { inputTokens, outputTokens, cachedInputTokens, reasoningTokens }
}

export const extractUsageFromJsonBody = (bodyText: string): ParsedInferenceUsage | null => {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    return parseUsageObject(parsed["usage"], parsed)
  } catch {
    return null
  }
}

export const isTerminalSseDataPayload = (payload: string): boolean => {
  if (payload === "[DONE]") return true
  if (!payload.startsWith("{")) return false
  if (!payload.includes("finish_reason") && !payload.includes('"error"')) return false
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    if (typeof parsed["error"] === "object" && parsed["error"] !== null) return true
    const choices = parsed["choices"]
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        if (typeof choice === "object" && choice !== null) {
          const reason = (choice as Record<string, unknown>)["finish_reason"]
          if (typeof reason === "string" && reason.trim().length > 0) return true
        }
      }
    }
  } catch {
    return false
  }
  return false
}

export const isFlushableTrailingSseLine = (rawLine: string): boolean => {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0 || trimmed.startsWith(":")) return true
  if (!trimmed.startsWith("data:")) return false
  const payload = trimmed.slice(5).trim()
  if (payload === "[DONE]") return true
  if (!payload.startsWith("{")) return false
  try {
    JSON.parse(payload)
    return true
  } catch {
    return false
  }
}

export const hasSseTokenDelta = (payload: string): boolean => {
  if (!payload.startsWith("{")) return false
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    const choices = parsed["choices"]
    if (!Array.isArray(choices) || choices.length === 0) return false
    const first = choices[0]
    if (typeof first !== "object" || first === null || Array.isArray(first)) return false
    const firstRec = first as Record<string, unknown>
    if (typeof firstRec["text"] === "string" && firstRec["text"].length > 0) return true
    const delta = firstRec["delta"]
    if (typeof delta !== "object" || delta === null || Array.isArray(delta)) return false
    const d = delta as Record<string, unknown>
    if (typeof d["content"] === "string" && d["content"].length > 0) return true
    if (typeof d["reasoning_content"] === "string" && d["reasoning_content"].length > 0) return true
    if (typeof d["reasoning"] === "string" && d["reasoning"].length > 0) return true
    if (Array.isArray(d["tool_calls"]) && d["tool_calls"].length > 0) return true
    return false
  } catch {
    return false
  }
}
