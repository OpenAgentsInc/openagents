// Firm reason: 1 (Modular HTTP routes for OpenAgents Discount Inference Gateway on https://openagents.com/api/v1 — #14712 GW-02..GW-07).
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  CreateExperimentRequestSchema,
  CreateFeedbackRequestSchema,
  CreateTaskBudgetRequestSchema,
  GATEWAY_BASE_URL,
  PatchTaskBudgetRequestSchema,
  UpdateAutoRechargeRequestSchema
} from "@openagentsinc/shared/gateway.ts"
import { Auth, AuthError } from "../Auth.ts"
import { GatewayV1Error, GatewayV1Service } from "../GatewayV1Service.ts"
import {
  declareRoute,
  GATEWAY_V1_ROUTE_AUTH_SPECS,
  GATEWAY_V1_ROUTE_SPECS
} from "./routeAuth.ts"

export { GATEWAY_V1_ROUTE_SPECS }

const jsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(extraHeaders ?? {})
    }
  }).pipe(Effect.orDie)

const buildRequestUrl = (req: HttpServerRequest.HttpServerRequest): string => {
  const host = (req.headers["x-forwarded-host"] ?? req.headers["host"] ?? "openagents.com")
    .split(",")[0]
    ?.trim()
  const proto =
    (req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() ||
    (host && (host.startsWith("127.0.0.1") || host.startsWith("localhost")) ? "http" : "https")
  const path = req.url.startsWith("/") ? req.url : `/${req.url}`
  return `${proto}://${host || "openagents.com"}${path}`
}

const mapGatewayRouteError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse(
      {
        error: {
          message: err.message,
          type: err.status === 403 ? "permission_error" : "authentication_error",
          param: null,
          code: err.status === 403 ? "insufficient_scope" : "invalid_api_key"
        },
        code: err.status === 403 ? "insufficient_scope" : "unauthenticated"
      },
      err.status
    )
  }
  if (err instanceof GatewayV1Error) {
    return jsonResponse(
      {
        error: {
          message: err.message,
          type: err.status === 400 ? "invalid_request_error" : "api_error",
          param: err.param ?? null,
          code: err.code
        },
        code: err.code
      },
      err.status
    )
  }
  return jsonResponse(
    {
      error: {
        message: err instanceof Error ? err.message : "Gateway request failed.",
        type: "api_error",
        param: null,
        code: "internal_error"
      },
      code: "internal_error"
    },
    500
  )
}

const parseBoolParam = (raw: string | null): boolean | undefined => {
  if (raw === null) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "true" || lower === "1") return true
  if (lower === "false" || lower === "0") return false
  return undefined
}

const parseTimestampParam = (raw: string | null): number | undefined => {
  if (!raw || raw.trim().length === 0) return undefined
  const ms = Date.parse(raw.trim())
  return Number.isFinite(ms) ? ms : undefined
}

export const buildGatewayOpenApiSpec = (): Record<string, unknown> => ({
  openapi: "3.1.0",
  info: {
    title: "OpenAgents Inference Gateway API",
    version: "1.0.0",
    description:
      "Prepaid USD-credit, OpenAI- and Anthropic-compatible 4-plane inference gateway on https://openagents.com/api/v1. Authenticate with `Authorization: Bearer oa_live_...` or `x-api-key: oa_live_...` (`Authorization` wins if both are present). Autonomous AI agents can self-register headlessly via `POST https://openagents.com/api/auth/agent/register`, have their owner link GitHub for a one-time $5.00 onboarding credit (`GET /api/auth/agent/github/start?code=...`), and poll `POST /api/auth/agent/register/poll` for their `oa_live_...` key (full guide: https://openagents.com/skill.md and https://openagents.com/AGENTS.md). Zero prompt retention by default; hardware-attested ZDR (`AtLevel 4`) on Plane 0/1 and verified open-weight supply on Plane 2/3."
  },
  servers: [{ url: GATEWAY_BASE_URL }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "oa_live_..." },
      apiKeyHeader: { type: "apiKey", in: "header", name: "x-api-key" }
    }
  },
  paths: {
    "/chat/completions": {
      post: {
        summary: "Create an OpenAI-compatible chat completion",
        description:
          "Supports `min_discount_percent`, `max_input_usd_per_million`, `max_output_usd_per_million`, `ranking` (`balance|discount|speed|throughput|privacy|local_first`), `zdr`, `provider.quantizations`, `x-oa-prompt-cache-session`, `X-OA-Task-Budget`, `X-OA-Experiment`, and `x-oa-stream-receipt`."
      }
    },
    "/completions": { post: { summary: "Create a raw text completion" } },
    "/messages": {
      post: {
        summary: "Create an Anthropic-compatible Message (buffered or SSE, bridged to live 4-plane inference)"
      }
    },
    "/messages/count_tokens": {
      post: { summary: "Count input tokens for an Anthropic Messages payload" }
    },
    "/responses": {
      post: {
        summary: "Create an OpenAI Responses turn (buffered or SSE, bridged to live 4-plane inference)"
      }
    },
    "/embeddings": { post: { summary: "Create vector embeddings" } },
    "/models": { get: { summary: "List live models, USD rates, reference list discounts, ZDR, and Merkle roots (public)" } },
    "/models/supply": { get: { summary: "Preflight supply count under price ceiling, ZDR, and quantization filters" } },
    "/pricing/changes": { get: { summary: "Poll RFC 3339 pricing change feed with SHA-256 pricing_version" } },
    "/account/balance": { get: { summary: "Read prepaid USD balance, available balance, reserved holds, and auto-recharge status" } },
    "/account/auto-recharge": {
      get: { summary: "Read prepaid auto-recharge configuration" },
      put: { summary: "Update prepaid auto-recharge threshold and top-up amount" }
    },
    "/usage/requests": { get: { summary: "List cursor-paginated metadata-only settled request history" } },
    "/usage/daily": { get: { summary: "Read inclusive daily spend, savings, and cache_hit_pct aggregates" } },
    "/usage/team-savings": { get: { summary: "Read cumulative billed vs list USD savings and dedicated fleet upsell signal" } },
    "/keys/{keyId}/task-budgets": {
      get: { summary: "List per-task USD micro-budgets for an API key" },
      post: { summary: "Create a per-task USD micro-budget" }
    },
    "/keys/{keyId}/task-budgets/{budgetId}": {
      get: { summary: "Read a single per-task USD budget" },
      patch: { summary: "Update cap or label on an open task budget" }
    },
    "/keys/{keyId}/task-budgets/{budgetId}/close": {
      post: { summary: "Close a per-task USD budget" }
    },
    "/experiments": {
      get: { summary: "List sticky A/B routing experiments and variant stats" },
      post: { summary: "Create a sticky A/B routing experiment" }
    },
    "/experiments/{experimentId}": { get: { summary: "Inspect one A/B experiment" } },
    "/feedback": { post: { summary: "Score a completed request for experiment evaluation" } }
  }
})

const extractPathParam = (req: HttpServerRequest.HttpServerRequest, indexFromEnd: number): string => {
  const pathname = new URL(req.url, "https://openagents.com").pathname
  const parts = pathname.split("/").filter(Boolean)
  return decodeURIComponent(parts[parts.length - 1 - indexFromEnd] ?? "")
}

export const GatewayV1Routes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const gateway = yield* GatewayV1Service

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, buildRequestUrl(req))

    const handleListModels = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        const url = new URL(req.url, "https://openagents.com")
        const payload = yield* gateway.listCatalogModels({
          type: url.searchParams.get("type") ?? undefined,
          provider: url.searchParams.get("provider") ?? undefined,
          zdr: parseBoolParam(url.searchParams.get("zdr")),
          streaming: parseBoolParam(url.searchParams.get("streaming")),
          reasoning: parseBoolParam(url.searchParams.get("reasoning")),
          vision: parseBoolParam(url.searchParams.get("vision"))
        })
        return yield* jsonResponse(payload, 200, { "cache-control": "public, max-age=60" })
      }).pipe(Effect.catch(mapGatewayRouteError))

    return [
      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.listModels, handleListModels),
      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.listPublicModels, handleListModels),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.openApiSpec, () =>
        jsonResponse(buildGatewayOpenApiSpec(), 200, { "cache-control": "public, max-age=300" })
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.pricingChanges, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const url = new URL(req.url, "https://openagents.com")
          const sinceIso = (url.searchParams.get("since") ?? "").trim()
          if (sinceIso.length === 0) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "missing_since",
                param: "since",
                message: "Query parameter `since` (RFC 3339 timestamp) is required."
              })
            )
          }
          const rawLimit = url.searchParams.get("limit")
          const limit = rawLimit !== null ? Number(rawLimit) : undefined
          const payload = yield* gateway.listPricingChanges({
            sinceIso,
            ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {})
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.modelSupply, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const url = new URL(req.url, "https://openagents.com")
          const modelId = (url.searchParams.get("model") ?? "").trim()
          if (modelId.length === 0) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "missing_model",
                param: "model",
                message: "Query parameter `model` is required."
              })
            )
          }
          const rawMinDisc = url.searchParams.get("min_discount_percent")
          const minDiscountPercent =
            rawMinDisc !== null && rawMinDisc.trim().length > 0 ? Number(rawMinDisc) : undefined
          if (
            minDiscountPercent !== undefined &&
            (!Number.isFinite(minDiscountPercent) || minDiscountPercent < 0 || minDiscountPercent > 99.99)
          ) {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_min_discount",
                param: "min_discount_percent",
                message: "min_discount_percent must be between 0 and 99.99."
              })
            )
          }
          const rawQuants = (url.searchParams.get("quantizations") ?? "").trim()
          const quantizations =
            rawQuants.length > 0
              ? rawQuants
                  .split(",")
                  .map((q) => q.trim().toLowerCase())
                  .filter(Boolean)
              : null
          const payload = yield* gateway.evaluateSupply({
            modelId,
            ceiling: {
              ...(minDiscountPercent !== undefined ? { minDiscountPercent } : {})
            },
            zdr: parseBoolParam(url.searchParams.get("zdr")),
            quantizations,
            requirePromptCache: parseBoolParam(url.searchParams.get("require_prompt_cache"))
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.accountBalance, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const payload = yield* gateway.getAccountBalance(principal.accountId)
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.getAutoRecharge, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const payload = yield* gateway.getAutoRecharge(principal.accountId)
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.putAutoRecharge, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const decoded = Schema.decodeUnknownOption(UpdateAutoRechargeRequestSchema)(raw)
          if (decoded._tag === "None") {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_input",
                message: "Expected { enabled: boolean, threshold_usd: number, recharge_amount_usd: number }."
              })
            )
          }
          const payload = yield* gateway.updateAutoRecharge(principal.accountId, {
            enabled: decoded.value.enabled,
            thresholdUsd: decoded.value.threshold_usd,
            rechargeAmountUsd: decoded.value.recharge_amount_usd
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.usageRequests, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "https://openagents.com")
          const rawLimit = url.searchParams.get("limit")
          const limit = rawLimit !== null ? Number(rawLimit) : undefined
          const payload = yield* gateway.listUsageRequests({
            accountId: principal.accountId,
            startMs: parseTimestampParam(url.searchParams.get("start_at")),
            endMs: parseTimestampParam(url.searchParams.get("end_at")),
            apiKeyId: (url.searchParams.get("api_key_id") ?? "").trim() || undefined,
            limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
            cursor: (url.searchParams.get("cursor") ?? "").trim() || undefined
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.usageDaily, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "https://openagents.com")
          const payload = yield* gateway.getUsageDaily({
            accountId: principal.accountId,
            startMs: parseTimestampParam(url.searchParams.get("start_at")),
            endMs: parseTimestampParam(url.searchParams.get("end_at"))
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.usageTeamSavings, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "https://openagents.com")
          const payload = yield* gateway.getTeamSavings({
            accountId: principal.accountId,
            startMs: parseTimestampParam(url.searchParams.get("start_at")),
            endMs: parseTimestampParam(url.searchParams.get("end_at"))
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.listKeyTaskBudgets, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keyId = extractPathParam(req, 1)
          const effectiveKeyId =
            keyId === "self" ? (principal.meshApiKeyId ?? "self") : keyId
          const payload = yield* gateway.listTaskBudgets({
            accountId: principal.accountId,
            keyId: effectiveKeyId
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.createKeyTaskBudget, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keyId = extractPathParam(req, 1)
          const effectiveKeyId =
            keyId === "self" ? (principal.meshApiKeyId ?? "self") : keyId
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const decoded = Schema.decodeUnknownOption(CreateTaskBudgetRequestSchema)(raw)
          if (decoded._tag === "None") {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_input",
                message: "Expected { cap_usd: number, label?: string }."
              })
            )
          }
          const payload = yield* gateway.createTaskBudget({
            accountId: principal.accountId,
            keyId: effectiveKeyId,
            label: decoded.value.label,
            capUsd: decoded.value.cap_usd
          })
          return yield* jsonResponse(payload, 201)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.getKeyTaskBudget, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keyId = extractPathParam(req, 2)
          const budgetId = extractPathParam(req, 0)
          const payload = yield* gateway.getTaskBudget({
            accountId: principal.accountId,
            keyId: keyId === "self" ? (principal.meshApiKeyId ?? "self") : keyId,
            budgetId
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.patchKeyTaskBudget, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keyId = extractPathParam(req, 2)
          const budgetId = extractPathParam(req, 0)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const decoded = Schema.decodeUnknownOption(PatchTaskBudgetRequestSchema)(raw)
          if (decoded._tag === "None") {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_input",
                message: "Expected { label?: string, cap_usd?: number }."
              })
            )
          }
          const payload = yield* gateway.patchTaskBudget({
            accountId: principal.accountId,
            keyId: keyId === "self" ? (principal.meshApiKeyId ?? "self") : keyId,
            budgetId,
            label: decoded.value.label,
            capUsd: decoded.value.cap_usd
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.closeKeyTaskBudget, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const keyId = extractPathParam(req, 3)
          const budgetId = extractPathParam(req, 1)
          const payload = yield* gateway.closeTaskBudget({
            accountId: principal.accountId,
            keyId: keyId === "self" ? (principal.meshApiKeyId ?? "self") : keyId,
            budgetId
          })
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.listExperiments, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const payload = yield* gateway.listExperiments(principal.accountId)
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.createExperiment, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const decoded = Schema.decodeUnknownOption(CreateExperimentRequestSchema)(raw)
          if (decoded._tag === "None") {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_input",
                message: "Expected { slug: string, variants: [{ name, weight, model?, ... }] }."
              })
            )
          }
          const payload = yield* gateway.createExperiment({
            accountId: principal.accountId,
            slug: decoded.value.slug,
            name: decoded.value.name,
            variants: decoded.value.variants
          })
          return yield* jsonResponse(payload, 201)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.getExperiment, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const experimentId = extractPathParam(req, 0)
          const payload = yield* gateway.getExperiment(principal.accountId, experimentId)
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.createFeedback, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const decoded = Schema.decodeUnknownOption(CreateFeedbackRequestSchema)(raw)
          if (decoded._tag === "None") {
            return yield* Effect.fail(
              new GatewayV1Error({
                status: 400,
                code: "invalid_input",
                message: "Expected { request_id: string, score: number (1..5), passed?: boolean, comment?: string }."
              })
            )
          }
          const payload = yield* gateway.recordFeedback({
            accountId: principal.accountId,
            requestId: decoded.value.request_id,
            score: decoded.value.score,
            passed: decoded.value.passed,
            comment: decoded.value.comment
          })
          return yield* jsonResponse(payload, 201)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      declareRoute(GATEWAY_V1_ROUTE_AUTH_SPECS.pylonSellerEarnings, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const payload = yield* gateway.getSellerEarnings(principal.accountId)
          return yield* jsonResponse(payload, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      )
    ]
  })
)
