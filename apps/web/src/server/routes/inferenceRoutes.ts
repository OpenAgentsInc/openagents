/**
 * OpenAgents Unified 4-Plane Inference Gateway (`POST /api/v1/inference`,
 * `POST /api/v1/chat/completions`, and `POST /api/mesh/v1/chat/completions` — `OO-01` / `#14647`):
 *
 * Accepts OpenAI-compatible Chat Completions requests from authenticated OpenAgents
 * Desktop, CLI, Cloud, and Model Mesh SDK clients (`Authorization: Bearer oa_at_...`,
 * `Authorization: Bearer oa_live_...` Mesh API key, signed session cookie, or allowlisted
 * NIP-98 Nostr HTTP auth) and routes across all 4 native OpenAgents compute planes
 * (`PLANE_0_OWNED`, `PLANE_1_CLOUD_TEE`, `PLANE_2_CLOUD_TPU`, `PLANE_3_PYLON_SWARM`)
 * via `OaFleetRouter` v2, plus Vertex AI for Gemini cloud models.
 */
import { performance } from "node:perf_hooks"
import { Data, Duration, Effect, Fiber, Queue, Stream } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  computeInferenceCostMicros,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import {
  meshPrivacyTierSatisfies,
  parseMeshPrivacyTier,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import {
  decodeInferenceRequestBodyStream,
  MAX_INFERENCE_DECODED_BYTES,
  type DecodeInferenceBodyResult,
  type SupportedInferenceContentEncoding
} from "@openagentsinc/shared/node/inference-compression.ts"
import {
  isUpstreamMalformedMediaError,
  sanitizeMultimodalMessages
} from "@openagentsinc/shared/vertex-media.ts"
import {
  applyVertexThinkingConfig,
  rewriteVertexThoughtJsonPayload,
  rewriteVertexThoughtSseLine
} from "@openagentsinc/shared/vertex-thoughts.ts"
import { resolveRequestOrigin } from "../../mcp/OAuthServer.ts"
import { Auth, AuthError, type AuthPrincipal } from "../Auth.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import {
  extractUsageFromJsonBody,
  hasSseTokenDelta,
  injectPlaneIntoOaTiming,
  isFlushableTrailingSseLine,
  isTerminalSseDataPayload,
  performPsionicFleetFetch,
  performUpstreamFetch,
  resetInferenceTokenCacheForTests,
  resolveConfidentialQwen4Upstream,
  resolveInferenceUpstreamUrls,
  type DispatchSwarmCandidateFn,
  type ParsedInferenceUsage
} from "../lib/inferenceUpstreamDispatch.ts"
import {
  buildFleetBackendsFromEnv,
  computePrefixAffinityKey,
  deriveTenantCacheSalt,
  estimateChatPromptTokens,
  OaFleetRouter,
  parseFleetModelSelector,
  projectOwnedHostCandidates,
  type FleetAtLevel,
  type FleetComputePlane,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type FleetRequestPriority,
  type FleetSwarmMode,
  type InflightTurnLease
} from "../lib/oaFleetRouter.ts"
import {
  computePercentileMs,
  formatOaTimingHeader,
  formatOaTimingSseComment,
  getSharedUpstreamClient,
  getUpstreamTransportTelemetry,
  parseUpstreamQueueWaitHeaderMs,
  type InferenceSplitTiming,
  type PooledUpstreamClient
} from "../lib/upstreamPool.ts"
import { MeshService } from "../MeshService.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  declareRoute,
  INFERENCE_ROUTE_AUTH_SPECS,
  INFERENCE_ROUTE_SPECS as BASE_INFERENCE_ROUTE_SPECS,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

class InferenceGatewayError extends Data.TaggedError("InferenceGatewayError")<{
  readonly message: string
}> {}

const ROUTE_MESH_CHAT_COMPLETIONS = {
  method: "POST",
  path: "/api/mesh/v1/chat/completions",
  authScope: "authenticated",
  summary:
    "Model Mesh OpenAI-compatible Chat Completions endpoint routed through unified 4-plane oa-fleet-router v2"
} as const satisfies DeclaredRouteSpec

const ROUTE_MESH_CHAT_COMPLETIONS_OPTIONS = {
  method: "OPTIONS",
  path: "/api/mesh/v1/chat/completions",
  authScope: "public",
  summary:
    "Prewarm TLS/HTTP2 connection to the Model Mesh /api/mesh/v1/chat/completions endpoint"
} as const satisfies DeclaredRouteSpec

export const INFERENCE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ...BASE_INFERENCE_ROUTE_SPECS,
  ROUTE_MESH_CHAT_COMPLETIONS_OPTIONS,
  ROUTE_MESH_CHAT_COMPLETIONS
]

export const CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID = "confidential/psionic-qwen4" as const
export const PSIONIC_QWEN4_FLEET_MODEL_ID = "psionic-qwen4" as const
export const CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL = "qwen4-35b-a3b" as const

export const isConfidentialPsionicModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID ||
    clean === "confidential/psionic-qwen4-35b-a3b"
  )
}

export const isPsionicFleetModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    isConfidentialPsionicModel(clean) ||
    clean === PSIONIC_QWEN4_FLEET_MODEL_ID ||
    clean === "openagents/psionic-qwen4" ||
    clean === "cloud/psionic-qwen4" ||
    clean === "psionic/qwen4-35b-a3b" ||
    clean === "qwen4-35b-a3b" ||
    clean === "qwen4-35b" ||
    clean === "qwen4-35b-a3b-q4" ||
    clean === "mesh-moa" ||
    clean === "openagents/mesh-moa" ||
    clean === "psionic/mesh-moa"
  )
}

export const INFERENCE_MODEL_MAP: Readonly<Record<string, string>> = {
  openagents: "google/gemini-4-neon",
  "openagents/cloud": "google/gemini-4-neon",
  "agent-q/agent-q": "google/gemini-4-neon",
  "agent-q": "google/gemini-4-neon",
  "google/gemini-4-neon": "google/gemini-4-neon",
  "gemini-4-neon": "google/gemini-4-neon",
  "google/gemini-4-carbon": "google/gemini-4-carbon",
  "gemini-4-carbon": "google/gemini-4-carbon",
  "google/gemini-4-hydrogen": "google/gemini-4-hydrogen",
  "gemini-4-hydrogen": "google/gemini-4-hydrogen",
  "google/gemini-4-argon": "google/gemini-4-argon",
  "gemini-4-argon": "google/gemini-4-argon",
  "google/gemini-3.8-flash": "google/gemini-3.8-flash",
  "gemini-3.8-flash": "google/gemini-3.8-flash",
  "confidential/psionic-qwen4": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "confidential/psionic-qwen4-35b-a3b": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "psionic-qwen4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "openagents/psionic-qwen4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "cloud/psionic-qwen4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "psionic/qwen4-35b-a3b": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b-q4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "openagents/mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "psionic/mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID
}

export {
  resetInferenceTokenCacheForTests,
  resolveConfidentialQwen4Upstream,
  resolveInferenceUpstreamUrls
}

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff"
    }
  }).pipe(Effect.orDie)

const buildExpectedRequestUrl = (req: HttpServerRequest.HttpServerRequest): string => {
  const candidate =
    typeof req.originalUrl === "string" &&
    (req.originalUrl.startsWith("https://") || req.originalUrl.startsWith("http://"))
      ? req.originalUrl
      : req.url
  if (candidate.startsWith("https://") || candidate.startsWith("http://")) return candidate
  const origin = resolveRequestOrigin(req.headers)
  const pathPart = candidate.startsWith("/") ? candidate : `/${candidate}`
  return `${origin}${pathPart}`
}

const parseHexPubkeySet = (raw: string | undefined): ReadonlySet<string> => {
  const out = new Set<string>()
  if (!raw) return out
  for (const part of raw.split(",")) {
    const trimmed = part.trim().toLowerCase()
    if (/^[0-9a-f]{64}$/.test(trimmed)) out.add(trimmed)
  }
  return out
}

export const isPrincipalAuthorizedForInference = (
  principal: AuthPrincipal,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean => {
  if (principal.authMethod === "dev_local") return true
  if (
    principal.meshApiKeyScopes !== undefined &&
    !principal.meshApiKeyScopes.includes("mesh:inference")
  ) {
    return false
  }
  if (principal.authMethod === "bearer" || principal.authMethod === "session_cookie") {
    return Boolean(
      (principal.workosUserId && principal.workosUserId.trim().length > 0) ||
        (principal.accountId && principal.accountId.trim().length > 0)
    )
  }
  if (principal.authMethod === "nip98") {
    const pk = (principal.nostrPubkey ?? "").trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(pk)) return false
    const allowed = new Set<string>([
      ...parseHexPubkeySet(env["OA_ADMIN_PUBKEYS"]),
      ...parseHexPubkeySet(env["OA_INFERENCE_PUBKEYS"])
    ])
    return allowed.has(pk)
  }
  return false
}

export type InferenceUpstreamTarget = "vertex" | "confidential_psionic" | "psionic_fleet"

export interface NormalizedInferenceRequest {
  readonly upstreamBody: Record<string, unknown>
  readonly model: string
  readonly rawBaseModel: string
  readonly stream: boolean
  readonly isPrivate: boolean
  readonly preferOwned: boolean
  readonly targetPrivateHostId?: string | undefined
  readonly effectiveMinTier: MeshPrivacyTier
  readonly minAtLevel: FleetAtLevel
  readonly explicitSwarmMode: FleetSwarmMode | null
  readonly upstreamTarget: InferenceUpstreamTarget
  readonly requireZdr: boolean
  readonly requestedLoraId?: string | undefined
  readonly requestedPriority?: FleetRequestPriority | undefined
}

const stripInlineImagesForTextOnlyUpstream = (
  messages: ReadonlyArray<unknown>
): ReadonlyArray<unknown> =>
  messages.map((msg) => {
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return msg
    const rec = msg as Record<string, unknown>
    const content = rec["content"]
    if (!Array.isArray(content)) return msg
    let mutated = false
    const nextContent = content.map((part) => {
      if (typeof part !== "object" || part === null || Array.isArray(part)) return part
      const partRec = part as Record<string, unknown>
      const partType =
        typeof partRec["type"] === "string" ? partRec["type"].trim().toLowerCase() : ""
      if (partType === "image_url" || partType === "input_image" || partType === "file") {
        mutated = true
        return {
          type: "text",
          text: "[Attachment omitted: Confidential Cloud Psionic Qwen 4 Abliterated is text-only]"
        }
      }
      return part
    })
    return mutated ? { ...rec, content: nextContent } : msg
  })

export const normalizeInferenceRequestBody = (
  raw: unknown,
  opts?: {
    readonly headerMinTier?: string | undefined
    readonly keyMinTier?: MeshPrivacyTier | undefined
  }
):
  | { readonly ok: true; readonly value: NormalizedInferenceRequest }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Chat Completions request needs a JSON object body"
    }
  }
  const rec = raw as Record<string, unknown>
  const messages = rec["messages"]
  if (!Array.isArray(messages) || messages.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Chat Completions request needs messages"
    }
  }
  const rawModel = typeof rec["model"] === "string" ? rec["model"].trim() : ""
  const parsedSelector = parseFleetModelSelector({
    rawModel,
    headerMinTier: opts?.headerMinTier,
    keyMinTier: opts?.keyMinTier
  })
  if (!parsedSelector.ok) {
    return {
      ok: false,
      status: 400,
      code: parsedSelector.code,
      error: parsedSelector.error
    }
  }
  const requestedModel = parsedSelector.value.baseModel.toLowerCase()
  const mappedUpstream = INFERENCE_MODEL_MAP[requestedModel]
  if (!mappedUpstream) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_model",
      error: "this route does not serve that model"
    }
  }

  const extraBodyRec =
    typeof rec["extra_body"] === "object" &&
    rec["extra_body"] !== null &&
    !Array.isArray(rec["extra_body"])
      ? (rec["extra_body"] as Record<string, unknown>)
      : null

  const isPrivate = parsedSelector.value.isPrivate || extraBodyRec?.["private"] === true
  const preferOwned = extraBodyRec?.["prefer_owned"] === true
  const targetPrivateHostId =
    typeof extraBodyRec?.["private_host_id"] === "string" &&
    (extraBodyRec["private_host_id"] as string).trim().length > 0
      ? (extraBodyRec["private_host_id"] as string).trim()
      : undefined

  // Any @private / @incognito or explicit swarm-mode selector routes through 4-plane Psionic Fleet
  const forceFleetBySelector = isPrivate || parsedSelector.value.explicitSwarmMode !== null
  const upstreamModel =
    forceFleetBySelector && !isPsionicFleetModel(mappedUpstream)
      ? PSIONIC_QWEN4_FLEET_MODEL_ID
      : mappedUpstream

  const isStrictConfidentialPsionic = isConfidentialPsionicModel(upstreamModel)
  const isAnyPsionic = isPsionicFleetModel(upstreamModel)
  const requireZdr =
    isStrictConfidentialPsionic || rec["zdr"] === true || extraBodyRec?.["zdr"] === true
  const requestedLoraId =
    typeof rec["lora_id"] === "string" && rec["lora_id"].trim().length > 0
      ? rec["lora_id"].trim()
      : typeof extraBodyRec?.["lora_id"] === "string" &&
          (extraBodyRec["lora_id"] as string).trim().length > 0
        ? (extraBodyRec["lora_id"] as string).trim()
        : undefined
  const rawPriority =
    typeof extraBodyRec?.["priority"] === "string" ? extraBodyRec["priority"].trim() : ""
  const requestedPriority: FleetRequestPriority | undefined =
    rawPriority === "P0_interactive_paid" ||
    rawPriority === "P1_interactive_spillover" ||
    rawPriority === "P2_surgical_lora_train" ||
    rawPriority === "P3_offline_eval_rsi"
      ? rawPriority
      : undefined
  const stream = rec["stream"] === true
  const rawCap =
    typeof rec["max_tokens"] === "number" && Number.isFinite(rec["max_tokens"])
      ? rec["max_tokens"]
      : typeof rec["max_completion_tokens"] === "number" &&
          Number.isFinite(rec["max_completion_tokens"])
        ? rec["max_completion_tokens"]
        : 8192
  const maxAllowedTokens = isAnyPsionic ? 16384 : 65536
  const maxTokens = Math.max(1, Math.min(maxAllowedTokens, Math.trunc(rawCap)))

  const upstreamBody: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rec)) {
    if (
      key === "store" ||
      key === "max_completion_tokens" ||
      key === "user" ||
      key === "zdr" ||
      key === "prompt_tokens_hint"
    ) {
      continue
    }
    if (isAnyPsionic && key === "extra_body") continue
    upstreamBody[key] = value
  }
  upstreamBody["model"] = isAnyPsionic ? CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL : upstreamModel
  upstreamBody["max_tokens"] = maxTokens
  if (isAnyPsionic && upstreamBody["cache_prompt"] === undefined) {
    upstreamBody["cache_prompt"] = true
  }
  if (isAnyPsionic && Array.isArray(upstreamBody["messages"])) {
    upstreamBody["messages"] = stripInlineImagesForTextOnlyUpstream(upstreamBody["messages"])
  }
  if (Array.isArray(upstreamBody["tools"]) && upstreamBody["tools"].length > 1) {
    const rawTools = upstreamBody["tools"] as ReadonlyArray<unknown>
    const toolNameOf = (item: unknown): string => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return ""
      const itemRec = item as Record<string, unknown>
      const fn = itemRec["function"]
      if (typeof fn === "object" && fn !== null && !Array.isArray(fn)) {
        const fnName = (fn as Record<string, unknown>)["name"]
        if (typeof fnName === "string") return fnName
      }
      return typeof itemRec["name"] === "string" ? itemRec["name"] : ""
    }
    upstreamBody["tools"] = [...rawTools].sort((a, b) => toolNameOf(a).localeCompare(toolNameOf(b)))
  }
  if (!isAnyPsionic) {
    applyVertexThinkingConfig(upstreamBody, rec)
  }
  if (stream) {
    const existingOpts =
      typeof rec["stream_options"] === "object" &&
      rec["stream_options"] !== null &&
      !Array.isArray(rec["stream_options"])
        ? (rec["stream_options"] as Record<string, unknown>)
        : {}
    upstreamBody["stream_options"] = { ...existingOpts, include_usage: true }
  }
  return {
    ok: true,
    value: {
      upstreamBody,
      model: upstreamModel,
      rawBaseModel: requestedModel,
      stream,
      isPrivate,
      preferOwned,
      ...(targetPrivateHostId !== undefined ? { targetPrivateHostId } : {}),
      effectiveMinTier: parsedSelector.value.effectiveMinTier,
      minAtLevel: parsedSelector.value.minAtLevel,
      explicitSwarmMode: parsedSelector.value.explicitSwarmMode,
      upstreamTarget: isStrictConfidentialPsionic
        ? "confidential_psionic"
        : isAnyPsionic
          ? "psionic_fleet"
          : "vertex",
      requireZdr,
      ...(requestedLoraId !== undefined ? { requestedLoraId } : {}),
      ...(requestedPriority !== undefined ? { requestedPriority } : {})
    }
  }
}

export {
  decodeInferenceRequestBodyStream,
  MAX_INFERENCE_DECODED_BYTES,
  type DecodeInferenceBodyResult,
  type SupportedInferenceContentEncoding
}

export const DEFAULT_INFERENCE_SSE_KEEPALIVE_MS = 15_000
export const STREAM_INTERRUPTED_ERROR_CODE = "stream_interrupted"
export const STREAM_INTERRUPTED_ERROR_MESSAGE =
  "Upstream inference stream interrupted before completion (timeout or connection reset). If generating a large file write or edit, split it into smaller incremental steps."

export interface InferenceRoutesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly pooledClient?: PooledUpstreamClient | undefined
  readonly fleetRouter?: OaFleetRouter | undefined
  readonly dispatchSwarmCandidate?: DispatchSwarmCandidateFn | undefined
  readonly enableFleetHealthPolling?: boolean | undefined
  readonly fleetHealthPollIntervalMs?: number | undefined
  readonly onTimingSample?: ((sample: InferenceSplitTiming) => void) | undefined
  readonly maxDecodedBytes?: number | undefined
  readonly sseKeepaliveIntervalMs?: number | undefined
  readonly servedTier?: MeshPrivacyTier | undefined
}

export const makeInferenceRoutes = (options?: InferenceRoutesOptions) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const creditLedger = creditLedgerOpt._tag === "Some" ? creditLedgerOpt.value : null
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const teamProjectStore = teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : null
      const meshServiceOpt = yield* Effect.serviceOption(MeshService)
      const meshService = meshServiceOpt._tag === "Some" ? meshServiceOpt.value : null
      const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const desktopHostHub = desktopHostHubOpt._tag === "Some" ? desktopHostHubOpt.value : null

      const env = options?.env ?? process.env
      const pooledClient = options?.pooledClient ?? getSharedUpstreamClient(env)
      const fetchImpl = options?.fetchImpl ?? pooledClient.fetch
      const fleetRouter =
        options?.fleetRouter ?? new OaFleetRouter({ backends: buildFleetBackendsFromEnv(env) })
      if (options?.enableFleetHealthPolling === true && fleetRouter.getBackends().length > 0) {
        yield* fleetRouter.startHealthPollFiber(fetchImpl, options.fleetHealthPollIntervalMs)
      }
      const maxDecodedBytes = options?.maxDecodedBytes ?? MAX_INFERENCE_DECODED_BYTES
      const rawKeepaliveEnv = Number(env["OA_INFERENCE_SSE_KEEPALIVE_MS"])
      const sseKeepaliveIntervalMs =
        options?.sseKeepaliveIntervalMs !== undefined
          ? options.sseKeepaliveIntervalMs
          : Number.isFinite(rawKeepaliveEnv) && rawKeepaliveEnv > 0
            ? Math.trunc(rawKeepaliveEnv)
            : DEFAULT_INFERENCE_SSE_KEEPALIVE_MS
      const servedTier: MeshPrivacyTier =
        options?.servedTier ?? parseMeshPrivacyTier(env["OA_INFERENCE_SERVED_TIER"]) ?? "private"

      const handlePrewarmOptions = () =>
        Effect.succeed(
          HttpServerResponse.empty({
            status: 204,
            headers: {
              allow: "POST, OPTIONS",
              "accept-encoding": "zstd, gzip",
              "cache-control": "no-store, private",
              "x-content-type-options": "nosniff",
              "x-openagents-served-tier": servedTier
            }
          })
        )

      const handleChatCompletions = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const gatewayStartMs = performance.now()
          const expectedUrl = buildExpectedRequestUrl(req)
          const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
          if (!isPrincipalAuthorizedForInference(principal, env)) {
            return yield* jsonResponse(
              {
                error: "This account or key is not authorized for OpenAgents hosted inference.",
                code: "forbidden"
              },
              403
            )
          }

          const rawTeamHeader = req.headers["x-openagents-team-id"]
          const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""

          const meterCredits =
            creditLedger !== null &&
            principal.authMethod !== "dev_local" &&
            principal.authMethod !== "nip98" &&
            principal.accountId.trim().length > 0

          const resolvedBilling = yield* resolveEffectiveBillingTarget({
            accountId: principal.accountId,
            email: principal.email,
            organizationId: principal.organizationId,
            requestedTeamId,
            strictTeamMembership: true,
            teamProjectStore,
            creditLedger: meterCredits ? creditLedger : null
          })
          if (!resolvedBilling.ok) {
            return yield* jsonResponse(
              { error: resolvedBilling.error, code: "forbidden" },
              resolvedBilling.status
            )
          }
          const billingTeamId = resolvedBilling.billingTeamId
          const billingAccountId = resolvedBilling.billingAccountId

          const decodedBody = yield* Effect.tryPromise({
            try: () =>
              decodeInferenceRequestBodyStream(
                Stream.toReadableStream(req.stream),
                req.headers,
                maxDecodedBytes
              ),
            catch: () => new InferenceGatewayError({ message: "Unable to read request body." })
          })
          if (!decodedBody.ok) {
            return yield* jsonResponse(
              { error: decodedBody.error, code: decodedBody.code },
              decodedBody.status
            )
          }
          let parsedJson: unknown
          try {
            parsedJson = JSON.parse(decodedBody.text)
          } catch {
            return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
          }

          const rawMinTierHeader = req.headers["x-openagents-min-tier"]
          const headerMinTier =
            typeof rawMinTierHeader === "string" ? rawMinTierHeader.trim() : undefined
          const rawZdrHeader = req.headers["x-openagents-zdr"]
          const headerZdr =
            typeof rawZdrHeader === "string" &&
            (rawZdrHeader.trim() === "1" || rawZdrHeader.trim().toLowerCase() === "true")
          const rawPrivateHeader = req.headers["x-openagents-private"]
          const headerPrivate =
            typeof rawPrivateHeader === "string" &&
            (rawPrivateHeader.trim() === "1" || rawPrivateHeader.trim().toLowerCase() === "true")
          const rawPreferOwnedHeader = req.headers["x-openagents-prefer-owned"]
          const headerPreferOwned =
            typeof rawPreferOwnedHeader === "string" &&
            (rawPreferOwnedHeader.trim() === "1" ||
              rawPreferOwnedHeader.trim().toLowerCase() === "true")
          const rawPrivateHostHeader = req.headers["x-openagents-private-host"]
          const headerPrivateHostId =
            typeof rawPrivateHostHeader === "string" && rawPrivateHostHeader.trim().length > 0
              ? rawPrivateHostHeader.trim()
              : undefined
          const rawConversationHeader =
            req.headers["x-openagents-conversation-id"] ?? req.headers["x-session-id"]
          const conversationHint =
            typeof rawConversationHeader === "string" ? rawConversationHeader.trim() : undefined
          const rawZoneHeader = req.headers["x-openagents-preferred-zone"]
          const preferredZone =
            typeof rawZoneHeader === "string" && rawZoneHeader.trim().length > 0
              ? rawZoneHeader.trim()
              : undefined

          const normalized = normalizeInferenceRequestBody(parsedJson, {
            headerMinTier,
            keyMinTier: principal.meshApiKeyMinTier
          })
          if (!normalized.ok) {
            return yield* jsonResponse(
              { error: normalized.error, code: normalized.code },
              normalized.status
            )
          }

          const effectiveIsPrivate = normalized.value.isPrivate || headerPrivate
          const effectivePreferOwned = normalized.value.preferOwned || headerPreferOwned
          const targetPrivateHostId =
            headerPrivateHostId ?? normalized.value.targetPrivateHostId

          // Enforce pre-turn balance check unless this is a $0.00 owner-private PLANE_0_OWNED turn.
          if (!effectiveIsPrivate && meterCredits && creditLedger.enforceBalance) {
            const summary =
              resolvedBilling.summary ?? (yield* creditLedger.getAccountSummary(billingAccountId))
            if (summary.balanceUsdMicros <= 0) {
              const expired = Boolean(summary.starterGrant?.expired)
              return yield* jsonResponse(
                {
                  error: billingTeamId
                    ? "This team's OpenAgents credit balance is $0.00."
                    : summary.starterClaimed && expired
                      ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
                      : "Your OpenAgents credit balance is $0.00.",
                  code: "credits_exhausted_or_expired",
                  scope: billingTeamId ? "team" : "personal",
                  ...(billingTeamId ? { teamId: billingTeamId } : {}),
                  balanceUsdMicros: 0
                },
                402
              )
            }
          }

          let dynamicOwnedNodes: ReadonlyArray<FleetOwnedNodeCandidate> = []
          let dynamicSwarmPylons: ReadonlyArray<FleetPylonSwarmCandidate> = []
          if (meshService !== null) {
            const snap = yield* meshService.listRoutingCandidates(principal.accountId, {
              targetPrivateHostId
            })
            dynamicOwnedNodes = snap.ownedNodes
            dynamicSwarmPylons = snap.swarmPylons
          } else if (desktopHostHub !== null && principal.accountId.trim().length > 0) {
            const hostsRes = yield* desktopHostHub
              .listHosts(principal.accountId)
              .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
            dynamicOwnedNodes = projectOwnedHostCandidates(hostsRes.hosts, principal.accountId)
          }

          const isMeshEndpoint = expectedUrl.includes("/api/mesh/")
          const vertexUrls = resolveInferenceUpstreamUrls(env)
          const hasAny4PlaneCapacity =
            fleetRouter.getBackends().length > 0 ||
            dynamicOwnedNodes.length > 0 ||
            dynamicSwarmPylons.length > 0
          const autoMeshToFleet =
            isMeshEndpoint &&
            normalized.value.rawBaseModel === "openagents" &&
            vertexUrls.length === 0 &&
            hasAny4PlaneCapacity

          const isStrictConfidential =
            normalized.value.upstreamTarget === "confidential_psionic"
          const isPsionicRoute =
            isStrictConfidential ||
            normalized.value.upstreamTarget === "psionic_fleet" ||
            effectiveIsPrivate ||
            autoMeshToFleet
          const requireZdr = isStrictConfidential || normalized.value.requireZdr || headerZdr
          const requireTee = requireZdr || normalized.value.minAtLevel >= 4

          if (!isPsionicRoute) {
            if (!meshPrivacyTierSatisfies(servedTier, normalized.value.effectiveMinTier)) {
              return yield* jsonResponse(
                {
                  error: `Requested minimum privacy tier "${normalized.value.effectiveMinTier}" exceeds this endpoint's served tier "${servedTier}".`,
                  code: "min_tier_unsatisfied",
                  requiredTier: normalized.value.effectiveMinTier,
                  availableTier: servedTier
                },
                422
              )
            }
          }

          const psionicCacheSalt = isPsionicRoute
            ? deriveTenantCacheSalt(
                principal.accountId,
                env["OA_PSIONIC_SALT_SECRET"] ?? "oa-conf-cache-v1"
              )
            : ""
          const estimatedPromptTokens = isPsionicRoute
            ? estimateChatPromptTokens(
                parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)
                  ? (parsedJson as Record<string, unknown>)
                  : normalized.value.upstreamBody
              )
            : 0

          const upstreamBodyForDispatch =
            isPsionicRoute && normalized.value.upstreamBody["model"] !== CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL
              ? {
                  ...normalized.value.upstreamBody,
                  model: CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL
                }
              : normalized.value.upstreamBody

          const fleetPlan = isPsionicRoute
            ? fleetRouter.selectRoutePlan({
                requireTee,
                requireZdr,
                isPrivate: effectiveIsPrivate,
                preferOwned: effectivePreferOwned,
                targetPrivateHostId,
                accountId: principal.accountId,
                effectiveMinTier: normalized.value.effectiveMinTier,
                minAtLevel: normalized.value.minAtLevel,
                explicitSwarmMode: normalized.value.explicitSwarmMode,
                expectedModelMerkleRoot: env["OA_PSIONIC_MODEL_MERKLE_ROOT"],
                estimatedPromptTokens,
                affinityKey: computePrefixAffinityKey({
                  tenantSalt: psionicCacheSalt,
                  body: upstreamBodyForDispatch,
                  conversationHint
                }),
                requestedLoraId: normalized.value.requestedLoraId,
                priority: normalized.value.requestedPriority,
                preferredZone,
                ownedNodes: dynamicOwnedNodes,
                swarmPylons: dynamicSwarmPylons
              })
            : null

          if (isPsionicRoute && fleetPlan && !fleetPlan.ok) {
            const status =
              fleetPlan.errorStatus ??
              (fleetPlan.errorCode === "priority_rejected"
                ? 429
                : fleetPlan.errorCode === "context_exceeded"
                  ? 400
                  : 503)
            return yield* jsonResponse(
              {
                error:
                  fleetPlan.errorMessage ??
                  "Confidential Cloud Psionic Qwen 4 Abliterated upstream is not configured.",
                code: fleetPlan.errorCode ?? "inference_not_configured"
              },
              status
            )
          }

          const upstreamUrls = isPsionicRoute ? [] : vertexUrls
          if (!isPsionicRoute && upstreamUrls.length === 0) {
            return yield* jsonResponse(
              {
                error: "Hosted inference upstream project is not configured.",
                code: "inference_not_configured"
              },
              503
            )
          }

          const controller = new AbortController()
          const upstreamBodyText = JSON.stringify(upstreamBodyForDispatch)
          const dispatchStartMs = performance.now()
          const gatewayMs = Math.max(0, dispatchStartMs - gatewayStartMs)

          let activeLease: InflightTurnLease | null = null
          let effectiveServedTier: MeshPrivacyTier = servedTier
          let teeHeaderValue: string | null = null
          let chosenBackendId = "vertex-primary"
          let chosenPlane: FleetComputePlane | null = null
          let upstream: Response

          if (isPsionicRoute && fleetPlan) {
            const psionicOutcome = yield* Effect.tryPromise({
              try: () =>
                performPsionicFleetFetch({
                  fleetRouter,
                  candidates: fleetPlan.candidates,
                  estimatedPromptTokens,
                  bodyText: upstreamBodyText,
                  fetchImpl,
                  signal: controller.signal,
                  cacheSalt: psionicCacheSalt,
                  dispatchSwarmCandidate: options?.dispatchSwarmCandidate
                }),
              catch: (err) =>
                new InferenceGatewayError({
                  message: err instanceof Error ? err.message : "Inference upstream failed."
                })
            })
            if (!psionicOutcome.ok) {
              controller.abort()
              return yield* jsonResponse(
                { error: psionicOutcome.error, code: psionicOutcome.code },
                psionicOutcome.status
              )
            }
            upstream = psionicOutcome.response
            activeLease = psionicOutcome.lease
            effectiveServedTier = psionicOutcome.candidate.servedTier
            teeHeaderValue = psionicOutcome.candidate.teeHeaderValue
            chosenBackendId = psionicOutcome.candidate.backend.id
            chosenPlane = psionicOutcome.candidate.plane
          } else {
            const vertexOutcome = yield* Effect.tryPromise({
              try: () =>
                performUpstreamFetch(
                  upstreamUrls,
                  upstreamBodyText,
                  env,
                  fetchImpl,
                  controller.signal
                ),
              catch: (err) =>
                new InferenceGatewayError({
                  message: err instanceof Error ? err.message : "Inference upstream failed."
                })
            })
            if (!vertexOutcome.ok) {
              controller.abort()
              return yield* jsonResponse(
                { error: vertexOutcome.error, code: vertexOutcome.code },
                vertexOutcome.status
              )
            }
            upstream = vertexOutcome.response
            chosenBackendId = vertexOutcome.backendId
          }

          if (!meshPrivacyTierSatisfies(effectiveServedTier, normalized.value.effectiveMinTier)) {
            activeLease?.release({ ok: false, status: 422 })
            controller.abort()
            return yield* jsonResponse(
              {
                error: `Requested minimum privacy tier "${normalized.value.effectiveMinTier}" exceeds this endpoint's served tier "${effectiveServedTier}".`,
                code: "min_tier_unsatisfied",
                requiredTier: normalized.value.effectiveMinTier,
                availableTier: effectiveServedTier
              },
              422
            )
          }

          if (
            !isPsionicRoute &&
            upstream.status === 400 &&
            Array.isArray(normalized.value.upstreamBody["messages"])
          ) {
            const errText = yield* Effect.tryPromise({
              try: () => upstream.text(),
              catch: () =>
                new InferenceGatewayError({ message: "Unable to read upstream error body." })
            }).pipe(Effect.orElseSucceed(() => ""))
            if (isUpstreamMalformedMediaError(400, errText)) {
              const stripped = sanitizeMultimodalMessages(
                normalized.value.upstreamBody["messages"],
                {
                  stripAllInlineMedia: true,
                  stripReason:
                    "upstream model could not decode inline attachment (malformed or corrupted file)"
                }
              )
              if (stripped.mutated) {
                const retryBodyText = JSON.stringify({
                  ...normalized.value.upstreamBody,
                  messages: stripped.messages
                })
                const retryOutcome = yield* Effect.tryPromise({
                  try: () =>
                    performUpstreamFetch(
                      upstreamUrls,
                      retryBodyText,
                      env,
                      fetchImpl,
                      controller.signal
                    ),
                  catch: (err) =>
                    new InferenceGatewayError({
                      message:
                        err instanceof Error ? err.message : "Inference upstream retry failed."
                    })
                })
                if (!retryOutcome.ok) {
                  controller.abort()
                  return yield* jsonResponse(
                    { error: retryOutcome.error, code: retryOutcome.code },
                    retryOutcome.status
                  )
                }
                upstream = retryOutcome.response
                chosenBackendId = retryOutcome.backendId
              } else {
                upstream = new Response(errText, {
                  status: upstream.status,
                  statusText: upstream.statusText,
                  headers: upstream.headers
                })
              }
            } else {
              upstream = new Response(errText, {
                status: upstream.status,
                statusText: upstream.statusText,
                headers: upstream.headers
              })
            }
          }

          const transportTelemetry = getUpstreamTransportTelemetry(upstream)
          const headersArrivedMs = Math.max(0, performance.now() - dispatchStartMs)
          const upstreamConnectMs = transportTelemetry
            ? transportTelemetry.upstreamConnectMs
            : headersArrivedMs
          const socketReused = transportTelemetry?.socketReused ?? false
          const queueWaitMs = parseUpstreamQueueWaitHeaderMs(upstream.headers)

          const upstreamContentType =
            upstream.headers.get("content-type") ??
            (normalized.value.stream ? "text/event-stream; charset=utf-8" : "application/json")

          // PLANE_0_OWNED ($0.00 owner hardware) is exempt from cloud USD credit deductions.
          const shouldBillTurn = meterCredits && chosenPlane !== 0

          const recordUsageDeductionEffect = (
            usage: ParsedInferenceUsage | null
          ): Effect.Effect<void> => {
            if (!shouldBillTurn || !creditLedger || !usage) return Effect.void
            const costMicros = computeInferenceCostMicros({
              model: normalized.value.model,
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              cachedInputTokens: usage.cachedInputTokens
            })
            if (costMicros <= 0) return Effect.void
            return creditLedger
              .deduct({
                accountId: billingAccountId,
                ...(billingTeamId
                  ? { teamId: billingTeamId, actorAccountId: principal.accountId }
                  : {}),
                amountMicros: costMicros,
                reason: `inference:${normalized.value.model}`,
                model: normalized.value.model,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cachedTokens: usage.cachedInputTokens
              })
              .pipe(Effect.ignore)
          }

          if (normalized.value.stream && upstream.ok && upstream.body) {
            const reader = upstream.body.getReader()
            const decoder = new TextDecoder()
            const encoder = new TextEncoder()
            const initialTimingHeader = injectPlaneIntoOaTiming(
              formatOaTimingHeader({
                gatewayMs,
                upstreamConnectMs,
                queueWaitMs,
                ttftMs: headersArrivedMs,
                itlP50Ms: 0,
                itlP99Ms: 0,
                backendId: chosenBackendId
              }),
              chosenPlane
            )

            const bytesStream = Stream.callback<Uint8Array>((queue) =>
              Effect.gen(function*() {
                let active = true
                let queueClosed = false
                let waitingForUpstream = false
                let sawTerminalChunk = false
                let sseCarry = ""
                let latestUsage: ParsedInferenceUsage | null = null
                let deducted = false
                let firstTokenAtMs: number | null = null
                let prevTokenAtMs: number | null = null
                let streamedTokenChunks = 0
                const itlSamplesMs: Array<number> = []
                const keepaliveBytes = encoder.encode(": keepalive\n\n")

                const flushDeductionEffect: Effect.Effect<void> = Effect.suspend(() => {
                  if (deducted) return Effect.void
                  deducted = true
                  return recordUsageDeductionEffect(latestUsage)
                })

                const processSseChunk = (chunkText: string, flushTail: boolean): string => {
                  sseCarry += chunkText
                  const lines = sseCarry.split("\n")
                  sseCarry = flushTail ? "" : (lines.pop() ?? "")
                  let out = ""
                  for (let i = 0; i < lines.length; i++) {
                    const rawLine = lines[i]!
                    const trimmed = rawLine.trim()
                    if (trimmed.startsWith("data:")) {
                      const payload = trimmed.slice(5).trim()
                      if (!sawTerminalChunk && isTerminalSseDataPayload(payload)) {
                        sawTerminalChunk = true
                      }
                      if (payload && payload !== "[DONE]" && hasSseTokenDelta(payload)) {
                        const nowTokenMs = performance.now()
                        streamedTokenChunks += 1
                        if (firstTokenAtMs === null) {
                          firstTokenAtMs = nowTokenMs
                          activeLease?.markFirstToken()
                        } else if (prevTokenAtMs !== null) {
                          itlSamplesMs.push(Math.max(0, nowTokenMs - prevTokenAtMs))
                        }
                        prevTokenAtMs = nowTokenMs
                      }
                      if (payload && payload !== "[DONE]" && payload.includes("usage")) {
                        const found = extractUsageFromJsonBody(payload)
                        if (found) latestUsage = found
                      }
                    }
                    const rewritten = isPsionicRoute
                      ? rawLine
                      : rewriteVertexThoughtSseLine(rawLine, { modelId: normalized.value.model })
                    const isTrailingFinalLine = flushTail && i === lines.length - 1
                    out += isTrailingFinalLine ? rewritten : `${rewritten}\n`
                  }
                  return out
                }

                const keepaliveFiber =
                  sseKeepaliveIntervalMs > 0
                    ? yield* Effect.forkScoped(
                        Effect.forever(
                          Effect.sleep(Duration.millis(sseKeepaliveIntervalMs)).pipe(
                            Effect.andThen(
                              Effect.suspend(() =>
                                active && !queueClosed && waitingForUpstream
                                  ? Queue.offer(queue, keepaliveBytes).pipe(Effect.asVoid)
                                  : Effect.void
                              )
                            )
                          )
                        )
                      )
                    : null

                yield* Effect.addFinalizer(() =>
                  Effect.gen(function*() {
                    active = false
                    queueClosed = true
                    waitingForUpstream = false
                    activeLease?.release({ ok: sawTerminalChunk, status: upstream.status })
                    if (keepaliveFiber !== null) yield* Fiber.interrupt(keepaliveFiber)
                    yield* flushDeductionEffect
                    controller.abort()
                    yield* Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore)
                  })
                )

                yield* Effect.forkScoped(
                  Effect.gen(function*() {
                    while (active) {
                      waitingForUpstream = true
                      const readResult = yield* Effect.tryPromise(() => reader.read()).pipe(
                        Effect.ensuring(
                          Effect.sync(() => {
                            waitingForUpstream = false
                          })
                        )
                      )
                      if (!active || readResult.done) break
                      if (readResult.value && readResult.value.byteLength > 0) {
                        const decoded = decoder.decode(readResult.value, { stream: true })
                        const rewrittenText = processSseChunk(decoded, false)
                        if (rewrittenText.length > 0) {
                          yield* Queue.offer(queue, encoder.encode(rewrittenText))
                        }
                      }
                    }
                    if (active) {
                      const finalTail = decoder.decode()
                      if (finalTail.length > 0) {
                        const completeText = processSseChunk(finalTail, false)
                        if (completeText.length > 0) {
                          yield* Queue.offer(queue, encoder.encode(completeText))
                        }
                      }
                      if (sseCarry.length > 0) {
                        if (isFlushableTrailingSseLine(sseCarry)) {
                          const flushedText = processSseChunk("", true)
                          if (flushedText.length > 0) {
                            yield* Queue.offer(queue, encoder.encode(`${flushedText}\n\n`))
                          }
                        } else {
                          sseCarry = ""
                        }
                      }
                    }
                  }).pipe(
                    Effect.ignore,
                    Effect.ensuring(
                      Effect.gen(function*() {
                        waitingForUpstream = false
                        if (keepaliveFiber !== null) yield* Fiber.interrupt(keepaliveFiber)
                        const streamDoneMs = performance.now()
                        const ttftMs =
                          firstTokenAtMs !== null
                            ? Math.max(0, firstTokenAtMs - dispatchStartMs)
                            : headersArrivedMs
                        const itlP50Ms = computePercentileMs(itlSamplesMs, 50)
                        const itlP99Ms = computePercentileMs(itlSamplesMs, 99)
                        const finalTiming: InferenceSplitTiming = {
                          gatewayMs,
                          upstreamConnectMs,
                          queueWaitMs,
                          ttftMs,
                          itlP50Ms,
                          itlP99Ms,
                          e2eMs: Math.max(0, streamDoneMs - gatewayStartMs),
                          cachedTokens: latestUsage?.cachedInputTokens ?? 0,
                          promptTokens: latestUsage?.inputTokens ?? estimatedPromptTokens,
                          completionTokens: latestUsage?.outputTokens ?? streamedTokenChunks,
                          backendId: chosenBackendId,
                          socketReused
                        }
                        activeLease?.release({ ok: sawTerminalChunk, status: upstream.status })
                        options?.onTimingSample?.(finalTiming)
                        if (active && !controller.signal.aborted && !queueClosed) {
                          if (!sawTerminalChunk) {
                            const errFrame = `\ndata: ${JSON.stringify({
                              error: {
                                message: STREAM_INTERRUPTED_ERROR_MESSAGE,
                                type: "server_error",
                                code: STREAM_INTERRUPTED_ERROR_CODE
                              }
                            })}\n\n`
                            yield* Queue.offer(queue, encoder.encode(errFrame)).pipe(Effect.ignore)
                          } else {
                            const timingComment = injectPlaneIntoOaTiming(
                              formatOaTimingSseComment(finalTiming),
                              chosenPlane
                            )
                            yield* Queue.offer(queue, encoder.encode(timingComment)).pipe(
                              Effect.ignore
                            )
                          }
                        }
                        queueClosed = true
                        yield* flushDeductionEffect
                        yield* Queue.end(queue).pipe(Effect.ignore)
                      })
                    )
                  )
                )
              })
            )
            return HttpServerResponse.stream(bytesStream, {
              status: upstream.status,
              headers: {
                "content-type": upstreamContentType,
                "cache-control": "no-store, private",
                "x-accel-buffering": "no",
                "x-content-type-options": "nosniff",
                "x-openagents-min-tier": normalized.value.effectiveMinTier,
                "x-openagents-served-tier": effectiveServedTier,
                "x-oa-backend": chosenBackendId,
                "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
                "x-oa-timing": initialTimingHeader,
                ...(chosenPlane !== null ? { "x-oa-plane": String(chosenPlane) } : {}),
                ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {})
              }
            })
          }

          const rawBodyText = yield* Effect.tryPromise({
            try: () => upstream.text(),
            catch: () =>
              new InferenceGatewayError({ message: "Failed reading upstream inference response." })
          })
          const jsonDoneMs = performance.now()
          activeLease?.release({ ok: upstream.ok, status: upstream.status })
          const bodyText =
            upstream.ok && !isPsionicRoute
              ? rewriteVertexThoughtJsonPayload(rawBodyText, { modelId: normalized.value.model })
              : rawBodyText
          const parsedJsonUsage = upstream.ok ? extractUsageFromJsonBody(bodyText) : null
          if (upstream.ok && parsedJsonUsage) {
            yield* recordUsageDeductionEffect(parsedJsonUsage)
          }

          const nonStreamTtftMs = Math.max(0, jsonDoneMs - dispatchStartMs)
          const nonStreamTiming: InferenceSplitTiming = {
            gatewayMs,
            upstreamConnectMs,
            queueWaitMs,
            ttftMs: nonStreamTtftMs,
            itlP50Ms: 0,
            itlP99Ms: 0,
            e2eMs: Math.max(0, jsonDoneMs - gatewayStartMs),
            cachedTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
            promptTokens: parsedJsonUsage?.inputTokens ?? estimatedPromptTokens,
            completionTokens: parsedJsonUsage?.outputTokens ?? 0,
            backendId: chosenBackendId,
            socketReused
          }
          options?.onTimingSample?.(nonStreamTiming)
          const nonStreamTimingHeader = injectPlaneIntoOaTiming(
            formatOaTimingHeader(nonStreamTiming),
            chosenPlane
          )

          return HttpServerResponse.text(bodyText, {
            status: upstream.status,
            contentType: upstreamContentType,
            headers: {
              "cache-control": "no-store, private",
              "x-content-type-options": "nosniff",
              "x-openagents-min-tier": normalized.value.effectiveMinTier,
              "x-openagents-served-tier": effectiveServedTier,
              "x-oa-backend": chosenBackendId,
              "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
              "x-oa-timing": nonStreamTimingHeader,
              ...(chosenPlane !== null ? { "x-oa-plane": String(chosenPlane) } : {}),
              ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {})
            }
          })
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse(
              {
                error: err instanceof Error ? err.message : "Inference gateway error.",
                code: "inference_error"
              },
              502
            )
          })
        )

      return [
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.prewarmOptions, handlePrewarmOptions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.openAiChatCompletionsOptions, handlePrewarmOptions),
        declareRoute(ROUTE_MESH_CHAT_COMPLETIONS_OPTIONS, handlePrewarmOptions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.chatCompletions, handleChatCompletions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.openAiChatCompletions, handleChatCompletions),
        declareRoute(ROUTE_MESH_CHAT_COMPLETIONS, handleChatCompletions)
      ]
    })
  )

export const InferenceRoutes = makeInferenceRoutes()
