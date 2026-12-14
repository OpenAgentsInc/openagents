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
import crypto from "node:crypto"
import { performance } from "node:perf_hooks"
import { Data, Duration, Effect, Fiber, Queue, Stream } from "effect"
import * as Schema from "effect/Schema"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  computeGatewayBillingReceipt,
  estimateAnthropicInputTokens,
  findGatewayCatalogModel,
  parseGatewayRoutingControls,
  type GatewayBillingReceipt
} from "@openagentsinc/shared/gateway.ts"
import {
  computeInferenceCostMicros,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import {
  isOpenAgentsHostedModelId,
  prependOpenAgentsIdentityIfMissing
} from "@openagentsinc/shared/modelIdentity.ts"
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
import { generateNostrKeypair } from "@openagentsinc/shared/swarm-xp.ts"
import { Auth, AuthError, type AuthPrincipal } from "../Auth.ts"
import { CompanyAlignmentLoraService } from "../CompanyAlignmentLoraService.ts"
import { ConvexAdminClient, type ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { effectFetchText } from "../http/effectHttp.ts"
import { GatewayV1Error, GatewayV1Service } from "../GatewayV1Service.ts"
import {
  buildGatewayReceiptHeaders,
  buildTranslatedChatRequest,
  enrichBufferedChatJsonWithReceipt,
  makeGatewayRequestId,
  preflightGatewayCatalogControls,
  resolvePlane4AuthorizedTarget,
  sanitizeBodyForUpstream,
  translateLiveChatHttpResponse
} from "../lib/gatewayWireBridge.ts"
import {
  assertUsdOnlyWebPayload,
  FleetTcoWakeupController,
  makeFleetTcoWakeupController,
  TcoPlaneTelemetryInputSchema,
  type EvaluateTcoWakeupCycleInput,
  type FleetTcoWakeupControllerApi,
  type TcoPlaneTelemetryInput
} from "../lib/fleetTcoWakeupController.ts"
import {
  extractUsageFromJsonBody,
  FLEET_GPU_MAX_CTX_TOKENS,
  FLEET_INKLING_BASE_MAX_CTX_TOKENS,
  hasSseTokenDelta,
  injectPlaneIntoOaTiming,
  isFlushableTrailingSseLine,
  isTerminalSseDataPayload,
  meshTierToOaciAtLevel,
  performPsionicFleetFetch,
  performUpstreamFetch,
  resetInferenceTokenCacheForTests,
  resolveConfidentialQwen4Upstream,
  resolveInferenceUpstreamUrls,
  type DispatchSwarmCandidateFn,
  type FleetModelFamily,
  type ParsedInferenceUsage,
  type SwarmAuditEnvelope
} from "../lib/inferenceUpstreamDispatch.ts"
import {
  buildMoaCompletionJsonPayload,
  buildMoaSseByteStream,
  defaultMoaExecVerifier,
  executeMeshMoaTurnEffect,
  formatMoaOaTimingHeader,
  type MoaExecVerifierFn
} from "../lib/meshMoaCoordinator.ts"
import {
  makeNostrRelayPublisher,
  type NostrRelayPublisherApi
} from "../lib/nostrRelayPublisher.ts"
import {
  createOaciSwarmDispatcher,
  type OaciSwarmDispatcher
} from "../lib/oaciSwarmDispatch.ts"
import {
  buildModeS2SplitDispatchOverlay,
  buildPrometheusEndpointsFromFleetBackends,
  executePlane3PostTurnSettlementEffect,
  makeWakeupBeaconPublisher,
  type SwarmIr7CheckerFn
} from "../lib/swarmTurnSettlementHook.ts"
import { SwarmXpRewardsService } from "../SwarmXpRewardsService.ts"
import {
  buildFleetBackendsFromEnv,
  computePrefixAffinityKey,
  deriveTenantCacheSalt,
  estimateChatPromptTokens,
  OaFleetRouter,
  parseFleetModelSelector,
  projectOwnedHostCandidates,
  resolvePsionicSaltSecret,
  type FleetAtLevel,
  type FleetComputePlane,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type FleetRequestPriority,
  type FleetSwarmMode,
  type InflightTurnLease
} from "../lib/oaFleetRouter.ts"
import {
  makeVlmScreenshotPrefixCache,
  VLM_MERGED_TILE_PX,
  VLM_TILE_DOMAIN,
  type VlmMultimodalRewriteOutput
} from "../lib/vlmScreenshotPrefixCache.ts"
import {
  executePlaygroundWebSearch,
  extractLatestUserQuery,
  formatWebSearchSseComment,
  FreeTierRateLimiter,
  hasWebSearchEnabled,
  injectWebSearchContextIntoMessages,
  INKLING_2_MINI_64K_MODEL_ID,
  INKLING_2_MINI_BASE_MODEL_ID,
  INKLING_2_MINI_MODEL_ID,
  INKLING_64K_MAX_CTX_TOKENS,
  INKLING_64K_MAX_OUTPUT_TOKENS,
  PlaygroundCheckpointRegistry,
  resolveBaseModelFamily,
  resolveExaConfigEffect,
  type PlaygroundCheckpointMode,
  type PlaygroundCheckpointRecord,
  type PlaygroundWebSearchOutcome,
  type RegisterPlaygroundCheckpointInput
} from "../lib/playgroundCheckpoints.ts"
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

const ROUTE_OPEN_AI_COMPLETIONS = {
  method: "POST",
  path: "/api/v1/completions",
  authScope: "authenticated",
  summary:
    "OpenAI-compatible raw text/token Completions endpoint for Inkling-2-Mini-Base, Qwen4, and checkpoint LoRAs via oa-fleet-router"
} as const satisfies DeclaredRouteSpec

const ROUTE_OPEN_AI_COMPLETIONS_OPTIONS = {
  method: "OPTIONS",
  path: "/api/v1/completions",
  authScope: "public",
  summary: "Prewarm TLS/HTTP2 connection to the /api/v1/completions endpoint"
} as const satisfies DeclaredRouteSpec

const ROUTE_ANTHROPIC_MESSAGES = {
  method: "POST",
  path: "/api/v1/messages",
  authScope: "authenticated",
  summary:
    "Anthropic-compatible Messages API bridged directly to OpenAgents' live 4-plane inference gateway (buffered + SSE)"
} as const satisfies DeclaredRouteSpec

const ROUTE_ANTHROPIC_MESSAGES_OPTIONS = {
  method: "OPTIONS",
  path: "/api/v1/messages",
  authScope: "public",
  summary: "Prewarm TLS/HTTP2 connection to /api/v1/messages"
} as const satisfies DeclaredRouteSpec

const ROUTE_ANTHROPIC_MESSAGES_COUNT = {
  method: "POST",
  path: "/api/v1/messages/count_tokens",
  authScope: "authenticated",
  summary: "Count input tokens for an Anthropic Messages payload on https://openagents.com/api/v1"
} as const satisfies DeclaredRouteSpec

const ROUTE_OPENAI_RESPONSES = {
  method: "POST",
  path: "/api/v1/responses",
  authScope: "authenticated",
  summary:
    "OpenAI Responses API bridged directly to OpenAgents' live 4-plane inference gateway (buffered + SSE)"
} as const satisfies DeclaredRouteSpec

const ROUTE_OPENAI_RESPONSES_OPTIONS = {
  method: "OPTIONS",
  path: "/api/v1/responses",
  authScope: "public",
  summary: "Prewarm TLS/HTTP2 connection to /api/v1/responses"
} as const satisfies DeclaredRouteSpec

const ROUTE_CHECKPOINTS_LIST = {
  method: "GET",
  path: "/api/v1/checkpoints",
  authScope: "authenticated",
  summary:
    "List stock OpenAgents checkpoints and org-scoped Multi-LoRA checkpoints available to the Playground and API"
} as const satisfies DeclaredRouteSpec

const ROUTE_CHECKPOINTS_REGISTER = {
  method: "POST",
  path: "/api/v1/checkpoints",
  authScope: "authenticated",
  summary: "Register an org-scoped PEFT/GGUF LoRA checkpoint for hot-loaded Multi-LoRA serving"
} as const satisfies DeclaredRouteSpec

const ROUTE_CHECKPOINTS_OPTIONS = {
  method: "OPTIONS",
  path: "/api/v1/checkpoints",
  authScope: "public",
  summary: "Prewarm /api/v1/checkpoints endpoint"
} as const satisfies DeclaredRouteSpec

const ROUTE_INTERNAL_TCO_WAKEUP_STATUS = {
  method: "GET",
  path: "/api/internal/inference/tco-wakeup",
  authScope: "internal_secret",
  summary:
    "Read unified 4-plane weekly USD-only TCO summary, recommended tpu_overflow_pct, and Standby Pylon wakeup controller state"
} as const satisfies DeclaredRouteSpec

const ROUTE_INTERNAL_TCO_WAKEUP_EVALUATE = {
  method: "POST",
  path: "/api/internal/inference/tco-wakeup/evaluate",
  authScope: "internal_secret",
  summary:
    "Run a 4-plane weekly TCO & Standby Pylon demand-wakeup evaluation cycle and return USD-only summary and wakeup beacon status"
} as const satisfies DeclaredRouteSpec

export const INFERENCE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ...BASE_INFERENCE_ROUTE_SPECS,
  ROUTE_MESH_CHAT_COMPLETIONS_OPTIONS,
  ROUTE_MESH_CHAT_COMPLETIONS,
  ROUTE_OPEN_AI_COMPLETIONS_OPTIONS,
  ROUTE_OPEN_AI_COMPLETIONS,
  ROUTE_ANTHROPIC_MESSAGES_OPTIONS,
  ROUTE_ANTHROPIC_MESSAGES,
  ROUTE_ANTHROPIC_MESSAGES_COUNT,
  ROUTE_OPENAI_RESPONSES_OPTIONS,
  ROUTE_OPENAI_RESPONSES,
  ROUTE_CHECKPOINTS_OPTIONS,
  ROUTE_CHECKPOINTS_LIST,
  ROUTE_CHECKPOINTS_REGISTER,
  ROUTE_INTERNAL_TCO_WAKEUP_STATUS,
  ROUTE_INTERNAL_TCO_WAKEUP_EVALUATE
]

export const CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID = "confidential/psionic-qwen4" as const
export const PSIONIC_QWEN4_FLEET_MODEL_ID = "psionic-qwen4" as const
export const CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL = "qwen4-35b-a3b" as const
export const PSIONIC_DEEPSEEK_V41_MODEL_ID = "psionic-deepseek-v41" as const
export const PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL = "deepseek-v4.1-flash-1017" as const

export const isConfidentialPsionicModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID ||
    clean === "confidential/psionic-qwen4-35b-a3b"
  )
}

export const isPsionicDeepseekModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === PSIONIC_DEEPSEEK_V41_MODEL_ID ||
    clean === "openagents/psionic-deepseek-v41" ||
    clean === "cloud/psionic-deepseek-v41" ||
    clean === "psionic/deepseek-v4.1-flash-1017" ||
    clean === PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL ||
    clean === "deepseek-ai/deepseek-v4.1-flash-1017" ||
    clean === "deepseek-v4.1-flash" ||
    clean === "deepseek-v41"
  )
}

export const isInklingModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === INKLING_2_MINI_64K_MODEL_ID ||
    clean === INKLING_2_MINI_MODEL_ID ||
    clean === "inkling-2-mini-1m" ||
    clean === "psionic/inkling-2-mini" ||
    clean === "openagents/inkling-2-mini" ||
    clean === "inkling-2-mini-uncensored-lora" ||
    clean === "inkling-2-mini-uncensored-maple" ||
    clean === "inkling-2-mini-uncensored-q4k" ||
    clean === "inkling-2-mini-uncensored-iq3s" ||
    clean === "inkling-2-mini-uncensored-iq2m" ||
    clean === "inkling-2-mini-abliterated-mix16g" ||
    clean === "inkling-2-mini-abliterated-mix12g" ||
    clean === INKLING_2_MINI_BASE_MODEL_ID ||
    clean === "psionic/inkling-2-mini-base" ||
    clean === "openagents/inkling-2-mini-base"
  )
}

export const isCheckpointModelSlug = (model: string): boolean =>
  model.trim().toLowerCase().startsWith("ckpt:")

export const isPsionicFleetModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    isConfidentialPsionicModel(clean) ||
    isPsionicDeepseekModel(clean) ||
    isInklingModel(clean) ||
    isCheckpointModelSlug(clean) ||
    clean === PSIONIC_QWEN4_FLEET_MODEL_ID ||
    clean === "openagents/psionic-qwen4" ||
    clean === "cloud/psionic-qwen4" ||
    clean === "psionic/qwen4-35b-a3b" ||
    clean === "qwen4-35b-a3b" ||
    clean === "qwen4-35b" ||
    clean === "qwen4-35b-a3b-q4" ||
    clean === "qwen4-35b-a3b-q4km" ||
    clean === "qwen4-35b-a3b-iq2xs" ||
    clean === "qwen4-35b-a3b-q8_0" ||
    clean === "mesh-moa" ||
    clean === "openagents/mesh-moa" ||
    clean === "psionic/mesh-moa"
  )
}

const STATIC_MODEL_QUANT_HINTS: Readonly<Record<string, string>> = {
  "qwen4-35b-a3b-q4km": "Q4_K_M",
  "qwen4-35b-a3b-iq2xs": "UD-IQ2_XS",
  "qwen4-35b-a3b-q8_0": "Q8_0",
  "inkling-2-mini-uncensored-q4k": "AD-Q4_K",
  "inkling-2-mini-uncensored-iq3s": "AD-IQ3_S",
  "inkling-2-mini-uncensored-iq2m": "AD-IQ2_M"
}

const STATIC_MODEL_LORA_DEFAULTS: Readonly<Record<string, string>> = {
  "inkling-2-mini-uncensored-lora": "inkling-2-mini-uncensored-lora",
  "inkling-2-mini-uncensored-maple": "inkling-2-mini-uncensored-maple"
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
  "qwen4-35b-a3b-q4km": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b-iq2xs": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b-q8_0": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "openagents/mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "psionic/mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "psionic-deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "openagents/psionic-deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "cloud/psionic-deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "psionic/deepseek-v4.1-flash-1017": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v4.1-flash-1017": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-ai/deepseek-v4.1-flash-1017": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v4.1-flash": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "inkling-2-mini-64k": INKLING_2_MINI_64K_MODEL_ID,
  "inkling-2-mini": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-1m": INKLING_2_MINI_MODEL_ID,
  "psionic/inkling-2-mini": INKLING_2_MINI_MODEL_ID,
  "openagents/inkling-2-mini": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-lora": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-maple": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-q4k": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-iq3s": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-iq2m": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-abliterated-mix16g": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-abliterated-mix12g": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-base": INKLING_2_MINI_BASE_MODEL_ID,
  "psionic/inkling-2-mini-base": INKLING_2_MINI_BASE_MODEL_ID,
  "openagents/inkling-2-mini-base": INKLING_2_MINI_BASE_MODEL_ID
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
  readonly modelFamily: FleetModelFamily
  readonly upstreamModelName: string
  readonly maxCtxTokens: number
  readonly isFreeTier: boolean
  readonly supportsVision: boolean
  readonly webSearchEnabled: boolean
  readonly webSearchQuery: string
  readonly resolvedCheckpoint?: PlaygroundCheckpointRecord | undefined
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
  readonly quantHint?: string | undefined
  readonly requestedPriority?: FleetRequestPriority | undefined
  readonly moaFanout?: number | undefined
  readonly modelParamsB?: number | undefined
}

export interface NormalizedCompletionsRequest {
  readonly upstreamBody: Record<string, unknown>
  readonly model: string
  readonly rawBaseModel: string
  readonly modelFamily: FleetModelFamily
  readonly upstreamModelName: string
  readonly maxCtxTokens: number
  readonly estimatedPromptTokens: number
  readonly resolvedCheckpoint?: PlaygroundCheckpointRecord | undefined
  readonly stream: boolean
  readonly isPrivate: boolean
  readonly preferOwned: boolean
  readonly targetPrivateHostId?: string | undefined
  readonly effectiveMinTier: MeshPrivacyTier
  readonly minAtLevel: FleetAtLevel
  readonly explicitSwarmMode: FleetSwarmMode | null
  readonly requireZdr: boolean
  readonly requestedLoraId?: string | undefined
  readonly quantHint?: string | undefined
  readonly requestedPriority?: FleetRequestPriority | undefined
  readonly moaFanout?: number | undefined
  readonly modelParamsB?: number | undefined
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

const stripGatewayWebSearchTools = (tools: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  tools.filter((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return true
    const typeStr =
      typeof (item as Record<string, unknown>)["type"] === "string"
        ? String((item as Record<string, unknown>)["type"]).trim().toLowerCase()
        : ""
    return typeStr !== "web_search" && typeStr !== "web_search_preview"
  })

const resolveModelDescriptor = (input: {
  readonly requestedModel: string
  readonly endpointKind: "chat" | "completions"
  readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
  readonly orgId?: string | undefined
  readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
}):
  | {
      readonly ok: true
      readonly canonicalModel: string
      readonly upstreamModelName: string
      readonly modelFamily: FleetModelFamily
      readonly maxCtxTokens: number
      readonly maxOutputTokens: number
      readonly isFreeTier: boolean
      readonly forceZdr: boolean
      readonly supportsVision: boolean
      readonly checkpoint?: PlaygroundCheckpointRecord | undefined
    }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } => {
  const lower = input.requestedModel.trim().toLowerCase()
  if (lower.startsWith("ckpt:")) {
    const registry = input.checkpointRegistry ?? new PlaygroundCheckpointRegistry()
    const ckpt = registry.resolveForOrg(
      input.requestedModel,
      input.orgId ?? "",
      input.extraCheckpoints
    )
    if (!ckpt) {
      return {
        ok: false,
        status: 404,
        code: "checkpoint_not_found",
        error: `Checkpoint "${input.requestedModel}" was not found for this organization.`
      }
    }
    if (ckpt.quarantineStatus === "quarantined") {
      return {
        ok: false,
        status: 403,
        code: "checkpoint_quarantined",
        error: `Checkpoint "${ckpt.id}" is quarantined and cannot be served.`
      }
    }
    if (input.endpointKind === "chat" && ckpt.mode === "completions") {
      return {
        ok: false,
        status: 400,
        code: "raw_base_requires_completions",
        error: `Checkpoint "${ckpt.id}" is a raw completions adapter; call POST /api/v1/completions instead.`
      }
    }
    const baseSpec = resolveBaseModelFamily(ckpt.baseModel)
    const modelFamily: FleetModelFamily = baseSpec?.modelFamily ?? ckpt.modelFamily
    return {
      ok: true,
      canonicalModel: ckpt.id,
      upstreamModelName: baseSpec?.upstreamModel ?? ckpt.baseModel,
      modelFamily,
      maxCtxTokens: baseSpec?.maxCtxTokens ?? FLEET_GPU_MAX_CTX_TOKENS,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: isConfidentialPsionicModel(ckpt.baseModel),
      supportsVision: baseSpec?.supportsVision ?? false,
      checkpoint: ckpt
    }
  }

  if (lower === "parakeet-tdt-0.6b-v3" || lower.startsWith("cohere-transcribe-")) {
    return {
      ok: false,
      status: 400,
      code: "audio_transcription_model_requires_asr_endpoint",
      error: `Model "${input.requestedModel}" is a speech-to-text ASR model. Use POST /api/audio/transcriptions instead of chat/text completions.`
    }
  }

  const mapped = INFERENCE_MODEL_MAP[lower]
  if (!mapped) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_model",
      error: "this route does not serve that model"
    }
  }

  if (mapped === INKLING_2_MINI_64K_MODEL_ID) {
    return {
      ok: true,
      canonicalModel: INKLING_2_MINI_64K_MODEL_ID,
      upstreamModelName: INKLING_2_MINI_MODEL_ID,
      modelFamily: "inkling2_mini",
      maxCtxTokens: INKLING_64K_MAX_CTX_TOKENS,
      maxOutputTokens: INKLING_64K_MAX_OUTPUT_TOKENS,
      isFreeTier: input.endpointKind === "chat",
      forceZdr: true,
      supportsVision: true
    }
  }

  if (mapped === INKLING_2_MINI_MODEL_ID) {
    return {
      ok: true,
      canonicalModel: INKLING_2_MINI_MODEL_ID,
      upstreamModelName: INKLING_2_MINI_MODEL_ID,
      modelFamily: "inkling2_mini",
      maxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: false,
      supportsVision: true
    }
  }

  if (mapped === INKLING_2_MINI_BASE_MODEL_ID) {
    if (input.endpointKind === "chat") {
      return {
        ok: false,
        status: 400,
        code: "raw_base_requires_completions",
        error:
          "inkling-2-mini-base is a raw base completion model. Use POST /api/v1/completions instead of /api/v1/chat/completions."
      }
    }
    return {
      ok: true,
      canonicalModel: INKLING_2_MINI_BASE_MODEL_ID,
      upstreamModelName: INKLING_2_MINI_BASE_MODEL_ID,
      modelFamily: "inkling2_mini_base",
      maxCtxTokens: FLEET_INKLING_BASE_MAX_CTX_TOKENS,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: true,
      supportsVision: false
    }
  }

  if (mapped === PSIONIC_DEEPSEEK_V41_MODEL_ID) {
    if (input.endpointKind === "completions") {
      return {
        ok: false,
        status: 400,
        code: "unsupported_model",
        error: `Model "${mapped}" does not support raw /api/v1/completions.`
      }
    }
    return {
      ok: true,
      canonicalModel: PSIONIC_DEEPSEEK_V41_MODEL_ID,
      upstreamModelName: PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL,
      modelFamily: "deepseek_v41",
      maxCtxTokens: 131_072,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: false,
      supportsVision: false
    }
  }

  const isPsionic = isPsionicFleetModel(mapped)
  if (input.endpointKind === "completions" && !isPsionic) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_model",
      error: `Model "${mapped}" does not support raw /api/v1/completions.`
    }
  }

  return {
    ok: true,
    canonicalModel: mapped,
    upstreamModelName: isPsionic ? CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL : mapped,
    modelFamily: "qwen4",
    maxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
    maxOutputTokens: isPsionic ? 16_384 : 65_536,
    isFreeTier: false,
    forceZdr: isConfidentialPsionicModel(mapped),
    supportsVision: true
  }
}

export const normalizeInferenceRequestBody = (
  raw: unknown,
  opts?: {
    readonly headerMinTier?: string | undefined
    readonly keyMinTier?: MeshPrivacyTier | undefined
    readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
    readonly orgId?: string | undefined
    readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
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
  const resolved = resolveModelDescriptor({
    requestedModel: parsedSelector.value.baseModel,
    endpointKind: "chat",
    checkpointRegistry: opts?.checkpointRegistry,
    orgId: opts?.orgId,
    extraCheckpoints: opts?.extraCheckpoints
  })
  if (!resolved.ok) return resolved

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
    forceFleetBySelector && !isPsionicFleetModel(resolved.canonicalModel)
      ? PSIONIC_QWEN4_FLEET_MODEL_ID
      : resolved.canonicalModel

  const isStrictConfidentialPsionic = isConfidentialPsionicModel(upstreamModel)
  const isAnyPsionic = isPsionicFleetModel(upstreamModel)
  const effectiveUpstreamModelName =
    forceFleetBySelector && !isPsionicFleetModel(resolved.canonicalModel)
      ? CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL
      : resolved.upstreamModelName
  const requireZdr =
    isStrictConfidentialPsionic ||
    resolved.forceZdr ||
    rec["zdr"] === true ||
    extraBodyRec?.["zdr"] === true
  const explicitLoraId =
    typeof rec["lora_id"] === "string" && rec["lora_id"].trim().length > 0
      ? rec["lora_id"].trim()
      : typeof extraBodyRec?.["lora_id"] === "string" &&
          (extraBodyRec["lora_id"] as string).trim().length > 0
        ? (extraBodyRec["lora_id"] as string).trim()
        : undefined
  const requestedLoraId =
    resolved.checkpoint?.id ?? explicitLoraId ?? STATIC_MODEL_LORA_DEFAULTS[requestedModel]
  const quantHint = STATIC_MODEL_QUANT_HINTS[requestedModel]
  const rawPriority =
    typeof extraBodyRec?.["priority"] === "string" ? extraBodyRec["priority"].trim() : ""
  const requestedPriority: FleetRequestPriority | undefined =
    rawPriority === "P0_interactive_paid" ||
    rawPriority === "P1_interactive_spillover" ||
    rawPriority === "P2_surgical_lora_train" ||
    rawPriority === "P3_offline_eval_rsi"
      ? rawPriority
      : undefined
  const rawMoaFanout = extraBodyRec?.["moa_fanout"] ?? rec["moa_fanout"]
  const moaFanout =
    typeof rawMoaFanout === "number" && Number.isFinite(rawMoaFanout) && rawMoaFanout >= 2
      ? Math.trunc(rawMoaFanout)
      : undefined
  const rawModelParamsB = extraBodyRec?.["model_params_b"] ?? rec["model_params_b"]
  const inferredParamsMatch = requestedModel.match(/(?:^|[-_/])(\d{2,4})b(?:$|[-_/])/i)
  const modelParamsB =
    typeof rawModelParamsB === "number" && Number.isFinite(rawModelParamsB) && rawModelParamsB > 0
      ? Math.trunc(rawModelParamsB)
      : inferredParamsMatch?.[1] !== undefined
        ? Number.parseInt(inferredParamsMatch[1], 10)
        : undefined
  const stream = rec["stream"] === true
  const rawCap =
    typeof rec["max_tokens"] === "number" && Number.isFinite(rec["max_tokens"])
      ? rec["max_tokens"]
      : typeof rec["max_completion_tokens"] === "number" &&
          Number.isFinite(rec["max_completion_tokens"])
        ? rec["max_completion_tokens"]
        : 8192
  const maxTokens = Math.max(1, Math.min(resolved.maxOutputTokens, Math.trunc(rawCap)))
  const webSearchEnabled = hasWebSearchEnabled(rec)
  const webSearchQuery = webSearchEnabled ? extractLatestUserQuery(rec) : ""

  const upstreamBody: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rec)) {
    if (
      key === "store" ||
      key === "max_completion_tokens" ||
      key === "user" ||
      key === "zdr" ||
      key === "prompt_tokens_hint" ||
      key === "web_search" ||
      key === "web_search_query" ||
      key === "moa_fanout" ||
      key === "model_params_b"
    ) {
      continue
    }
    if (isAnyPsionic && key === "extra_body") continue
    upstreamBody[key] = value
  }
  upstreamBody["model"] = effectiveUpstreamModelName
  upstreamBody["max_tokens"] = maxTokens
  if (isAnyPsionic && requestedLoraId !== undefined) {
    upstreamBody["lora_id"] = requestedLoraId
  }
  if (isAnyPsionic && upstreamBody["cache_prompt"] === undefined) {
    upstreamBody["cache_prompt"] = true
  }
  if (isAnyPsionic && !resolved.supportsVision && Array.isArray(upstreamBody["messages"])) {
    upstreamBody["messages"] = stripInlineImagesForTextOnlyUpstream(upstreamBody["messages"])
  }
  if (Array.isArray(upstreamBody["tools"])) {
    const cleanedTools = stripGatewayWebSearchTools(upstreamBody["tools"])
    if (cleanedTools.length === 0) {
      delete upstreamBody["tools"]
    } else if (cleanedTools.length > 1) {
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
      upstreamBody["tools"] = [...cleanedTools].sort((a, b) =>
        toolNameOf(a).localeCompare(toolNameOf(b))
      )
    } else {
      upstreamBody["tools"] = cleanedTools
    }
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
      modelFamily: resolved.modelFamily,
      upstreamModelName: effectiveUpstreamModelName,
      maxCtxTokens: resolved.maxCtxTokens,
      isFreeTier: resolved.isFreeTier,
      supportsVision: resolved.supportsVision,
      webSearchEnabled,
      webSearchQuery,
      ...(resolved.checkpoint !== undefined ? { resolvedCheckpoint: resolved.checkpoint } : {}),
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
      ...(quantHint !== undefined ? { quantHint } : {}),
      ...(requestedPriority !== undefined ? { requestedPriority } : {}),
      ...(moaFanout !== undefined ? { moaFanout } : {}),
      ...(modelParamsB !== undefined ? { modelParamsB } : {})
    }
  }
}

export const normalizeCompletionsRequestBody = (
  raw: unknown,
  opts?: {
    readonly headerMinTier?: string | undefined
    readonly keyMinTier?: MeshPrivacyTier | undefined
    readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
    readonly orgId?: string | undefined
    readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
  }
):
  | { readonly ok: true; readonly value: NormalizedCompletionsRequest }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Completions request needs a JSON object body"
    }
  }
  const rec = raw as Record<string, unknown>
  const prompt = rec["prompt"]
  const isStringPrompt = typeof prompt === "string" && prompt.length > 0
  const isTokenArrayPrompt =
    Array.isArray(prompt) &&
    prompt.length > 0 &&
    prompt.every((tok) => typeof tok === "number" && Number.isInteger(tok) && tok >= 0)
  if (!isStringPrompt && !isTokenArrayPrompt) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Completions request needs a non-empty prompt (string or integer token array)"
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

  const resolved = resolveModelDescriptor({
    requestedModel: parsedSelector.value.baseModel,
    endpointKind: "completions",
    checkpointRegistry: opts?.checkpointRegistry,
    orgId: opts?.orgId,
    extraCheckpoints: opts?.extraCheckpoints
  })
  if (!resolved.ok) return resolved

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

  const explicitLoraId =
    typeof rec["lora_id"] === "string" && rec["lora_id"].trim().length > 0
      ? rec["lora_id"].trim()
      : typeof extraBodyRec?.["lora_id"] === "string" &&
          (extraBodyRec["lora_id"] as string).trim().length > 0
        ? (extraBodyRec["lora_id"] as string).trim()
        : undefined
  const requestedLoraId =
    resolved.checkpoint?.id ??
    explicitLoraId ??
    STATIC_MODEL_LORA_DEFAULTS[parsedSelector.value.baseModel.toLowerCase()]
  const quantHint = STATIC_MODEL_QUANT_HINTS[parsedSelector.value.baseModel.toLowerCase()]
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
      : 1024
  const maxTokens = Math.max(1, Math.min(resolved.maxOutputTokens, Math.trunc(rawCap)))
  const explicitHint = rec["prompt_tokens_hint"]
  const estimatedPromptTokens =
    typeof explicitHint === "number" && Number.isFinite(explicitHint) && explicitHint >= 0
      ? Math.trunc(explicitHint)
      : isTokenArrayPrompt
        ? (prompt as ReadonlyArray<number>).length
        : Math.max(1, Math.ceil((prompt as string).length / 3.5))

  if (estimatedPromptTokens > resolved.maxCtxTokens) {
    return {
      ok: false,
      status: 400,
      code: "context_exceeded",
      error: `Estimated prompt context (${estimatedPromptTokens} tokens) exceeds "${resolved.canonicalModel}" limit (${resolved.maxCtxTokens} tokens).`
    }
  }

  const upstreamBody: Record<string, unknown> = {
    model: resolved.upstreamModelName,
    prompt,
    max_tokens: maxTokens,
    stream
  }
  if (typeof rec["temperature"] === "number" && Number.isFinite(rec["temperature"])) {
    upstreamBody["temperature"] = rec["temperature"]
  }
  if (typeof rec["top_p"] === "number" && Number.isFinite(rec["top_p"])) {
    upstreamBody["top_p"] = rec["top_p"]
  }
  if (typeof rec["top_k"] === "number" && Number.isFinite(rec["top_k"])) {
    upstreamBody["top_k"] = Math.trunc(rec["top_k"])
  }
  if (typeof rec["stop"] === "string" || Array.isArray(rec["stop"])) {
    upstreamBody["stop"] = rec["stop"]
  }
  if (typeof rec["echo"] === "boolean") {
    upstreamBody["echo"] = rec["echo"]
  }
  if (typeof rec["logprobs"] === "number" && Number.isFinite(rec["logprobs"])) {
    upstreamBody["logprobs"] = Math.max(0, Math.min(20, Math.trunc(rec["logprobs"])))
  }
  if (typeof rec["seed"] === "number" && Number.isFinite(rec["seed"])) {
    upstreamBody["seed"] = Math.trunc(rec["seed"])
  }
  if (requestedLoraId !== undefined) {
    upstreamBody["lora_id"] = requestedLoraId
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
      model: resolved.canonicalModel,
      rawBaseModel: parsedSelector.value.baseModel.toLowerCase(),
      modelFamily: resolved.modelFamily,
      upstreamModelName: resolved.upstreamModelName,
      maxCtxTokens: resolved.maxCtxTokens,
      estimatedPromptTokens,
      ...(resolved.checkpoint !== undefined ? { resolvedCheckpoint: resolved.checkpoint } : {}),
      stream,
      isPrivate,
      preferOwned,
      ...(targetPrivateHostId !== undefined ? { targetPrivateHostId } : {}),
      effectiveMinTier: parsedSelector.value.effectiveMinTier,
      minAtLevel: parsedSelector.value.minAtLevel,
      explicitSwarmMode: parsedSelector.value.explicitSwarmMode,
      requireZdr:
        isConfidentialPsionicModel(resolved.canonicalModel) ||
        rec["zdr"] === true ||
        extraBodyRec?.["zdr"] === true,
      ...(requestedLoraId !== undefined ? { requestedLoraId } : {}),
      ...(quantHint !== undefined ? { quantHint } : {}),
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
  readonly oaciDispatcher?: OaciSwarmDispatcher | undefined
  readonly nostrPublisher?: NostrRelayPublisherApi | undefined
  readonly convexAdmin?: ConvexAdminClientApi | null | undefined
  readonly ir7Checker?: SwarmIr7CheckerFn | undefined
  readonly validatorAccountId?: string | undefined
  readonly tcoWakeupController?: FleetTcoWakeupControllerApi | undefined
  readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
  readonly freeTierRateLimiter?: FreeTierRateLimiter | undefined
  readonly freeTierMaxRequestsPerMinute?: number | undefined
  readonly dispatchSwarmCandidate?: DispatchSwarmCandidateFn | undefined
  readonly moaExecVerifier?: MoaExecVerifierFn | undefined
  readonly moaHedgeDelayMs?: number | undefined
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
      const swarmXpOpt = yield* Effect.serviceOption(SwarmXpRewardsService)
      const swarmXp = swarmXpOpt._tag === "Some" ? swarmXpOpt.value : null
      const convexAdminOpt = yield* Effect.serviceOption(ConvexAdminClient)
      const convexAdmin =
        options?.convexAdmin !== undefined
          ? options.convexAdmin
          : convexAdminOpt._tag === "Some"
            ? convexAdminOpt.value
            : null
      const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const desktopHostHub = desktopHostHubOpt._tag === "Some" ? desktopHostHubOpt.value : null
      const companyAlignmentOpt = yield* Effect.serviceOption(CompanyAlignmentLoraService)
      const companyAlignment =
        companyAlignmentOpt._tag === "Some" ? companyAlignmentOpt.value : null
      const tcoWakeupOpt = yield* Effect.serviceOption(FleetTcoWakeupController)
      const gatewayV1Opt = yield* Effect.serviceOption(GatewayV1Service)
      const gatewayV1 = gatewayV1Opt._tag === "Some" ? gatewayV1Opt.value : null

      const env = options?.env ?? process.env
      const hostedCloud = env["VERCEL"] === "1"
      const pooledClient = options?.pooledClient ?? getSharedUpstreamClient(env)
      const fetchImpl = options?.fetchImpl ?? pooledClient.fetch
      const fleetRouter =
        options?.fleetRouter ?? new OaFleetRouter({ backends: buildFleetBackendsFromEnv(env) })
      const oaciDispatcher =
        options?.oaciDispatcher ?? createOaciSwarmDispatcher({ fetchImpl })
      const nostrPublisher =
        options?.nostrPublisher ?? (yield* makeNostrRelayPublisher())
      const rawCheckerPriv = (env["OA_SWARM_CHECKER_PRIVKEY"] ?? "").trim().toLowerCase()
      const gatewayCheckerPrivkey = /^[0-9a-f]{64}$/.test(rawCheckerPriv)
        ? rawCheckerPriv
        : generateNostrKeypair().privateKeyHex
      const checkerAuditUrl = (env["OA_PYLON_CHECKER_AUDIT_URL"] ?? "").trim() || undefined
      const validatorAccountId =
        options?.validatorAccountId ??
        ((env["OA_SWARM_VALIDATOR_ACCOUNT_ID"] ?? "").trim() || undefined)
      const prometheusEndpoints = buildPrometheusEndpointsFromFleetBackends(
        fleetRouter.getBackends()
      )
      const tcoWakeupController: FleetTcoWakeupControllerApi =
        options?.tcoWakeupController ??
        (tcoWakeupOpt._tag === "Some"
          ? tcoWakeupOpt.value
          : yield* makeFleetTcoWakeupController({
              modelMerkleRoot:
                (env["OA_FLEET_MODEL_MERKLE_ROOT"] ?? "").trim() || "psionic-qwen4-v15-canonical",
              fetchImpl,
              creditLedger,
              prometheusEndpoints,
              publishBeacon: makeWakeupBeaconPublisher(nostrPublisher),
              ...(convexAdmin ? { convexAdmin } : {})
            }))
      const initialWakeupStatus = yield* tcoWakeupController
        .getWebStatusSnapshot()
        .pipe(Effect.option)
      if (initialWakeupStatus._tag === "Some") {
        fleetRouter.setTpuOverflowPct(
          initialWakeupStatus.value.overflowControl.recommendedTpuOverflowPct
        )
      }
      const checkpointRegistry =
        options?.checkpointRegistry ??
        new PlaygroundCheckpointRegistry(undefined, convexAdmin ? { convexAdmin } : undefined)
      const rawFreeLimitEnv = Number(env["OA_PLAYGROUND_FREE_TIER_RPM"])
      const freeTierRateLimiter =
        options?.freeTierRateLimiter ??
        new FreeTierRateLimiter({
          maxRequests:
            options?.freeTierMaxRequestsPerMinute ??
            (Number.isFinite(rawFreeLimitEnv) && rawFreeLimitEnv > 0
              ? Math.trunc(rawFreeLimitEnv)
              : undefined)
        })
      const shouldPollFleetHealth =
        options?.enableFleetHealthPolling ?? (fleetRouter.getBackends().length > 0)
      if (shouldPollFleetHealth && fleetRouter.getBackends().length > 0) {
        yield* fleetRouter.startHealthPollIfScoped(fetchImpl, options?.fleetHealthPollIntervalMs)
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
      const vlmPrefixCache = yield* makeVlmScreenshotPrefixCache(
        convexAdmin ? { convexAdmin } : undefined
      )

      const resolveCheckpointOrgId = (
        principal: AuthPrincipal,
        requestedTeamId: string
      ): string => {
        if (requestedTeamId.length > 0) return requestedTeamId
        if (principal.organizationId && principal.organizationId.trim().length > 0) {
          return principal.organizationId.trim()
        }
        return principal.accountId.trim()
      }

      const loadCompanyAlignmentCheckpoints = (
        orgId: string
      ): Effect.Effect<ReadonlyArray<PlaygroundCheckpointRecord>> => {
        if (!companyAlignment || orgId.trim().length === 0) return Effect.succeed([])
        return companyAlignment.listRuns(orgId).pipe(
          Effect.map(({ activePins }) =>
            activePins.map((pin): PlaygroundCheckpointRecord => {
              const baseSpec = resolveBaseModelFamily(pin.baseModel)
              const cleanId = pin.adapterId.toLowerCase().startsWith("ckpt:")
                ? pin.adapterId
                : `ckpt:${pin.adapterId}`
              return {
                id: cleanId,
                orgId: pin.teamId,
                name: `${pin.operatorId} (${pin.objectiveProfile})`,
                baseModel: baseSpec?.canonicalBaseModel ?? "psionic-qwen4",
                modelFamily: baseSpec?.modelFamily ?? "qwen4",
                mode: baseSpec?.defaultMode ?? "chat",
                rank: 32,
                gcsUri: pin.cmekEnvelopePath.startsWith("gs://")
                  ? pin.cmekEnvelopePath
                  : `gs://openagentsgemini-psionic-ergo-us/company-alignment/${pin.teamId}/${pin.adapterId}`,
                sha256: pin.adapterSha256,
                quarantineStatus: "verified",
                source: "company_alignment",
                createdAt: pin.activatedAtMs
              }
            })
          ),
          Effect.orElseSucceed(() => [] as ReadonlyArray<PlaygroundCheckpointRecord>)
        )
      }

      const extractClientRateLimitKey = (
        req: HttpServerRequest.HttpServerRequest,
        principal: AuthPrincipal
      ): string => {
        if (principal.accountId.trim().length > 0 && principal.authMethod !== "dev_local") {
          return `acct:${principal.accountId.trim()}`
        }
        const rawForwarded = req.headers["x-forwarded-for"]
        const forwardedIp =
          typeof rawForwarded === "string" ? (rawForwarded.split(",")[0] ?? "").trim() : ""
        if (forwardedIp.length > 0) return `ip:${forwardedIp}`
        const realIp = req.headers["x-real-ip"]
        if (typeof realIp === "string" && realIp.trim().length > 0) return `ip:${realIp.trim()}`
        return `acct:${principal.accountId.trim() || "anonymous"}`
      }

      const handlePrewarmOptions = () =>
        Effect.succeed(
          HttpServerResponse.empty({
            status: 204,
            headers: {
              allow: "GET, POST, OPTIONS",
              "accept-encoding": "zstd, gzip",
              "cache-control": "no-store, private",
              "x-content-type-options": "nosniff",
              "x-openagents-served-tier": servedTier
            }
          })
        )

      const handleChatCompletions = (
        req: HttpServerRequest.HttpServerRequest,
        bodyTextOverride?: string
      ) =>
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

          const decodedBody: DecodeInferenceBodyResult =
            bodyTextOverride !== undefined
              ? {
                  ok: true,
                  text: bodyTextOverride,
                  encoding: "identity",
                  wireBytes: bodyTextOverride.length,
                  decodedBytes: bodyTextOverride.length
                }
              : yield* Effect.tryPromise({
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

          const gatewayRequestId = makeGatewayRequestId()
          const gatewayCreatedAtMs = Date.now()
          const rawBodyObj: Record<string, unknown> =
            typeof parsedJson === "object" && parsedJson !== null && !Array.isArray(parsedJson)
              ? { ...(parsedJson as Record<string, unknown>) }
              : {}

          const parsedControls = parseGatewayRoutingControls({
            body: rawBodyObj,
            headers: req.headers as Readonly<Record<string, string | undefined>>,
            keyPromptCacheMode: principal.meshApiKeyPromptCacheMode,
            keyWhiteLabel: principal.meshApiKeyWhiteLabel
          })
          if (!parsedControls.ok) {
            return yield* jsonResponse(
              {
                error: {
                  message: parsedControls.message,
                  type: "invalid_request_error",
                  param: parsedControls.param,
                  code: parsedControls.code
                },
                code: parsedControls.code
              },
              parsedControls.status
            )
          }
          let gatewayControls = parsedControls.value

          // Sticky A/B Experiment resolution (`X-OA-Experiment`, #14711 GW-07)
          let activeExperimentSlug: string | null = null
          let activeExperimentVariant: string | null = null
          if (gatewayControls.experimentSlug && gatewayV1) {
            const resolvedExp = yield* gatewayV1.resolveExperimentVariant({
              accountId: billingAccountId,
              slug: gatewayControls.experimentSlug,
              endUser: gatewayControls.endUser
            })
            if (resolvedExp) {
              activeExperimentSlug = resolvedExp.slug
              activeExperimentVariant = resolvedExp.variant.name
              if (resolvedExp.variant.model) {
                rawBodyObj["model"] = resolvedExp.variant.model
              }
              if (resolvedExp.variant.ranking) {
                gatewayControls = { ...gatewayControls, ranking: resolvedExp.variant.ranking }
              }
              if (
                resolvedExp.variant.systemPromptPrefix &&
                Array.isArray(rawBodyObj["messages"])
              ) {
                rawBodyObj["messages"] = [
                  { role: "system", content: resolvedExp.variant.systemPromptPrefix },
                  ...(rawBodyObj["messages"] as Array<unknown>)
                ]
              }
            }
          }

          const rawRequestedModelStr =
            typeof rawBodyObj["model"] === "string" ? rawBodyObj["model"].trim() : ""

          // Preflight declarative routing controls (price ceiling, ZDR, verified quantizations, prompt-cache require)
          if (rawRequestedModelStr.length > 0) {
            const preflight = preflightGatewayCatalogControls({
              requestedModel: rawRequestedModelStr,
              controls: gatewayControls
            })
            if (!preflight.ok) {
              return yield* jsonResponse(
                {
                  error: {
                    message: preflight.message,
                    type: preflight.status === 400 ? "invalid_request_error" : "api_error",
                    param: preflight.param,
                    code: preflight.code
                  },
                  code: preflight.code
                },
                preflight.status
              )
            }
          }

          // Per-task USD budget admission (`X-OA-Task-Budget`, #14711 GW-07)
          let heldTaskBudgetMicros = 0
          if (gatewayControls.taskBudgetId && gatewayV1) {
            const holdRes = yield* gatewayV1
              .holdTaskBudget({
                accountId: billingAccountId,
                budgetId: gatewayControls.taskBudgetId,
                estMicros: 1_000
              })
              .pipe(
                Effect.map((v) => ({ ok: true as const, value: v })),
                Effect.catch((err: GatewayV1Error) =>
                  Effect.succeed({ ok: false as const, error: err })
                )
              )
            if (!holdRes.ok) {
              return yield* jsonResponse(
                {
                  error: {
                    message: holdRes.error.message,
                    type: "billing_error",
                    param: holdRes.error.param ?? null,
                    code: holdRes.error.code
                  },
                  code: holdRes.error.code
                },
                holdRes.error.status
              )
            }
            heldTaskBudgetMicros = holdRes.value.holdMicros
          }

          // Plane 4 Authorized Closed-Model Passthrough / BYOK (`#14710` GW-06)
          if (rawRequestedModelStr.length > 0) {
            const plane4 = resolvePlane4AuthorizedTarget({
              model: rawRequestedModelStr,
              headers: req.headers as Readonly<Record<string, string | undefined>>,
              env
            })
            if (plane4.kind === "unconfigured") {
              if (gatewayControls.taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
                yield* gatewayV1.settleTaskBudgetHold({
                  accountId: billingAccountId,
                  budgetId: gatewayControls.taskBudgetId,
                  holdMicros: heldTaskBudgetMicros,
                  actualMicros: 0
                })
              }
              return yield* jsonResponse(
                {
                  error: {
                    message: plane4.message,
                    type: "api_error",
                    param: "model",
                    code: "plane4_provider_unconfigured"
                  },
                  code: "plane4_provider_unconfigured"
                },
                503
              )
            }
            if (plane4.kind === "plane4") {
              const sanitized = sanitizeBodyForUpstream(rawBodyObj)
              sanitized["model"] = plane4.upstreamModel
              const upstreamHeaders: Record<string, string> =
                plane4.vendor === "anthropic"
                  ? {
                      "content-type": "application/json",
                      "x-api-key": plane4.apiKey,
                      "anthropic-version": "2023-06-01"
                    }
                  : {
                      "content-type": "application/json",
                      authorization: `Bearer ${plane4.apiKey}`
                    }
              const p4Fetch = yield* effectFetchText(plane4.upstreamUrl, {
                method: "POST",
                headers: upstreamHeaders,
                body: JSON.stringify(sanitized)
              }).pipe(
                Effect.mapError(
                  (e) =>
                    new InferenceGatewayError({
                      message: e.message || "Plane 4 upstream fetch failed."
                    })
                )
              )
              const p4Body = p4Fetch.text
              const p4DoneMs = Date.now()
              let p4In = 0
              let p4Out = 0
              try {
                const parsedP4 = JSON.parse(p4Body) as Record<string, unknown>
                const u = parsedP4["usage"] as Record<string, unknown> | undefined
                if (u) {
                  p4In = Number(u["prompt_tokens"] ?? u["input_tokens"] ?? 0) || 0
                  p4Out = Number(u["completion_tokens"] ?? u["output_tokens"] ?? 0) || 0
                }
              } catch {
                // non-JSON upstream body
              }
              const p4Receipt = computeGatewayBillingReceipt({
                model: rawRequestedModelStr,
                inputTokens: p4In,
                outputTokens: p4Out,
                zeroCharge: plane4.isByok
              })
              if (gatewayControls.taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
                yield* gatewayV1.settleTaskBudgetHold({
                  accountId: billingAccountId,
                  budgetId: gatewayControls.taskBudgetId,
                  holdMicros: heldTaskBudgetMicros,
                  actualMicros: p4Fetch.ok ? p4Receipt.billed_cost_usd_micros : 0
                })
              }
              if (gatewayV1) {
                yield* gatewayV1.recordUsageReceipt({
                  requestId: gatewayRequestId,
                  accountId: billingAccountId,
                  teamId: billingTeamId ?? null,
                  apiKeyId: principal.meshApiKeyId ?? null,
                  apiKeyLabel: principal.label,
                  model: rawRequestedModelStr,
                  endpoint: "/api/v1/chat/completions",
                  status: p4Fetch.ok ? "settled" : "failed",
                  promptTokens: p4In,
                  completionTokens: p4Out,
                  cacheReadInputTokens: 0,
                  cacheWriteInputTokens: 0,
                  cacheReported: false,
                  billedCostUsdMicros: p4Fetch.ok ? p4Receipt.billed_cost_usd_micros : 0,
                  listCostUsdMicros: p4Fetch.ok ? p4Receipt.list_cost_usd_micros : 0,
                  savedUsdMicros: p4Fetch.ok ? p4Receipt.saved_usd_micros : 0,
                  plane: 4,
                  atLevel: 2,
                  modelMerkleRoot: null,
                  totalLatencyMs: Math.max(0, p4DoneMs - gatewayCreatedAtMs),
                  timeToFirstTokenMs: null,
                  routingOverheadMs: null,
                  experimentSlug: activeExperimentSlug,
                  experimentVariant: activeExperimentVariant,
                  taskBudgetId: gatewayControls.taskBudgetId,
                  createdAtMs: gatewayCreatedAtMs,
                  completedAtMs: p4DoneMs
                })
              }
              const finalP4Body = p4Fetch.ok
                ? enrichBufferedChatJsonWithReceipt({
                    bodyText: p4Body,
                    requestId: gatewayRequestId,
                    billing: p4Receipt,
                    whiteLabel: gatewayControls.whiteLabel,
                    plane: 4,
                    atLevel: 2,
                    merkleRoot: null,
                    experimentVariant: activeExperimentVariant
                  })
                : p4Body
              const p4Headers = buildGatewayReceiptHeaders({
                requestId: gatewayRequestId,
                whiteLabel: gatewayControls.whiteLabel,
                baseHeaders: {
                  "cache-control": "no-store, private",
                  "x-content-type-options": "nosniff",
                  "x-oa-plane": "4",
                  "x-oa-byok": plane4.isByok ? "1" : "0"
                },
                billing: p4Fetch.ok ? p4Receipt : undefined,
                atLevel: 2,
                merkleRoot: null,
                experimentVariant: activeExperimentVariant
              })
              return HttpServerResponse.text(finalP4Body, {
                status: p4Fetch.status,
                contentType: p4Fetch.headers.get("content-type") ?? "application/json; charset=utf-8",
                headers: p4Headers
              })
            }
          }

          // Strip gateway-only routing fields before forwarding to downstream engines
          if (typeof parsedJson === "object" && parsedJson !== null && !Array.isArray(parsedJson)) {
            parsedJson = sanitizeBodyForUpstream(rawBodyObj)
          }

          const rawMinTierHeader = req.headers["x-openagents-min-tier"]
          const headerMinTier = gatewayControls.zdr
            ? "tee"
            : typeof rawMinTierHeader === "string"
              ? rawMinTierHeader.trim()
              : undefined
          const rawZdrHeader = req.headers["x-openagents-zdr"]
          const rawPlaygroundZdrHeader = req.headers["x-oa-playground-zdr"]
          const headerPlaygroundZdr =
            typeof rawPlaygroundZdrHeader === "string" &&
            (rawPlaygroundZdrHeader.trim() === "1" ||
              rawPlaygroundZdrHeader.trim().toLowerCase() === "true")
          const headerZdr =
            gatewayControls.zdr ||
            headerPlaygroundZdr ||
            (typeof rawZdrHeader === "string" &&
              (rawZdrHeader.trim() === "1" || rawZdrHeader.trim().toLowerCase() === "true"))
          const rawPrivateHeader = req.headers["x-openagents-private"]
          const headerPrivate =
            typeof rawPrivateHeader === "string" &&
            (rawPrivateHeader.trim() === "1" || rawPrivateHeader.trim().toLowerCase() === "true")
          const rawPreferOwnedHeader = req.headers["x-openagents-prefer-owned"]
          const headerPreferOwned =
            gatewayControls.ranking === "local_first" ||
            (typeof rawPreferOwnedHeader === "string" &&
              (rawPreferOwnedHeader.trim() === "1" ||
                rawPreferOwnedHeader.trim().toLowerCase() === "true"))
          const rawPrivateHostHeader = req.headers["x-openagents-private-host"]
          const headerPrivateHostId =
            typeof rawPrivateHostHeader === "string" && rawPrivateHostHeader.trim().length > 0
              ? rawPrivateHostHeader.trim()
              : undefined
          const rawConversationHeader =
            gatewayControls.promptCacheSession ??
            req.headers["x-openagents-conversation-id"] ??
            req.headers["x-session-id"]
          const conversationHint =
            typeof rawConversationHeader === "string" ? rawConversationHeader.trim() : undefined
          const rawZoneHeader = req.headers["x-openagents-preferred-zone"]
          const preferredZone =
            typeof rawZoneHeader === "string" && rawZoneHeader.trim().length > 0
              ? rawZoneHeader.trim()
              : undefined

          const checkpointOrgId = resolveCheckpointOrgId(principal, billingTeamId ?? requestedTeamId)
          yield* checkpointRegistry.hydrateForOrgEffect(checkpointOrgId)
          const extraCheckpoints = yield* loadCompanyAlignmentCheckpoints(checkpointOrgId)

          const normalized = normalizeInferenceRequestBody(parsedJson, {
            headerMinTier,
            keyMinTier: principal.meshApiKeyMinTier,
            checkpointRegistry,
            orgId: checkpointOrgId,
            extraCheckpoints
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
          const isFreeTier = normalized.value.isFreeTier
          const isPlaygroundZdr = headerPlaygroundZdr || isFreeTier

          // Rate-limit the free inkling-2-mini-64k tier per user/IP before dispatch.
          if (isFreeTier) {
            const rlKey = extractClientRateLimitKey(req, principal)
            const verdict = freeTierRateLimiter.checkAndConsume(rlKey)
            if (!verdict.allowed) {
              return yield* HttpServerResponse.json(
                {
                  error: `Free tier rate limit reached for ${INKLING_2_MINI_64K_MODEL_ID}. Retry in ${verdict.retryAfterSec}s or select a paid USD credits model.`,
                  code: "free_tier_rate_limited",
                  retryAfterSec: verdict.retryAfterSec
                },
                {
                  status: 429,
                  headers: {
                    "cache-control": "no-store, private",
                    "x-content-type-options": "nosniff",
                    "retry-after": String(verdict.retryAfterSec),
                    "x-ratelimit-limit": String(verdict.limit),
                    "x-ratelimit-remaining": String(verdict.remaining)
                  }
                }
              ).pipe(Effect.orDie)
            }
          }

          // Enforce pre-turn balance check unless this is a $0.00 owner-private PLANE_0_OWNED turn
          // or the free inkling-2-mini-64k tier.
          if (!effectiveIsPrivate && !isFreeTier && meterCredits && creditLedger.enforceBalance) {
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
              targetPrivateHostId,
              hostedCloud
            })
            dynamicOwnedNodes = snap.ownedNodes
            dynamicSwarmPylons = snap.swarmPylons
          } else if (desktopHostHub !== null && principal.accountId.trim().length > 0) {
            const hostsRes = yield* desktopHostHub
              .listHosts(principal.accountId)
              .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
            dynamicOwnedNodes = projectOwnedHostCandidates(hostsRes.hosts, principal.accountId, {
              hostedCloud
            })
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
          const requireZdr =
            isStrictConfidential || normalized.value.requireZdr || headerZdr || isPlaygroundZdr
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

          const resolvedSaltSecret = resolvePsionicSaltSecret(
            env["OA_PSIONIC_SALT_SECRET"],
            env["OA_SESSION_SECRET"]
          )
          const baseCacheSalt = isPsionicRoute
            ? deriveTenantCacheSalt(principal.accountId, resolvedSaltSecret)
            : ""
          const psionicCacheSalt =
            isPsionicRoute && isPlaygroundZdr
              ? crypto
                  .createHmac("sha256", baseCacheSalt || "oa-playground-zdr")
                  .update(crypto.randomUUID())
                  .digest("hex")
              : baseCacheSalt

          const controller = new AbortController()
          let webSearchOutcome: PlaygroundWebSearchOutcome | null = null
          let vlmRewriteResult: VlmMultimodalRewriteOutput | null = null
          let messagesForDispatch = normalized.value.upstreamBody["messages"]
          if (normalized.value.webSearchEnabled && Array.isArray(messagesForDispatch)) {
            const exaCfg = options?.env === undefined ? yield* resolveExaConfigEffect() : null
            const webSearchEnv: Readonly<Record<string, string | undefined>> =
              exaCfg !== null
                ? {
                    ...env,
                    ...(exaCfg.exaApiKey.length > 0 ? { EXA_API_KEY: exaCfg.exaApiKey } : {}),
                    ...(exaCfg.exaBaseUrl.length > 0 ? { EXA_BASE_URL: exaCfg.exaBaseUrl } : {})
                  }
                : env
            webSearchOutcome = yield* Effect.tryPromise({
              try: () =>
                executePlaygroundWebSearch({
                  query: normalized.value.webSearchQuery,
                  env: webSearchEnv,
                  fetchImpl,
                  signal: controller.signal
                }),
              catch: () =>
                new InferenceGatewayError({ message: "Web search execution failed." })
            }).pipe(
              Effect.orElseSucceed(
                (): PlaygroundWebSearchOutcome => ({
                  status: "error",
                  query: normalized.value.webSearchQuery,
                  results: [],
                  note: "Web search failed; answer from model knowledge."
                })
              )
            )
            messagesForDispatch = injectWebSearchContextIntoMessages(
              messagesForDispatch,
              webSearchOutcome
            )
          }
          if (
            isPsionicRoute &&
            normalized.value.supportsVision &&
            Array.isArray(messagesForDispatch)
          ) {
            const saltBytes = new Uint8Array(
              Buffer.from(psionicCacheSalt || "oa-vlm-default-salt", "utf8").subarray(0, 64)
            )
            const vlmRewritten = yield* vlmPrefixCache
              .rewriteMultimodalMessages({
                messages: messagesForDispatch,
                tenantSalt: saltBytes.byteLength >= 8 ? saltBytes : Buffer.from("oa-vlm-default-salt", "utf8"),
                cachePrompt: normalized.value.upstreamBody["cache_prompt"] !== false && !isPlaygroundZdr
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (vlmRewritten && vlmRewritten.summaries.length > 0) {
              vlmRewriteResult = vlmRewritten
              messagesForDispatch = vlmRewritten.messages
            }
          }

          if (
            isPsionicRoute &&
            Array.isArray(messagesForDispatch) &&
            isOpenAgentsHostedModelId(normalized.value.model)
          ) {
            messagesForDispatch = prependOpenAgentsIdentityIfMissing(
              messagesForDispatch as ReadonlyArray<{ readonly role?: unknown }>,
              normalized.value.model
            )
          }

          const dispatchModelName =
            autoMeshToFleet && !isPsionicFleetModel(normalized.value.model)
              ? CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL
              : normalized.value.upstreamModelName
          const upstreamBodyForDispatch: Record<string, unknown> = {
            ...normalized.value.upstreamBody,
            model: dispatchModelName,
            ...(Array.isArray(messagesForDispatch) ? { messages: messagesForDispatch } : {}),
            ...(vlmRewriteResult && vlmRewriteResult.summaries.length > 0
              ? {
                  psionic_vlm_tile_cache: vlmRewriteResult.summaries.map((s) => ({
                    domain: VLM_TILE_DOMAIN,
                    image_index: s.imageIndex,
                    tile_px: VLM_MERGED_TILE_PX,
                    grid_h: s.gridH,
                    grid_w: s.gridW,
                    total_visual_tokens: s.totalVisualTokens,
                    cached_visual_tokens: s.cachedVisualTokens,
                    reuse_bps: s.reuseBps,
                    dirty_tile_indices: s.dirtyTileIndices,
                    tile_keys_hex: s.tileKeysHex
                  }))
                }
              : {})
          }

          const estimatedPromptTokens = isPsionicRoute
            ? estimateChatPromptTokens(
                parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)
                  ? {
                      ...(parsedJson as Record<string, unknown>),
                      ...(Array.isArray(messagesForDispatch)
                        ? { messages: messagesForDispatch }
                        : {})
                    }
                  : upstreamBodyForDispatch
              )
            : 0

          if (isPsionicRoute && estimatedPromptTokens > normalized.value.maxCtxTokens) {
            return yield* jsonResponse(
              {
                error: `Estimated prompt context (${estimatedPromptTokens} tokens) exceeds "${normalized.value.model}" limit (${normalized.value.maxCtxTokens} tokens).`,
                code: "context_exceeded"
              },
              400
            )
          }

          const fleetSelectInput = {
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
            modelFamily: normalized.value.modelFamily,
            requestedLoraId: normalized.value.requestedLoraId,
            priority: normalized.value.requestedPriority,
            preferredZone,
            modelParamsB: normalized.value.modelParamsB,
            ownedNodes: dynamicOwnedNodes,
            swarmPylons: dynamicSwarmPylons
          }
          if (isPsionicRoute && fleetRouter.getBackends().length > 0) {
            yield* fleetRouter.ensureFreshHealth(fetchImpl, {
              maxStaleMs: 15_000,
              timeoutMs: 1_500,
              convexAdmin
            })
          }
          const fleetPlan = isPsionicRoute ? fleetRouter.selectRoutePlan(fleetSelectInput) : null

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

          const upstreamBodyText = JSON.stringify(upstreamBodyForDispatch)
          const dispatchStartMs = performance.now()
          const gatewayMs = Math.max(0, dispatchStartMs - gatewayStartMs)

          // Mode S3 (`model: "mesh-moa"` / `@moa`): parallel whole-request fan-out across
          // independent Mode S1 Pylons (0 per-token WAN stalls) + deterministic arbiter / hedged reducer.
          if (isPsionicRoute && fleetPlan && normalized.value.explicitSwarmMode === "S3_moa") {
            const reducerPlan = fleetRouter.selectRoutePlan({
              ...fleetSelectInput,
              explicitSwarmMode: null
            })
            const topXpPylons = [...fleetPlan.candidates].sort(
              (a, b) =>
                (b.backend.pylonMeta?.pylonXpLevel ?? 0) -
                (a.backend.pylonMeta?.pylonXpLevel ?? 0)
            )
            const reducerSeen = new Set<string>()
            const reducerCandidates = [
              ...(reducerPlan.ok ? reducerPlan.candidates : []),
              ...topXpPylons
            ].filter((c) => {
              if (reducerSeen.has(c.backend.id)) return false
              reducerSeen.add(c.backend.id)
              return true
            })

            let capturedMoaEnvelope: SwarmAuditEnvelope | null = null
            const defaultMoaSwarmDispatch: DispatchSwarmCandidateFn = async (cand, reqInit) => {
              const candKeysUrl = cand.backend.oaciKeysUrl ?? cand.backend.pylonMeta?.oaciKeysUrl
              const oaciActive =
                candKeysUrl !== undefined ||
                cand.backend.oaciEnabled === true ||
                cand.backend.pylonMeta?.oaciEnabled === true ||
                cand.backend.chatCompletionsUrl.includes("/v1/oaci/")
              if (!oaciActive) {
                return reqInit.fetchImpl(reqInit.url, {
                  method: reqInit.method,
                  headers: reqInit.headers,
                  body: reqInit.bodyText,
                  signal: reqInit.signal
                })
              }
              return oaciDispatcher.dispatch({
                candidate: {
                  backend: {
                    id: cand.backend.id,
                    chatCompletionsUrl: reqInit.url,
                    ...(candKeysUrl !== undefined ? { oaciKeysUrl: candKeysUrl } : {}),
                    token: cand.backend.token
                  },
                  ...(cand.backend.pylonMeta?.modelMerkleRoot
                    ? { expectedModelMerkleRoot: cand.backend.pylonMeta.modelMerkleRoot }
                    : {}),
                  ...(cand.backend.pylonMeta?.loraSha256 !== undefined
                    ? { expectedLoraSha256: cand.backend.pylonMeta.loraSha256 }
                    : {})
                },
                bodyText: reqInit.bodyText,
                requestedMinTier: meshTierToOaciAtLevel(normalized.value.effectiveMinTier),
                zdrRequired: requireZdr,
                onSwarmTurnCompleted: (env) => {
                  capturedMoaEnvelope = env
                },
                signal: reqInit.signal,
                fetchImpl: reqInit.fetchImpl
              })
            }

            const moaOutcome = yield* executeMeshMoaTurnEffect({
              fanoutCandidates: fleetPlan.candidates,
              reducerCandidates,
              upstreamBody: upstreamBodyForDispatch,
              modelId: normalized.value.rawBaseModel || normalized.value.model,
              stream: normalized.value.stream,
              fanoutCount: normalized.value.moaFanout,
              hedgeDelayMs: options?.moaHedgeDelayMs,
              fetchImpl,
              signal: controller.signal,
              cacheSalt: psionicCacheSalt,
              ...(isPlaygroundZdr ? { extraHeaders: { "x-oa-playground-zdr": "1" } } : {}),
              dispatchSwarmCandidate: options?.dispatchSwarmCandidate ?? defaultMoaSwarmDispatch,
              execVerifier: options?.moaExecVerifier ?? defaultMoaExecVerifier
            }).pipe(Effect.result)

            if (moaOutcome._tag === "Failure") {
              controller.abort()
              return yield* jsonResponse(
                { error: moaOutcome.failure.message, code: moaOutcome.failure.code },
                moaOutcome.failure.status
              )
            }

            const moaRes = moaOutcome.success
            if (!meshPrivacyTierSatisfies(moaRes.servedTier, normalized.value.effectiveMinTier)) {
              controller.abort()
              return yield* jsonResponse(
                {
                  error: `Requested minimum privacy tier "${normalized.value.effectiveMinTier}" exceeds mesh-moa served tier "${moaRes.servedTier}".`,
                  code: "min_tier_unsatisfied",
                  requiredTier: normalized.value.effectiveMinTier,
                  availableTier: moaRes.servedTier
                },
                422
              )
            }

            const winnerCand = fleetPlan.candidates.find(
              (c) => c.backend.id === moaRes.winnerBackendId
            )
            const expectedIr7HeaderRaw = req.headers["x-oa-expected-ir7-commit"]
            const expectedIr7Header =
              typeof expectedIr7HeaderRaw === "string" ? expectedIr7HeaderRaw.trim() : undefined

            const settleMoaUsageEffect = (
              finalUsage: ParsedInferenceUsage | null
            ): Effect.Effect<void> =>
              Effect.gen(function*() {
                const settled = yield* executePlane3PostTurnSettlementEffect({
                  meshService,
                  swarmXp,
                  nostrPublisher,
                  checkerPrivateKeyHex: gatewayCheckerPrivkey,
                  checkerAuditUrl,
                  ir7Checker: options?.ir7Checker,
                  validatorAccountId,
                  fetchImpl,
                  envelope: capturedMoaEnvelope,
                  chosenBackendId: moaRes.winnerBackendId,
                  chosenPylonPubkey: winnerCand?.backend.pylonMeta?.pylonPubkey,
                  chosenEndpointUrl: winnerCand?.backend.chatCompletionsUrl,
                  billingAccountId,
                  billingTeamId,
                  meterCredits,
                  isFreeTier,
                  model: normalized.value.model,
                  requestedLoraId: normalized.value.requestedLoraId,
                  resolvedCheckpoint: normalized.value.resolvedCheckpoint,
                  usage: finalUsage,
                  conversationId: conversationHint,
                  expectedIr7CommitSha256: expectedIr7Header
                })
                if (!settled.settledBuyerDebit && meterCredits && !isFreeTier && creditLedger && finalUsage) {
                  const costMicros = computeInferenceCostMicros({
                    model: normalized.value.model,
                    inputTokens: finalUsage.inputTokens,
                    outputTokens: finalUsage.outputTokens,
                    cachedInputTokens: finalUsage.cachedInputTokens
                  })
                  if (costMicros > 0) {
                    const reasoningTokens = Math.min(
                      finalUsage.outputTokens,
                      Math.max(0, finalUsage.reasoningTokens ?? 0)
                    )
                    const visibleOutputTokens = Math.max(0, finalUsage.outputTokens - reasoningTokens)
                    yield* creditLedger
                      .deduct({
                        accountId: billingAccountId,
                        ...(billingTeamId
                          ? { teamId: billingTeamId, actorAccountId: principal.accountId }
                          : {}),
                        amountMicros: costMicros,
                        reason: `inference:${normalized.value.model}`,
                        model: normalized.value.model,
                        inputTokens: finalUsage.inputTokens,
                        outputTokens: visibleOutputTokens,
                        cachedTokens: finalUsage.cachedInputTokens,
                        reasoningTokens
                      })
                      .pipe(Effect.ignore)
                  }
                }
              })

            if (!normalized.value.stream) {
              yield* settleMoaUsageEffect(moaRes.usage)
            }

            const completionId = `chatcmpl-moa-${crypto.randomUUID().slice(0, 12)}`
            const baseTiming = injectPlaneIntoOaTiming(
              formatOaTimingHeader({
                gatewayMs,
                upstreamConnectMs: moaRes.elapsedMs,
                queueWaitMs: 0,
                ttftMs: moaRes.elapsedMs,
                itlP50Ms: 0,
                itlP99Ms: 0,
                backendId: moaRes.winnerBackendId
              }),
              3
            )
            const moaTimingHeader = formatMoaOaTimingHeader({
              baseTimingHeader: baseTiming,
              fanoutCount: moaRes.fanoutCount,
              arbiter: moaRes.arbiter
            })
            const moaHeaders: Record<string, string> = {
              "cache-control": "no-store, private",
              "x-content-type-options": "nosniff",
              "x-openagents-min-tier": normalized.value.effectiveMinTier,
              "x-openagents-served-tier": moaRes.servedTier,
              "x-oa-backend": moaRes.winnerBackendId,
              "x-oa-fleet-backend": moaRes.winnerBackendId,
              "x-oa-plane": "3",
              "x-oa-timing": moaTimingHeader,
              "x-oa-moa-arbiter": moaRes.arbiter,
              "x-oa-moa-fanout": String(moaRes.fanoutCount),
              ...(moaRes.teeHeaderValue !== null
                ? { "x-openagents-tee": moaRes.teeHeaderValue }
                : {}),
              ...(normalized.value.quantHint
                ? { "x-oa-quant-hint": normalized.value.quantHint }
                : {}),
              ...(vlmRewriteResult !== null
                ? { "x-oa-vlm-reuse-bps": String(vlmRewriteResult.overallReuseBps) }
                : {})
            }

            if (normalized.value.stream) {
              return HttpServerResponse.stream(
                buildMoaSseByteStream({
                  result: moaRes,
                  completionId,
                  timingHeader: moaTimingHeader,
                  onSettledUsage: settleMoaUsageEffect
                }),
                {
                  status: 200,
                  headers: {
                    ...moaHeaders,
                    "content-type": "text/event-stream; charset=utf-8",
                    "x-accel-buffering": "no"
                  }
                }
              )
            }

            return HttpServerResponse.text(
              JSON.stringify(buildMoaCompletionJsonPayload(moaRes, completionId)),
              {
                status: 200,
                headers: {
                  ...moaHeaders,
                  "content-type": "application/json; charset=utf-8"
                }
              }
            )
          }

          let activeLease: InflightTurnLease | null = null
          let effectiveServedTier: MeshPrivacyTier = servedTier
          let teeHeaderValue: string | null = null
          let chosenBackendId = "vertex-primary"
          let chosenPlane: FleetComputePlane | null = null
          let chosenPylonPubkey: string | undefined
          let chosenEndpointUrl: string | undefined
          let capturedSwarmEnvelope: SwarmAuditEnvelope | null = null
          const splitOverlay =
            isPsionicRoute && fleetPlan
              ? buildModeS2SplitDispatchOverlay(fleetPlan.candidates, fleetPlan.splitPlan)
              : null
          let upstream: Response

          if (isPsionicRoute && fleetPlan) {
            const extraReqHeaders: Record<string, string> = {
              ...(isPlaygroundZdr ? { "x-oa-playground-zdr": "1" } : {}),
              ...(normalized.value.quantHint
                ? { "x-oa-quant-hint": normalized.value.quantHint }
                : {}),
              ...(splitOverlay ? splitOverlay.requestHeaders : {})
            }
            const psionicOutcome = yield* Effect.tryPromise({
              try: () =>
                performPsionicFleetFetch({
                  fleetRouter,
                  candidates: splitOverlay ? splitOverlay.dispatchCandidates : fleetPlan.candidates,
                  estimatedPromptTokens,
                  bodyText: upstreamBodyText,
                  fetchImpl,
                  signal: controller.signal,
                  cacheSalt: psionicCacheSalt,
                  ...(Object.keys(extraReqHeaders).length > 0
                    ? { extraHeaders: extraReqHeaders }
                    : {}),
                  dispatchSwarmCandidate: options?.dispatchSwarmCandidate,
                  oaciDispatcher,
                  oaciRequestedMinTier: meshTierToOaciAtLevel(normalized.value.effectiveMinTier),
                  oaciZdrRequired: requireZdr,
                  onSwarmTurnCompleted: (envelope) => {
                    capturedSwarmEnvelope = envelope
                  }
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
            chosenPylonPubkey = psionicOutcome.candidate.backend.pylonMeta?.pylonPubkey
            chosenEndpointUrl = psionicOutcome.candidate.backend.chatCompletionsUrl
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

          // PLANE_0_OWNED ($0.00 owner hardware) and free inkling-2-mini-64k are exempt from cloud USD credit deductions.
          const shouldBillTurn = meterCredits && chosenPlane !== 0 && !isFreeTier
          const expectedIr7HeaderRaw = req.headers["x-oa-expected-ir7-commit"]
          const expectedIr7Header =
            typeof expectedIr7HeaderRaw === "string" ? expectedIr7HeaderRaw.trim() : undefined

          const recordUsageDeductionEffect = (
            usage: ParsedInferenceUsage | null
          ): Effect.Effect<void> =>
            Effect.gen(function*() {
              if (chosenPlane === 3) {
                const plane3Res = yield* executePlane3PostTurnSettlementEffect({
                  meshService,
                  swarmXp,
                  nostrPublisher,
                  checkerPrivateKeyHex: gatewayCheckerPrivkey,
                  checkerAuditUrl,
                  ir7Checker: options?.ir7Checker,
                  validatorAccountId,
                  fetchImpl,
                  envelope: capturedSwarmEnvelope,
                  chosenBackendId,
                  chosenPylonPubkey,
                  chosenEndpointUrl,
                  splitPlan: fleetPlan?.splitPlan,
                  billingAccountId,
                  billingTeamId,
                  meterCredits: shouldBillTurn,
                  isFreeTier,
                  model: normalized.value.model,
                  requestedLoraId: normalized.value.requestedLoraId,
                  resolvedCheckpoint: normalized.value.resolvedCheckpoint,
                  usage,
                  conversationId: conversationHint,
                  expectedIr7CommitSha256: expectedIr7Header
                })
                if (plane3Res.settledBuyerDebit) return
              }
              if (!shouldBillTurn || !creditLedger || !usage) return
              const costMicros = computeInferenceCostMicros({
                model: normalized.value.model,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cachedInputTokens: usage.cachedInputTokens
              })
              if (costMicros <= 0) return
              const reasoningTokens = Math.min(
                usage.outputTokens,
                Math.max(0, usage.reasoningTokens ?? 0)
              )
              const visibleOutputTokens = Math.max(0, usage.outputTokens - reasoningTokens)
              yield* creditLedger
                .deduct({
                  accountId: billingAccountId,
                  ...(billingTeamId
                    ? { teamId: billingTeamId, actorAccountId: principal.accountId }
                    : {}),
                  amountMicros: costMicros,
                  reason: `inference:${normalized.value.model}`,
                  model: normalized.value.model,
                  inputTokens: usage.inputTokens,
                  outputTokens: visibleOutputTokens,
                  cachedTokens: usage.cachedInputTokens,
                  reasoningTokens
                })
                .pipe(Effect.ignore)
            })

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
                    if (webSearchOutcome !== null) {
                      yield* Queue.offer(
                        queue,
                        encoder.encode(formatWebSearchSseComment(webSearchOutcome))
                      ).pipe(Effect.ignore)
                    }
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
            const streamCatalogModel = findGatewayCatalogModel(
              normalized.value.rawBaseModel || normalized.value.model || rawRequestedModelStr
            )
            const streamHeaders = buildGatewayReceiptHeaders({
              requestId: gatewayRequestId,
              whiteLabel: gatewayControls.whiteLabel,
              baseHeaders: {
                "content-type": upstreamContentType,
                "cache-control": "no-store, private",
                "x-accel-buffering": "no",
                "x-content-type-options": "nosniff",
                "x-openagents-min-tier": normalized.value.effectiveMinTier,
                "x-openagents-served-tier": effectiveServedTier,
                "x-oa-backend": chosenBackendId,
                "x-oa-fleet-backend": chosenBackendId,
                "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
                "x-oa-timing": initialTimingHeader,
                ...(chosenPlane !== null ? { "x-oa-plane": String(chosenPlane) } : {}),
                ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
                ...(isPlaygroundZdr ? { "x-oa-playground-zdr": "1" } : {}),
                ...(normalized.value.quantHint
                  ? { "x-oa-quant-hint": normalized.value.quantHint }
                  : {}),
                ...(vlmRewriteResult !== null
                  ? { "x-oa-vlm-reuse-bps": String(vlmRewriteResult.overallReuseBps) }
                  : {}),
                ...(splitOverlay ? splitOverlay.responseHeaders : {}),
                ...(webSearchOutcome !== null
                  ? {
                      "x-oa-web-search": webSearchOutcome.status,
                      "x-oa-web-search-results": String(webSearchOutcome.results.length)
                    }
                  : {})
              },
              atLevel: streamCatalogModel?.atLevel ?? null,
              merkleRoot: streamCatalogModel?.modelMerkleRoot ?? null,
              experimentVariant: activeExperimentVariant
            })
            if (gatewayControls.taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
              yield* gatewayV1.settleTaskBudgetHold({
                accountId: billingAccountId,
                budgetId: gatewayControls.taskBudgetId,
                holdMicros: heldTaskBudgetMicros,
                actualMicros: 0
              })
            }
            return HttpServerResponse.stream(bytesStream, {
              status: upstream.status,
              headers: streamHeaders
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
          if (upstream.ok && (parsedJsonUsage || chosenPlane === 3)) {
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

          const resolvedModelForReceipt =
            normalized.value.rawBaseModel || normalized.value.model || rawRequestedModelStr
          const nonStreamCatalogModel = findGatewayCatalogModel(resolvedModelForReceipt)
          const nonStreamReceipt: GatewayBillingReceipt = computeGatewayBillingReceipt({
            model: resolvedModelForReceipt,
            inputTokens: parsedJsonUsage?.inputTokens ?? estimatedPromptTokens,
            outputTokens: parsedJsonUsage?.outputTokens ?? 0,
            cachedInputTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
            zeroCharge: chosenPlane === 0 || isFreeTier,
            ceiling: gatewayControls.ceiling
          })
          const nonStreamAtLevel =
            chosenPlane === 0 || chosenPlane === 1
              ? 4
              : nonStreamCatalogModel?.atLevel ?? 1
          const nonStreamMerkle = nonStreamCatalogModel?.modelMerkleRoot ?? null
          if (gatewayControls.taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
            yield* gatewayV1.settleTaskBudgetHold({
              accountId: billingAccountId,
              budgetId: gatewayControls.taskBudgetId,
              holdMicros: heldTaskBudgetMicros,
              actualMicros: upstream.ok ? nonStreamReceipt.billed_cost_usd_micros : 0
            })
          }
          if (gatewayV1) {
            const completedAtMs = Date.now()
            yield* gatewayV1.recordUsageReceipt({
              requestId: gatewayRequestId,
              accountId: billingAccountId,
              teamId: billingTeamId ?? null,
              apiKeyId: principal.meshApiKeyId ?? null,
              apiKeyLabel: principal.label,
              model: resolvedModelForReceipt,
              endpoint: "/api/v1/chat/completions",
              status: upstream.ok ? "settled" : "failed",
              promptTokens: parsedJsonUsage?.inputTokens ?? estimatedPromptTokens,
              completionTokens: parsedJsonUsage?.outputTokens ?? 0,
              cacheReadInputTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
              cacheWriteInputTokens: 0,
              cacheReported: (parsedJsonUsage?.cachedInputTokens ?? 0) > 0,
              billedCostUsdMicros: upstream.ok ? nonStreamReceipt.billed_cost_usd_micros : 0,
              listCostUsdMicros: upstream.ok ? nonStreamReceipt.list_cost_usd_micros : 0,
              savedUsdMicros: upstream.ok ? nonStreamReceipt.saved_usd_micros : 0,
              plane:
                chosenPlane === 0 ||
                chosenPlane === 1 ||
                chosenPlane === 2 ||
                chosenPlane === 3
                  ? chosenPlane
                  : null,
              atLevel:
                nonStreamAtLevel === 1 ||
                nonStreamAtLevel === 2 ||
                nonStreamAtLevel === 3 ||
                nonStreamAtLevel === 4
                  ? nonStreamAtLevel
                  : null,
              modelMerkleRoot: nonStreamMerkle,
              totalLatencyMs: Math.max(0, Math.round(jsonDoneMs - gatewayStartMs)),
              timeToFirstTokenMs: null,
              routingOverheadMs: null,
              experimentSlug: activeExperimentSlug,
              experimentVariant: activeExperimentVariant,
              taskBudgetId: gatewayControls.taskBudgetId,
              createdAtMs: gatewayCreatedAtMs,
              completedAtMs
            })
          }
          const enrichedBodyText =
            upstream.ok && upstreamContentType.toLowerCase().includes("json")
              ? enrichBufferedChatJsonWithReceipt({
                  bodyText,
                  requestId: gatewayRequestId,
                  billing: nonStreamReceipt,
                  whiteLabel: gatewayControls.whiteLabel,
                  plane: chosenPlane,
                  atLevel: nonStreamAtLevel,
                  merkleRoot: nonStreamMerkle,
                  experimentVariant: activeExperimentVariant
                })
              : bodyText

          const nonStreamHeaders = buildGatewayReceiptHeaders({
            requestId: gatewayRequestId,
            whiteLabel: gatewayControls.whiteLabel,
            baseHeaders: {
              "cache-control": "no-store, private",
              "x-content-type-options": "nosniff",
              "x-openagents-min-tier": normalized.value.effectiveMinTier,
              "x-openagents-served-tier": effectiveServedTier,
              "x-oa-backend": chosenBackendId,
              "x-oa-fleet-backend": chosenBackendId,
              "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
              "x-oa-timing": nonStreamTimingHeader,
              ...(chosenPlane !== null ? { "x-oa-plane": String(chosenPlane) } : {}),
              ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
              ...(isPlaygroundZdr ? { "x-oa-playground-zdr": "1" } : {}),
              ...(normalized.value.quantHint
                ? { "x-oa-quant-hint": normalized.value.quantHint }
                : {}),
              ...(vlmRewriteResult !== null
                ? { "x-oa-vlm-reuse-bps": String(vlmRewriteResult.overallReuseBps) }
                : {}),
              ...(splitOverlay ? splitOverlay.responseHeaders : {}),
              ...(webSearchOutcome !== null
                ? {
                    "x-oa-web-search": webSearchOutcome.status,
                    "x-oa-web-search-results": String(webSearchOutcome.results.length)
                  }
                : {})
            },
            billing: upstream.ok ? nonStreamReceipt : undefined,
            atLevel: nonStreamAtLevel,
            merkleRoot: nonStreamMerkle,
            experimentVariant: activeExperimentVariant
          })

          return HttpServerResponse.text(enrichedBodyText, {
            status: upstream.status,
            contentType: upstreamContentType,
            headers: nonStreamHeaders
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

      const handleCompletions = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const gatewayStartMs = performance.now()
          const expectedUrl = buildExpectedRequestUrl(req)
          const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
          if (!isPrincipalAuthorizedForInference(principal, env)) {
            return yield* jsonResponse(
              {
                error: "This account or key is not authorized for OpenAgents hosted completions.",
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
          const rawZoneHeader = req.headers["x-openagents-preferred-zone"]
          const preferredZone =
            typeof rawZoneHeader === "string" && rawZoneHeader.trim().length > 0
              ? rawZoneHeader.trim()
              : undefined

          const rawZdrHeader = req.headers["x-openagents-zdr"]
          const headerZdr =
            typeof rawZdrHeader === "string" &&
            (rawZdrHeader.trim() === "1" || rawZdrHeader.trim().toLowerCase() === "true")
          const checkpointOrgId = resolveCheckpointOrgId(principal, billingTeamId ?? requestedTeamId)
          yield* checkpointRegistry.hydrateForOrgEffect(checkpointOrgId)
          const extraCheckpoints = yield* loadCompanyAlignmentCheckpoints(checkpointOrgId)

          const normalized = normalizeCompletionsRequestBody(parsedJson, {
            headerMinTier,
            keyMinTier: principal.meshApiKeyMinTier,
            checkpointRegistry,
            orgId: checkpointOrgId,
            extraCheckpoints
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

          // Raw base & checkpoint completions ALWAYS require positive USD credits (never free tier).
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
              targetPrivateHostId,
              hostedCloud
            })
            dynamicOwnedNodes = snap.ownedNodes
            dynamicSwarmPylons = snap.swarmPylons
          } else if (desktopHostHub !== null && principal.accountId.trim().length > 0) {
            const hostsRes = yield* desktopHostHub
              .listHosts(principal.accountId)
              .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
            dynamicOwnedNodes = projectOwnedHostCandidates(hostsRes.hosts, principal.accountId, {
              hostedCloud
            })
          }

          const resolvedCompSaltSecret = resolvePsionicSaltSecret(
            env["OA_PSIONIC_SALT_SECRET"],
            env["OA_SESSION_SECRET"]
          )
          const baseCacheSalt = deriveTenantCacheSalt(principal.accountId, resolvedCompSaltSecret)
          // Strict ZDR ephemeral salt for /api/v1/completions
          const psionicCacheSalt = crypto
            .createHmac("sha256", baseCacheSalt || "oa-playground-zdr")
            .update(crypto.randomUUID())
            .digest("hex")

          const promptAffinitySource =
            typeof normalized.value.upstreamBody["prompt"] === "string"
              ? normalized.value.upstreamBody["prompt"].slice(0, 1024)
              : JSON.stringify(normalized.value.upstreamBody["prompt"]).slice(0, 1024)
          const affinityKey = crypto
            .createHmac("sha256", psionicCacheSalt)
            .update(`completions:${normalized.value.model}:${promptAffinitySource}`)
            .digest("hex")

          if (fleetRouter.getBackends().length > 0) {
            yield* fleetRouter.ensureFreshHealth(fetchImpl, {
              maxStaleMs: 15_000,
              timeoutMs: 1_500,
              convexAdmin
            })
          }
          const compRequireZdr = normalized.value.requireZdr || headerZdr
          const compRequireTee = compRequireZdr || normalized.value.minAtLevel >= 4
          const fleetPlan = fleetRouter.selectRoutePlan({
            requireTee: compRequireTee,
            requireZdr: compRequireZdr,
            isPrivate: effectiveIsPrivate,
            preferOwned: effectivePreferOwned,
            targetPrivateHostId,
            accountId: principal.accountId,
            effectiveMinTier: normalized.value.effectiveMinTier,
            minAtLevel: normalized.value.minAtLevel,
            explicitSwarmMode: normalized.value.explicitSwarmMode,
            expectedModelMerkleRoot: env["OA_PSIONIC_MODEL_MERKLE_ROOT"],
            estimatedPromptTokens: normalized.value.estimatedPromptTokens,
            affinityKey,
            modelFamily: normalized.value.modelFamily,
            requireCompletions: true,
            requestedLoraId: normalized.value.requestedLoraId,
            priority: normalized.value.requestedPriority,
            preferredZone,
            ownedNodes: dynamicOwnedNodes,
            swarmPylons: dynamicSwarmPylons
          })

          if (!fleetPlan.ok) {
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
                  `Psionic completions backend for "${normalized.value.model}" is not configured.`,
                code: fleetPlan.errorCode ?? "inference_not_configured"
              },
              status
            )
          }

          const controller = new AbortController()
          const upstreamBodyText = JSON.stringify(normalized.value.upstreamBody)
          const dispatchStartMs = performance.now()
          const gatewayMs = Math.max(0, dispatchStartMs - gatewayStartMs)

          let capturedCompEnvelope: SwarmAuditEnvelope | null = null
          const compSplitOverlay = buildModeS2SplitDispatchOverlay(
            fleetPlan.candidates,
            fleetPlan.splitPlan
          )
          const psionicOutcome = yield* Effect.tryPromise({
            try: () =>
              performPsionicFleetFetch({
                fleetRouter,
                candidates: compSplitOverlay.dispatchCandidates,
                estimatedPromptTokens: normalized.value.estimatedPromptTokens,
                bodyText: upstreamBodyText,
                fetchImpl,
                signal: controller.signal,
                cacheSalt: psionicCacheSalt,
                endpointPath: "/v1/completions",
                extraHeaders: {
                  "x-oa-playground-zdr": "1",
                  ...(normalized.value.quantHint
                    ? { "x-oa-quant-hint": normalized.value.quantHint }
                    : {}),
                  ...compSplitOverlay.requestHeaders
                },
                dispatchSwarmCandidate: options?.dispatchSwarmCandidate,
                oaciDispatcher,
                oaciRequestedMinTier: meshTierToOaciAtLevel(normalized.value.effectiveMinTier),
                oaciZdrRequired: compRequireZdr,
                onSwarmTurnCompleted: (envelope) => {
                  capturedCompEnvelope = envelope
                }
              }),
            catch: (err) =>
              new InferenceGatewayError({
                message: err instanceof Error ? err.message : "Completions upstream failed."
              })
          })
          if (!psionicOutcome.ok) {
            controller.abort()
            return yield* jsonResponse(
              { error: psionicOutcome.error, code: psionicOutcome.code },
              psionicOutcome.status
            )
          }

          const upstream = psionicOutcome.response
          const activeLease = psionicOutcome.lease
          const effectiveServedTier = psionicOutcome.candidate.servedTier
          const teeHeaderValue = psionicOutcome.candidate.teeHeaderValue
          const chosenBackendId = psionicOutcome.candidate.backend.id
          const chosenPlane = psionicOutcome.candidate.plane

          if (!meshPrivacyTierSatisfies(effectiveServedTier, normalized.value.effectiveMinTier)) {
            activeLease.release({ ok: false, status: 422 })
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
          const shouldBillTurn = meterCredits && chosenPlane !== 0
          const expectedIr7CompRaw = req.headers["x-oa-expected-ir7-commit"]
          const expectedIr7Comp =
            typeof expectedIr7CompRaw === "string" ? expectedIr7CompRaw.trim() : undefined

          const recordUsageDeductionEffect = (
            usage: ParsedInferenceUsage | null
          ): Effect.Effect<void> =>
            Effect.gen(function*() {
              if (chosenPlane === 3) {
                const plane3Res = yield* executePlane3PostTurnSettlementEffect({
                  meshService,
                  swarmXp,
                  nostrPublisher,
                  checkerPrivateKeyHex: gatewayCheckerPrivkey,
                  checkerAuditUrl,
                  ir7Checker: options?.ir7Checker,
                  validatorAccountId,
                  fetchImpl,
                  envelope: capturedCompEnvelope,
                  chosenBackendId,
                  chosenPylonPubkey: psionicOutcome.candidate.backend.pylonMeta?.pylonPubkey,
                  chosenEndpointUrl: psionicOutcome.candidate.backend.chatCompletionsUrl,
                  splitPlan: fleetPlan.splitPlan,
                  billingAccountId,
                  billingTeamId,
                  meterCredits: shouldBillTurn,
                  isFreeTier: false,
                  model: normalized.value.model,
                  requestedLoraId: normalized.value.requestedLoraId,
                  resolvedCheckpoint: normalized.value.resolvedCheckpoint,
                  usage,
                  expectedIr7CommitSha256: expectedIr7Comp
                })
                if (plane3Res.settledBuyerDebit) return
              }
              if (!shouldBillTurn || !creditLedger || !usage) return
              const costMicros = computeInferenceCostMicros({
                model: normalized.value.model,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cachedInputTokens: usage.cachedInputTokens
              })
              if (costMicros <= 0) return
              const reasoningTokens = Math.min(
                usage.outputTokens,
                Math.max(0, usage.reasoningTokens ?? 0)
              )
              const visibleOutputTokens = Math.max(0, usage.outputTokens - reasoningTokens)
              yield* creditLedger
                .deduct({
                  accountId: billingAccountId,
                  ...(billingTeamId
                    ? { teamId: billingTeamId, actorAccountId: principal.accountId }
                    : {}),
                  amountMicros: costMicros,
                  reason: `completions:${normalized.value.model}`,
                  model: normalized.value.model,
                  inputTokens: usage.inputTokens,
                  outputTokens: visibleOutputTokens,
                  cachedTokens: usage.cachedInputTokens,
                  reasoningTokens
                })
                .pipe(Effect.ignore)
            })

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
                let sawTerminalChunk = false
                let sseCarry = ""
                let latestUsage: ParsedInferenceUsage | null = null
                let deducted = false
                let firstTokenAtMs: number | null = null
                let prevTokenAtMs: number | null = null
                let streamedTokenChunks = 0
                const itlSamplesMs: Array<number> = []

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
                          activeLease.markFirstToken()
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
                    const isTrailingFinalLine = flushTail && i === lines.length - 1
                    out += isTrailingFinalLine ? rawLine : `${rawLine}\n`
                  }
                  return out
                }

                yield* Effect.addFinalizer(() =>
                  Effect.gen(function*() {
                    active = false
                    queueClosed = true
                    activeLease.release({ ok: sawTerminalChunk, status: upstream.status })
                    yield* flushDeductionEffect
                    controller.abort()
                    yield* Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore)
                  })
                )

                yield* Effect.forkScoped(
                  Effect.gen(function*() {
                    while (active) {
                      const readResult = yield* Effect.tryPromise(() => reader.read())
                      if (!active || readResult.done) break
                      if (readResult.value && readResult.value.byteLength > 0) {
                        const decoded = decoder.decode(readResult.value, { stream: true })
                        const processed = processSseChunk(decoded, false)
                        if (processed.length > 0) {
                          yield* Queue.offer(queue, encoder.encode(processed))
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
                      if (sseCarry.length > 0 && isFlushableTrailingSseLine(sseCarry)) {
                        const flushed = processSseChunk("", true)
                        if (flushed.length > 0) {
                          yield* Queue.offer(queue, encoder.encode(`${flushed}\n\n`))
                        }
                      }
                    }
                  }).pipe(
                    Effect.ignore,
                    Effect.ensuring(
                      Effect.gen(function*() {
                        const streamDoneMs = performance.now()
                        const finalTiming: InferenceSplitTiming = {
                          gatewayMs,
                          upstreamConnectMs,
                          queueWaitMs,
                          ttftMs:
                            firstTokenAtMs !== null
                              ? Math.max(0, firstTokenAtMs - dispatchStartMs)
                              : headersArrivedMs,
                          itlP50Ms: computePercentileMs(itlSamplesMs, 50),
                          itlP99Ms: computePercentileMs(itlSamplesMs, 99),
                          e2eMs: Math.max(0, streamDoneMs - gatewayStartMs),
                          cachedTokens: latestUsage?.cachedInputTokens ?? 0,
                          promptTokens:
                            latestUsage?.inputTokens ?? normalized.value.estimatedPromptTokens,
                          completionTokens: latestUsage?.outputTokens ?? streamedTokenChunks,
                          backendId: chosenBackendId,
                          socketReused
                        }
                        activeLease.release({ ok: sawTerminalChunk, status: upstream.status })
                        options?.onTimingSample?.(finalTiming)
                        if (active && !controller.signal.aborted && !queueClosed && sawTerminalChunk) {
                          const timingComment = injectPlaneIntoOaTiming(
                            formatOaTimingSseComment(finalTiming),
                            chosenPlane
                          )
                          yield* Queue.offer(queue, encoder.encode(timingComment)).pipe(Effect.ignore)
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
                "x-oa-fleet-backend": chosenBackendId,
                "x-oa-plane": String(chosenPlane),
                "x-oa-playground-zdr": "1",
                "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
                "x-oa-timing": initialTimingHeader,
                ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
                ...(normalized.value.quantHint
                  ? { "x-oa-quant-hint": normalized.value.quantHint }
                  : {}),
                ...compSplitOverlay.responseHeaders
              }
            })
          }

          const bodyText = yield* Effect.tryPromise({
            try: () => upstream.text(),
            catch: () =>
              new InferenceGatewayError({ message: "Failed reading upstream completions response." })
          })
          const jsonDoneMs = performance.now()
          activeLease.release({ ok: upstream.ok, status: upstream.status })
          const parsedJsonUsage = upstream.ok ? extractUsageFromJsonBody(bodyText) : null
          if (upstream.ok && (parsedJsonUsage || chosenPlane === 3)) {
            yield* recordUsageDeductionEffect(parsedJsonUsage)
          }

          const nonStreamTiming: InferenceSplitTiming = {
            gatewayMs,
            upstreamConnectMs,
            queueWaitMs,
            ttftMs: Math.max(0, jsonDoneMs - dispatchStartMs),
            itlP50Ms: 0,
            itlP99Ms: 0,
            e2eMs: Math.max(0, jsonDoneMs - gatewayStartMs),
            cachedTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
            promptTokens: parsedJsonUsage?.inputTokens ?? normalized.value.estimatedPromptTokens,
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
              "x-oa-fleet-backend": chosenBackendId,
              "x-oa-plane": String(chosenPlane),
              "x-oa-playground-zdr": "1",
              "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
              "x-oa-timing": nonStreamTimingHeader,
              ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
              ...(normalized.value.quantHint
                ? { "x-oa-quant-hint": normalized.value.quantHint }
                : {}),
              ...compSplitOverlay.responseHeaders
            }
          })
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse(
              {
                error: err instanceof Error ? err.message : "Completions gateway error.",
                code: "inference_error"
              },
              502
            )
          })
        )

      const handleListCheckpoints = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const expectedUrl = buildExpectedRequestUrl(req)
          const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
          if (!isPrincipalAuthorizedForInference(principal, env)) {
            return yield* jsonResponse(
              {
                error: "This account or key is not authorized to list checkpoints.",
                code: "forbidden"
              },
              403
            )
          }
          const rawTeamHeader = req.headers["x-openagents-team-id"]
          const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""
          const orgId = resolveCheckpointOrgId(principal, requestedTeamId)
          const extraCheckpoints = yield* loadCompanyAlignmentCheckpoints(orgId)

          let baseModelFilter: string | undefined
          let modeFilter: PlaygroundCheckpointMode | undefined
          try {
            const parsedUrl = new URL(expectedUrl)
            const rawBase = parsedUrl.searchParams.get("baseModel")?.trim()
            if (rawBase && rawBase.length > 0) baseModelFilter = rawBase
            const rawMode = parsedUrl.searchParams.get("mode")?.trim().toLowerCase()
            if (rawMode === "chat" || rawMode === "completions") modeFilter = rawMode
          } catch {
            // ignore query parse errors
          }

          const checkpoints = yield* checkpointRegistry.listForOrgEffect(orgId, {
            baseModel: baseModelFilter,
            mode: modeFilter,
            extraCheckpoints
          })
          return yield* jsonResponse({ orgId, checkpoints }, 200)
        }).pipe(
          Effect.catch((err) =>
            jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
          )
        )

      const handleRegisterCheckpoint = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const expectedUrl = buildExpectedRequestUrl(req)
          const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
          if (!isPrincipalAuthorizedForInference(principal, env)) {
            return yield* jsonResponse(
              {
                error: "This account or key is not authorized to register checkpoints.",
                code: "forbidden"
              },
              403
            )
          }
          const rawTeamHeader = req.headers["x-openagents-team-id"]
          const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""
          const orgId = resolveCheckpointOrgId(principal, requestedTeamId)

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
          if (typeof parsedJson !== "object" || parsedJson === null || Array.isArray(parsedJson)) {
            return yield* jsonResponse(
              { error: "Checkpoint registration requires a JSON object body.", code: "invalid_request" },
              400
            )
          }

          const registered = yield* checkpointRegistry.registerForOrgEffect(
            orgId,
            parsedJson as RegisterPlaygroundCheckpointInput
          )
          if (!registered.ok) {
            return yield* jsonResponse(
              { error: registered.error, code: registered.code },
              registered.status
            )
          }
          return yield* jsonResponse({ checkpoint: registered.checkpoint }, 201)
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse(
              {
                error: err instanceof Error ? err.message : "Failed to register checkpoint.",
                code: "checkpoints_error"
              },
              500
            )
          })
        )

      const verifyInternalTcoAdminSecret = (
        req: HttpServerRequest.HttpServerRequest
      ): "ok" | "unconfigured" | "unauthorized" => {
        const expected = (
          env["OA_INFERENCE_TCO_ADMIN_SECRET"] ??
          env["OA_INTERNAL_ADMIN_SECRET"] ??
          env["OA_SANDBOX_BRIDGE_TOKEN"] ??
          ""
        ).trim()
        if (expected.length === 0) return "unconfigured"
        const headerSecret = req.headers["x-oa-internal-secret"]
        const authHeader = req.headers["authorization"]
        let provided = typeof headerSecret === "string" ? headerSecret.trim() : ""
        if (
          provided.length === 0 &&
          typeof authHeader === "string" &&
          authHeader.toLowerCase().startsWith("bearer ")
        ) {
          provided = authHeader.slice(7).trim()
        }
        if (provided.length === 0) return "unauthorized"
        const a = Buffer.from(provided, "utf8")
        const b = Buffer.from(expected, "utf8")
        return a.length === b.length && crypto.timingSafeEqual(a, b) ? "ok" : "unauthorized"
      }

      const handleInternalTcoWakeupStatus = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const authCheck = verifyInternalTcoAdminSecret(req)
          if (authCheck === "unconfigured") {
            return yield* jsonResponse(
              {
                error: "Internal TCO admin secret not configured.",
                code: "internal_secret_unconfigured"
              },
              503
            )
          }
          if (authCheck === "unauthorized") {
            return yield* jsonResponse(
              { error: "Unauthorized internal TCO admin request.", code: "unauthorized" },
              401
            )
          }
          const snapshot = yield* tcoWakeupController.getWebStatusSnapshot()
          const safeSnapshot = yield* assertUsdOnlyWebPayload(snapshot)
          return yield* jsonResponse(safeSnapshot, 200)
        }).pipe(
          Effect.catch((err) =>
            jsonResponse(
              {
                error: err instanceof Error ? err.message : "Failed to load TCO wakeup status.",
                code: "tco_wakeup_error"
              },
              500
            )
          )
        )

      const handleInternalTcoWakeupEvaluate = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const authCheck = verifyInternalTcoAdminSecret(req)
          if (authCheck === "unconfigured") {
            return yield* jsonResponse(
              {
                error: "Internal TCO admin secret not configured.",
                code: "internal_secret_unconfigured"
              },
              503
            )
          }
          if (authCheck === "unauthorized") {
            return yield* jsonResponse(
              { error: "Unauthorized internal TCO admin request.", code: "unauthorized" },
              401
            )
          }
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
          let parsedJson: Record<string, unknown> = {}
          if (decodedBody.text.trim().length > 0) {
            let raw: unknown
            try {
              raw = JSON.parse(decodedBody.text)
            } catch {
              return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
            }
            if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
              return yield* jsonResponse(
                { error: "TCO evaluation requires a JSON object body.", code: "invalid_request" },
                400
              )
            }
            parsedJson = raw as Record<string, unknown>
          }

          const rawNodes = parsedJson["nodes"]
          const nodes: Array<TcoPlaneTelemetryInput> = []
          if (Array.isArray(rawNodes)) {
            const decodeNode = Schema.decodeUnknownEffect(TcoPlaneTelemetryInputSchema)
            for (const entry of rawNodes) {
              const decodedNode = yield* decodeNode(entry).pipe(
                Effect.mapError(
                  () =>
                    new InferenceGatewayError({
                      message: "Invalid node telemetry entry in TCO evaluation request."
                    })
                )
              )
              nodes.push(decodedNode)
            }
          }

          const numOpt = (k: string): number | undefined => {
            const v = parsedJson[k]
            return typeof v === "number" && Number.isFinite(v) ? v : undefined
          }

          const evalInput: EvaluateTcoWakeupCycleInput = {
            nodes,
            scrapeConfiguredEndpoints: parsedJson["scrapeConfiguredEndpoints"] !== false,
            verifiedWarmPylons: numOpt("verifiedWarmPylons") ?? 0,
            weeklyCreditsBilledMicros: numOpt("weeklyCreditsBilledMicros"),
            overrideCloudUtilBps: numOpt("overrideCloudUtilBps"),
            overrideCloudQueueDepth: numOpt("overrideCloudQueueDepth"),
            offeredUsdMicrosPer1M: numOpt("offeredUsdMicrosPer1M")
          }

          const evaluation = yield* tcoWakeupController.evaluateCycle(evalInput)
          fleetRouter.setTpuOverflowPct(evaluation.overflowControl.recommendedTpuOverflowPct)
          const safeResponse = yield* assertUsdOnlyWebPayload({
            currency: "USD" as const,
            ...evaluation
          })
          return yield* jsonResponse(safeResponse, 200)
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof InferenceGatewayError) {
              return jsonResponse({ error: err.message, code: "invalid_request" }, 400)
            }
            return jsonResponse(
              {
                error: err instanceof Error ? err.message : "Failed to evaluate TCO wakeup cycle.",
                code: "tco_wakeup_error"
              },
              500
            )
          })
        )

      const handleDialectBridge = (
        req: HttpServerRequest.HttpServerRequest,
        dialect: "anthropic_messages" | "openai_responses"
      ) =>
        Effect.gen(function*() {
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
          let originalBody: Record<string, unknown>
          try {
            const parsed = JSON.parse(decodedBody.text)
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              return yield* jsonResponse(
                { error: "Request body must be a JSON object.", code: "invalid_json" },
                400
              )
            }
            originalBody = parsed as Record<string, unknown>
          } catch {
            return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
          }

          const bridged = buildTranslatedChatRequest({
            originalReq: req,
            dialect,
            originalBody
          })
          const chatRes = yield* handleChatCompletions(bridged.request, bridged.bodyJson)
          return yield* translateLiveChatHttpResponse({
            chatResponse: chatRes,
            dialect,
            requestedModel: bridged.requestedModel,
            isStream: bridged.isStream,
            whiteLabel: Boolean(principal.meshApiKeyWhiteLabel)
          })
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse(
              {
                error: err instanceof Error ? err.message : "Inference gateway bridge error.",
                code: "inference_error"
              },
              502
            )
          })
        )

      const handleAnthropicCountTokens = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const expectedUrl = buildExpectedRequestUrl(req)
          yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            return yield* jsonResponse(
              { error: "Request body must be a JSON object.", code: "invalid_json" },
              400
            )
          }
          const inputTokens = estimateAnthropicInputTokens(raw as Record<string, unknown>)
          return yield* jsonResponse({ input_tokens: inputTokens }, 200)
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ error: "Failed to count tokens.", code: "internal_error" }, 500)
          })
        )

      return [
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.prewarmOptions, handlePrewarmOptions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.openAiChatCompletionsOptions, handlePrewarmOptions),
        declareRoute(ROUTE_MESH_CHAT_COMPLETIONS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_OPEN_AI_COMPLETIONS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_ANTHROPIC_MESSAGES_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_OPENAI_RESPONSES_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_CHECKPOINTS_OPTIONS, handlePrewarmOptions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.chatCompletions, handleChatCompletions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.openAiChatCompletions, handleChatCompletions),
        declareRoute(ROUTE_MESH_CHAT_COMPLETIONS, handleChatCompletions),
        declareRoute(ROUTE_OPEN_AI_COMPLETIONS, handleCompletions),
        declareRoute(ROUTE_ANTHROPIC_MESSAGES, (req) =>
          handleDialectBridge(req, "anthropic_messages")
        ),
        declareRoute(ROUTE_ANTHROPIC_MESSAGES_COUNT, handleAnthropicCountTokens),
        declareRoute(ROUTE_OPENAI_RESPONSES, (req) =>
          handleDialectBridge(req, "openai_responses")
        ),
        declareRoute(ROUTE_CHECKPOINTS_LIST, handleListCheckpoints),
        declareRoute(ROUTE_CHECKPOINTS_REGISTER, handleRegisterCheckpoint),
        declareRoute(ROUTE_INTERNAL_TCO_WAKEUP_STATUS, handleInternalTcoWakeupStatus),
        declareRoute(ROUTE_INTERNAL_TCO_WAKEUP_EVALUATE, handleInternalTcoWakeupEvaluate)
      ]
    })
  )

export const InferenceRoutes = makeInferenceRoutes()
