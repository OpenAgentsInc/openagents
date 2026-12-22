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
import { Effect, Stream } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  HELIUM_FREE_MODEL_ID,
  STARTER_CREDIT_DOLLARS,
  utcDayStartMs
} from "@openagentsinc/shared/credits.ts"
import {
  EARN_CONCIERGE_DAILY_ACCOUNT_LIMIT,
  EARN_CONCIERGE_DAILY_CAP_MICROS,
  EARN_CONCIERGE_HOURLY_ACCOUNT_LIMIT,
  EARN_CONCIERGE_SURFACE_HEADER,
  EARN_CONCIERGE_SURFACE_VALUE,
  validateEarnConciergeGatewayRequest
} from "@openagentsinc/shared/earn-concierge.ts"
import { parseGatewayRoutingControls } from "@openagentsinc/shared/gateway.ts"
import {
  meshPrivacyTierSatisfies,
  parseMeshPrivacyTier,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import {
  isOpenAgentsHostedModelId,
  prependOpenAgentsIdentityIfMissing
} from "@openagentsinc/shared/modelIdentity.ts"
import {
  decodeInferenceRequestBodyStream,
  MAX_INFERENCE_DECODED_BYTES,
  type DecodeInferenceBodyResult,
  type SupportedInferenceContentEncoding
} from "@openagentsinc/shared/node/inference-compression.ts"
import { generateNostrKeypair } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  isUpstreamMalformedMediaError,
  sanitizeMultimodalMessages
} from "@openagentsinc/shared/vertex-media.ts"
import { Auth, AuthError } from "../Auth.ts"
import { ConvexAdminClient } from "../ConvexAdminClient.ts"
import {
  CreditLedgerService,
  isHeliumFreePromoEnabled,
  resolveHeliumDailyNetworkCapMicros
} from "../CreditLedgerService.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { recordSponsoredConciergeTurnInExplorer } from "../explorer/explorerChannel1Hooks.ts"
import { ExplorerLedgerService } from "../explorer/ExplorerLedgerService.ts"
import { GatewayV1Error, GatewayV1Service } from "../GatewayV1Service.ts"
import {
  makeGatewayRequestId,
  preflightGatewayCatalogControls,
  resolvePlane4AuthorizedTarget,
  sanitizeBodyForUpstream
} from "../lib/gatewayWireBridge.ts"
import {
  FleetTcoWakeupController,
  makeFleetTcoWakeupController,
  type FleetTcoWakeupControllerApi
} from "../lib/fleetTcoWakeupController.ts"
import {
  executeChatStreamAndBufferedResponseEffect,
  executeModeS3MoaResponseEffect,
  executePlane4PassthroughEffect
} from "../lib/inferenceChatResponseExecution.ts"
import {
  bindClientDisconnectAbort,
  buildExpectedRequestUrl,
  buildModeS2SplitDispatchOverlay,
  buildPrometheusEndpointsFromFleetBackends,
  CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL,
  DEFAULT_INFERENCE_SSE_KEEPALIVE_MS,
  extractClientRateLimitKey,
  INFERENCE_MODEL_MAP,
  InferenceGatewayError,
  isCheckpointModelSlug,
  isConfidentialPsionicModel,
  isInklingModel,
  isPrincipalAuthorizedForInference,
  isPsionicDeepseekModel,
  isPsionicFleetModel,
  jsonResponse,
  makeWakeupBeaconPublisher,
  normalizeCompletionsRequestBody,
  normalizeInferenceRequestBody,
  PSIONIC_DEEPSEEK_V41_MODEL_ID,
  PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL,
  PSIONIC_QWEN4_FLEET_MODEL_ID,
  resolveCheckpointOrgId,
  STREAM_INTERRUPTED_ERROR_CODE,
  STREAM_INTERRUPTED_ERROR_MESSAGE,
  type InferenceRoutesOptions,
  type InferenceUpstreamTarget,
  type NormalizedCompletionsRequest,
  type NormalizedInferenceRequest
} from "../lib/inferenceRequestNormalization.ts"
import { createInferenceSecondaryHandlers } from "../lib/inferenceSecondaryHandlers.ts"
import {
  meshTierToOaciAtLevel,
  performPsionicFleetFetch,
  performUpstreamFetch,
  resetInferenceTokenCacheForTests,
  resolveConfidentialQwen4Upstream,
  resolveInferenceUpstreamUrls,
  type SwarmAuditEnvelope
} from "../lib/inferenceUpstreamDispatch.ts"
import { makeNostrRelayPublisher } from "../lib/nostrRelayPublisher.ts"
import { createOaciSwarmDispatcher } from "../lib/oaciSwarmDispatch.ts"
import {
  buildFleetBackendsFromEnv,
  computePrefixAffinityKey,
  deriveTenantCacheSalt,
  estimateChatPromptTokens,
  OaFleetRouter,
  projectOwnedHostCandidates,
  resolvePsionicSaltSecret,
  type FleetComputePlane,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type InflightTurnLease
} from "../lib/oaFleetRouter.ts"
import { handleOpenCodePlaygroundChatRequest } from "../lib/playgroundOpenCodeProxy.ts"
import {
  executePlaygroundWebSearch,
  FreeTierRateLimiter,
  injectWebSearchContextIntoMessages,
  INKLING_2_MINI_64K_MODEL_ID,
  PlaygroundCheckpointRegistry,
  resolveExaConfigEffect,
  type PlaygroundWebSearchOutcome
} from "../lib/playgroundCheckpoints.ts"
import {
  getSharedUpstreamClient,
  getUpstreamTransportTelemetry,
  parseUpstreamQueueWaitHeaderMs
} from "../lib/upstreamPool.ts"
import {
  makeVlmScreenshotPrefixCache,
  VLM_MERGED_TILE_PX,
  VLM_TILE_DOMAIN,
  type VlmMultimodalRewriteOutput
} from "../lib/vlmScreenshotPrefixCache.ts"
import { MeshService } from "../MeshService.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import { buildChildProcessEnv } from "../ServerEnvConfig.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  declareRoute,
  INFERENCE_ROUTE_AUTH_SPECS,
  INFERENCE_ROUTE_SPECS as BASE_INFERENCE_ROUTE_SPECS,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

const ROUTE_MESH_CHAT_COMPLETIONS = { method: "POST", path: "/api/mesh/v1/chat/completions", authScope: "authenticated", summary: "Model Mesh OpenAI-compatible Chat Completions endpoint routed through unified 4-plane oa-fleet-router v2" } as const satisfies DeclaredRouteSpec
const ROUTE_MESH_CHAT_COMPLETIONS_OPTIONS = { method: "OPTIONS", path: "/api/mesh/v1/chat/completions", authScope: "public", summary: "Prewarm TLS/HTTP2 connection to the Model Mesh /api/mesh/v1/chat/completions endpoint" } as const satisfies DeclaredRouteSpec
const ROUTE_OPEN_AI_COMPLETIONS = { method: "POST", path: "/api/v1/completions", authScope: "authenticated", summary: "OpenAI-compatible raw text/token Completions endpoint for Inkling-2-Mini-Base, Qwen4, and checkpoint LoRAs via oa-fleet-router" } as const satisfies DeclaredRouteSpec
const ROUTE_OPEN_AI_COMPLETIONS_OPTIONS = { method: "OPTIONS", path: "/api/v1/completions", authScope: "public", summary: "Prewarm TLS/HTTP2 connection to the /api/v1/completions endpoint" } as const satisfies DeclaredRouteSpec
const ROUTE_ANTHROPIC_MESSAGES = { method: "POST", path: "/api/v1/messages", authScope: "authenticated", summary: "Anthropic-compatible Messages API bridged directly to OpenAgents' live 4-plane inference gateway (buffered + SSE)" } as const satisfies DeclaredRouteSpec
const ROUTE_ANTHROPIC_MESSAGES_OPTIONS = { method: "OPTIONS", path: "/api/v1/messages", authScope: "public", summary: "Prewarm TLS/HTTP2 connection to /api/v1/messages" } as const satisfies DeclaredRouteSpec
const ROUTE_ANTHROPIC_MESSAGES_COUNT = { method: "POST", path: "/api/v1/messages/count_tokens", authScope: "authenticated", summary: "Count input tokens for an Anthropic Messages payload on https://openagents.com/api/v1" } as const satisfies DeclaredRouteSpec
const ROUTE_OPENAI_RESPONSES = { method: "POST", path: "/api/v1/responses", authScope: "authenticated", summary: "OpenAI Responses API bridged directly to OpenAgents' live 4-plane inference gateway (buffered + SSE)" } as const satisfies DeclaredRouteSpec
const ROUTE_OPENAI_RESPONSES_OPTIONS = { method: "OPTIONS", path: "/api/v1/responses", authScope: "public", summary: "Prewarm TLS/HTTP2 connection to /api/v1/responses" } as const satisfies DeclaredRouteSpec
const ROUTE_CHECKPOINTS_LIST = { method: "GET", path: "/api/v1/checkpoints", authScope: "authenticated", summary: "List stock OpenAgents checkpoints and org-scoped Multi-LoRA checkpoints available to the Playground and API" } as const satisfies DeclaredRouteSpec
const ROUTE_CHECKPOINTS_REGISTER = { method: "POST", path: "/api/v1/checkpoints", authScope: "authenticated", summary: "Register an org-scoped PEFT/GGUF LoRA checkpoint for hot-loaded Multi-LoRA serving" } as const satisfies DeclaredRouteSpec
const ROUTE_CHECKPOINTS_OPTIONS = { method: "OPTIONS", path: "/api/v1/checkpoints", authScope: "public", summary: "Prewarm /api/v1/checkpoints endpoint" } as const satisfies DeclaredRouteSpec
const ROUTE_INTERNAL_TCO_WAKEUP_STATUS = { method: "GET", path: "/api/internal/inference/tco-wakeup", authScope: "internal_secret", summary: "Read unified 4-plane weekly USD-only TCO summary, recommended tpu_overflow_pct, and Standby Pylon wakeup controller state" } as const satisfies DeclaredRouteSpec
const ROUTE_INTERNAL_TCO_WAKEUP_EVALUATE = { method: "POST", path: "/api/internal/inference/tco-wakeup/evaluate", authScope: "internal_secret", summary: "Run a 4-plane weekly TCO & Standby Pylon demand-wakeup evaluation cycle and return USD-only summary and wakeup beacon status" } as const satisfies DeclaredRouteSpec
const ROUTE_PLAYGROUND_OPENCODE_CHAT_COMPLETIONS = { method: "POST", path: "/api/playground/opencode/chat/completions", authScope: "public", summary: "Stateless Playground streaming proxy forwarding the caller's own x-opencode-api-key to https://opencode.ai/inference/openai/v1/chat/completions (zero server key storage or OpenAgents credit usage)" } as const satisfies DeclaredRouteSpec
const ROUTE_PLAYGROUND_OPENCODE_CHAT_COMPLETIONS_OPTIONS = { method: "OPTIONS", path: "/api/playground/opencode/chat/completions", authScope: "public", summary: "Prewarm /api/playground/opencode/chat/completions endpoint" } as const satisfies DeclaredRouteSpec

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
  ROUTE_PLAYGROUND_OPENCODE_CHAT_COMPLETIONS_OPTIONS,
  ROUTE_PLAYGROUND_OPENCODE_CHAT_COMPLETIONS,
  ROUTE_INTERNAL_TCO_WAKEUP_STATUS,
  ROUTE_INTERNAL_TCO_WAKEUP_EVALUATE
]

export {
  CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL,
  decodeInferenceRequestBodyStream,
  DEFAULT_INFERENCE_SSE_KEEPALIVE_MS,
  INFERENCE_MODEL_MAP,
  isCheckpointModelSlug,
  isConfidentialPsionicModel,
  isInklingModel,
  isPrincipalAuthorizedForInference,
  isPsionicDeepseekModel,
  isPsionicFleetModel,
  MAX_INFERENCE_DECODED_BYTES,
  normalizeCompletionsRequestBody,
  normalizeInferenceRequestBody,
  PSIONIC_DEEPSEEK_V41_MODEL_ID,
  PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL,
  PSIONIC_QWEN4_FLEET_MODEL_ID,
  resetInferenceTokenCacheForTests,
  resolveConfidentialQwen4Upstream,
  resolveInferenceUpstreamUrls,
  STREAM_INTERRUPTED_ERROR_CODE,
  STREAM_INTERRUPTED_ERROR_MESSAGE,
  type DecodeInferenceBodyResult,
  type InferenceRoutesOptions,
  type InferenceUpstreamTarget,
  type NormalizedCompletionsRequest,
  type NormalizedInferenceRequest,
  type SupportedInferenceContentEncoding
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
      const convexAdminOpt = yield* Effect.serviceOption(ConvexAdminClient)
      const convexAdmin =
        options?.convexAdmin !== undefined
          ? options.convexAdmin
          : convexAdminOpt._tag === "Some"
            ? convexAdminOpt.value
            : null
      const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const desktopHostHub = desktopHostHubOpt._tag === "Some" ? desktopHostHubOpt.value : null
      const tcoWakeupOpt = yield* Effect.serviceOption(FleetTcoWakeupController)
      const gatewayV1Opt = yield* Effect.serviceOption(GatewayV1Service)
      const gatewayV1 = gatewayV1Opt._tag === "Some" ? gatewayV1Opt.value : null
      const explorerLedgerOpt = yield* Effect.serviceOption(ExplorerLedgerService)
      const explorerLedger = explorerLedgerOpt._tag === "Some" ? explorerLedgerOpt.value : null

      const env = options?.env ?? buildChildProcessEnv()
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
      const heliumDailyCache = {
        dayStartMs: 0,
        baseSpendMicros: 0,
        localDeltaMicros: 0,
        fetchedAtMs: 0
      }
      const earnConciergeState = {
        dayStartMs: 0,
        dailySpendMicros: 0,
        accountTurnsByDay: new Map<string, number>(),
        accountHourTimestamps: new Map<string, Array<number>>()
      }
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
          const gatewayControls = parsedControls.value
          const activeExperimentSlug: string | null = null
          const activeExperimentVariant: string | null = null

          const rawRequestedModelStr =
            typeof rawBodyObj["model"] === "string" ? rawBodyObj["model"].trim() : ""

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
              return yield* executePlane4PassthroughEffect({
                plane4,
                rawBodyObj,
                rawRequestedModelStr,
                gatewayRequestId,
                gatewayCreatedAtMs,
                gatewayControls,
                gatewayV1,
                billingAccountId,
                billingTeamId,
                principal,
                heldTaskBudgetMicros,
                activeExperimentSlug,
                activeExperimentVariant
              })
            }
          }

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

          const normalized = normalizeInferenceRequestBody(parsedJson, {
            headerMinTier,
            keyMinTier: principal.meshApiKeyMinTier,
            checkpointRegistry,
            orgId: checkpointOrgId
          })
          if (!normalized.ok) {
            return yield* jsonResponse(
              { error: normalized.error, code: normalized.code },
              normalized.status
            )
          }

          const effectiveIsPrivate = normalized.value.isPrivate || headerPrivate
          const effectivePreferOwned = normalized.value.preferOwned || headerPreferOwned
          const targetPrivateHostId = headerPrivateHostId ?? normalized.value.targetPrivateHostId
          const isFreeTier = normalized.value.isFreeTier
          const isPlaygroundZdr = headerPlaygroundZdr || isFreeTier

          const rawSurfaceHeader = req.headers[EARN_CONCIERGE_SURFACE_HEADER]
          const isEarnConciergeSurface =
            typeof rawSurfaceHeader === "string" &&
            rawSurfaceHeader.trim().toLowerCase() === EARN_CONCIERGE_SURFACE_VALUE

          // Free Gemini Helium for any logged-in user (no per-user credit/rate limits),
          // subject to a network-wide daily spend cap ($1,000/day UTC by default),
          // plus a dedicated zero-debit $250/day Earn Mode Concierge envelope.
          const isHeliumModel = normalized.value.model === HELIUM_FREE_MODEL_ID
          let isFreeHeliumTurn = false
          let heliumDailyCapHit = false

          if (isEarnConciergeSurface) {
            const conciergeValidation = validateEarnConciergeGatewayRequest(
              rawBodyObj,
              normalized.value.model
            )
            if (!conciergeValidation.ok) {
              return yield* jsonResponse(
                {
                  error: conciergeValidation.message,
                  code: `earn_concierge_${conciergeValidation.code}`
                },
                400
              )
            }
            const nowMs = Date.now()
            const dayStartMs = utcDayStartMs(nowMs)
            if (earnConciergeState.dayStartMs !== dayStartMs) {
              earnConciergeState.dayStartMs = dayStartMs
              earnConciergeState.dailySpendMicros = 0
              earnConciergeState.accountTurnsByDay.clear()
              earnConciergeState.accountHourTimestamps.clear()
            }
            const acctKey = principal.accountId || extractClientRateLimitKey(req, principal)
            const dayTurns = earnConciergeState.accountTurnsByDay.get(acctKey) ?? 0
            const hourCutoff = nowMs - 60 * 60 * 1000
            const recentHour = (earnConciergeState.accountHourTimestamps.get(acctKey) ?? []).filter(
              (ts) => ts > hourCutoff
            )
            if (
              recentHour.length >= EARN_CONCIERGE_HOURLY_ACCOUNT_LIMIT ||
              dayTurns >= EARN_CONCIERGE_DAILY_ACCOUNT_LIMIT
            ) {
              return yield* jsonResponse(
                {
                  error: "Earn Mode Concierge rate limit reached. Try again later.",
                  code: "earn_concierge_rate_limited"
                },
                429
              )
            }
            if (earnConciergeState.dailySpendMicros >= EARN_CONCIERGE_DAILY_CAP_MICROS) {
              return yield* jsonResponse(
                {
                  error: "Today's free Earn Mode Concierge budget has been reached. Resets at 00:00 UTC.",
                  code: "earn_concierge_daily_cap_reached"
                },
                429
              )
            }
            recentHour.push(nowMs)
            earnConciergeState.accountHourTimestamps.set(acctKey, recentHour)
            earnConciergeState.accountTurnsByDay.set(acctKey, dayTurns + 1)
            // Conservative ~3,000 micros (~$0.003) reservation per short Helium concierge turn
            earnConciergeState.dailySpendMicros += 3_000
            isFreeHeliumTurn = true
            yield* recordSponsoredConciergeTurnInExplorer(explorerLedger, {
              requestId: gatewayRequestId,
              accountId: acctKey,
              model: normalized.value.model,
              sponsoredMicros: 3_000,
              nowMs
            })
          }

          const heliumCapMicros = resolveHeliumDailyNetworkCapMicros()
          if (
            !isFreeHeliumTurn &&
            isHeliumModel &&
            !effectiveIsPrivate &&
            isHeliumFreePromoEnabled() &&
            heliumCapMicros > 0
          ) {
            const nowMs = Date.now()
            const dayStartMs = utcDayStartMs(nowMs)
            if (heliumDailyCache.dayStartMs !== dayStartMs) {
              heliumDailyCache.dayStartMs = dayStartMs
              heliumDailyCache.baseSpendMicros = 0
              heliumDailyCache.localDeltaMicros = 0
              heliumDailyCache.fetchedAtMs = 0
            }
            if (
              creditLedger?.getModelDailyNetworkSpend &&
              (heliumDailyCache.fetchedAtMs === 0 || nowMs - heliumDailyCache.fetchedAtMs >= 15_000)
            ) {
              const snap = yield* creditLedger.getModelDailyNetworkSpend(HELIUM_FREE_MODEL_ID, nowMs)
              heliumDailyCache.dayStartMs = snap.dayStartMs
              heliumDailyCache.baseSpendMicros = snap.spendUsdMicros
              heliumDailyCache.localDeltaMicros = 0
              heliumDailyCache.fetchedAtMs = nowMs
            }
            const todayHeliumSpendMicros =
              heliumDailyCache.baseSpendMicros + heliumDailyCache.localDeltaMicros
            if (todayHeliumSpendMicros < heliumCapMicros) {
              isFreeHeliumTurn = true
            } else {
              heliumDailyCapHit = true
            }
          }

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

          if (
            !effectiveIsPrivate &&
            !isFreeTier &&
            !isFreeHeliumTurn &&
            meterCredits &&
            creditLedger.enforceBalance
          ) {
            const summary =
              resolvedBilling.summary ?? (yield* creditLedger.getAccountSummary(billingAccountId))
            if (summary.balanceUsdMicros <= 0) {
              if (heliumDailyCapHit) {
                const capDollars = Math.round(heliumCapMicros / 1_000_000)
                return yield* jsonResponse(
                  {
                    error: `Today's $${capDollars.toLocaleString("en-US")} network-wide free Gemini Helium budget has been reached. Resets at 00:00 UTC, or add USD credits to continue.`,
                    code: "helium_daily_cap_reached",
                    dailyCapUsdMicros: heliumCapMicros
                  },
                  429
                )
              }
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
          const detachClientAbort = bindClientDisconnectAbort(req, controller)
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
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  detachClientAbort()
                  controller.abort()
                })
              ),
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
                tenantSalt:
                  saltBytes.byteLength >= 8
                    ? saltBytes
                    : Buffer.from("oa-vlm-default-salt", "utf8"),
                cachePrompt:
                  normalized.value.upstreamBody["cache_prompt"] !== false && !isPlaygroundZdr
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

          if (isPsionicRoute && fleetPlan && normalized.value.explicitSwarmMode === "S3_moa") {
            return yield* executeModeS3MoaResponseEffect({
              req,
              fleetRouter,
              fleetSelectInput,
              fleetPlan,
              normalized: normalized.value,
              upstreamBodyForDispatch,
              options,
              fetchImpl,
              controller,
              psionicCacheSalt,
              isPlaygroundZdr,
              requireZdr,
              oaciDispatcher,
              meshService,
              nostrPublisher,
              gatewayCheckerPrivkey,
              checkerAuditUrl,
              validatorAccountId,
              billingAccountId,
              billingTeamId,
              meterCredits,
              isFreeTier,
              creditLedger,
              principal,
              conversationHint,
              gatewayMs,
              vlmRewriteResult
            }).pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  detachClientAbort()
                  controller.abort()
                })
              )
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
              ...(normalized.value.quantHint ? { "x-oa-quant-hint": normalized.value.quantHint } : {}),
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
            }).pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  detachClientAbort()
                  controller.abort()
                })
              )
            )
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
            }).pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  detachClientAbort()
                  controller.abort()
                })
              )
            )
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
                }).pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      detachClientAbort()
                      controller.abort()
                    })
                  )
                )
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

          return yield* executeChatStreamAndBufferedResponseEffect({
            req,
            upstream,
            activeLease,
            controller,
            isPsionicRoute,
            normalized: normalized.value,
            rawRequestedModelStr,
            estimatedPromptTokens,
            effectiveServedTier,
            teeHeaderValue,
            chosenBackendId,
            chosenPlane,
            chosenPylonPubkey,
            chosenEndpointUrl,
            capturedSwarmEnvelope,
            splitPlan: fleetPlan?.splitPlan,
            splitOverlay,
            webSearchOutcome,
            vlmRewriteResult,
            isPlaygroundZdr,
            isFreeTier: isFreeTier || isFreeHeliumTurn,
            ...(isHeliumModel
              ? {
                  onUsageRecorded: (costMicros: number) => {
                    const dayStartMs = utcDayStartMs(Date.now())
                    if (heliumDailyCache.dayStartMs !== dayStartMs) {
                      heliumDailyCache.dayStartMs = dayStartMs
                      heliumDailyCache.baseSpendMicros = 0
                      heliumDailyCache.localDeltaMicros = 0
                      heliumDailyCache.fetchedAtMs = 0
                    }
                    heliumDailyCache.localDeltaMicros += costMicros
                  }
                }
              : {}),
            meterCredits,
            creditLedger,
            meshService,
            nostrPublisher,
            gatewayCheckerPrivkey,
            checkerAuditUrl,
            validatorAccountId,
            fetchImpl,
            options,
            billingAccountId,
            billingTeamId,
            principal,
            conversationHint,
            gatewayStartMs,
            dispatchStartMs,
            gatewayMs,
            headersArrivedMs,
            upstreamConnectMs,
            socketReused,
            queueWaitMs,
            upstreamContentType,
            sseKeepaliveIntervalMs,
            gatewayRequestId,
            gatewayCreatedAtMs,
            gatewayControls,
            gatewayV1,
            heldTaskBudgetMicros,
            activeExperimentSlug,
            activeExperimentVariant
          }).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                detachClientAbort()
                activeLease?.release({ ok: false, status: 499 })
                controller.abort()
              })
            ),
            Effect.tap(() =>
              Effect.sync(() => {
                if (!(normalized.value.stream && upstream.ok && upstream.body)) {
                  detachClientAbort()
                }
              })
            )
          )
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

      const {
        handleCompletions,
        handleListCheckpoints,
        handleRegisterCheckpoint,
        handleInternalTcoWakeupStatus,
        handleInternalTcoWakeupEvaluate,
        handleDialectBridge,
        handleAnthropicCountTokens
      } = createInferenceSecondaryHandlers({
        auth,
        env,
        hostedCloud,
        maxDecodedBytes,
        creditLedger,
        teamProjectStore,
        meshService,
        desktopHostHub,
        convexAdmin,
        checkpointRegistry,
        fleetRouter,
        fetchImpl,
        oaciDispatcher,
        nostrPublisher,
        gatewayCheckerPrivkey,
        checkerAuditUrl,
        validatorAccountId,
        tcoWakeupController,
        options,
        handleChatCompletions
      })

      const handleOpenCodePlaygroundChat = (req: HttpServerRequest.HttpServerRequest) =>
        handleOpenCodePlaygroundChatRequest({ req, fetchImpl, maxDecodedBytes })

      return [
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.prewarmOptions, handlePrewarmOptions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.openAiChatCompletionsOptions, handlePrewarmOptions),
        declareRoute(ROUTE_MESH_CHAT_COMPLETIONS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_OPEN_AI_COMPLETIONS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_ANTHROPIC_MESSAGES_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_OPENAI_RESPONSES_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_CHECKPOINTS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_PLAYGROUND_OPENCODE_CHAT_COMPLETIONS_OPTIONS, handlePrewarmOptions),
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
        declareRoute(ROUTE_PLAYGROUND_OPENCODE_CHAT_COMPLETIONS, handleOpenCodePlaygroundChat),
        declareRoute(ROUTE_INTERNAL_TCO_WAKEUP_STATUS, handleInternalTcoWakeupStatus),
        declareRoute(ROUTE_INTERNAL_TCO_WAKEUP_EVALUATE, handleInternalTcoWakeupEvaluate)
      ]
    })
  )

export const InferenceRoutes = makeInferenceRoutes()
