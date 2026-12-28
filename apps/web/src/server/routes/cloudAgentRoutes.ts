/**
 * Issue `#15124` (`M2`) — Persistent Scale-to-Zero Cloud Agent Routes (`/api/v1/cloud-agents*`)
 * & RFC 8693 Host-Scoped Audience Token Exchange (`POST /api/v1/auth/token-exchange`).
 */
import { assertMcpWireJsonSafeEffect } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import { normalizeSubscriptionPlanId } from "@openagentsinc/shared/credits.ts"
import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError, type AuthPrincipal } from "../Auth.ts"
import {
  CloudAgentError,
  CloudAgentService,
  isHostScopedAudienceToken,
  isPsionicBackgroundNoWakeHeader
} from "../sandboxCloudAgents.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_CLOUD_AGENTS_LIST: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/cloud-agents",
  authScope: "authenticated",
  summary: "List persistent scale-to-zero Cloud Agents without waking sleeping containers on x-psionic-background: 1"
}

const ROUTE_CLOUD_AGENTS_ELIGIBILITY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/cloud-agents/eligibility",
  authScope: "authenticated",
  summary: "Check persistent Cloud Agent plan eligibility (Plus=1 4G/25G, Super=2 4G/100G, Ultra=4 8G/100G)"
}

const ROUTE_CLOUD_AGENTS_CREATE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/cloud-agents",
  authScope: "authenticated",
  summary: "Provision an idempotent persistent scale-to-zero Cloud Agent volume and PsionicDaemonServer image"
}

const ROUTE_CLOUD_AGENTS_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/cloud-agents/:id",
  authScope: "authenticated",
  summary: "Inspect a single persistent Cloud Agent enforcing RFC 8693 host:<agentId> audience scoping"
}

const ROUTE_CLOUD_AGENTS_START: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/cloud-agents/:id/start",
  authScope: "authenticated",
  summary: "Wake a sleeping Cloud Agent (202 waking -> 200 running; x-psionic-background: 1 never wakes)"
}

const ROUTE_CLOUD_AGENTS_SLEEP: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/cloud-agents/:id/sleep",
  authScope: "authenticated",
  summary: "Scale an active Cloud Agent back to zero ($0 idle compute) while retaining its persistent volume"
}

const ROUTE_CLOUD_AGENTS_REGISTER_TRIGGER: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/cloud-agents/:id/triggers",
  authScope: "authenticated",
  summary: "Register a scheduled cron routine with zero-token gateCommand pre-check on a Cloud Agent"
}

const ROUTE_CLOUD_AGENTS_DISPATCH_TRIGGER: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/cloud-agents/:id/triggers/dispatch",
  authScope: "authenticated",
  summary: "Dispatch an idempotent scheduled cron tick enforcing zero-token gateCommand before waking LLM"
}

const ROUTE_CLOUD_AGENTS_HANDOFF: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/cloud-agents/:id/handoff",
  authScope: "authenticated",
  summary: "Execute OA3E v3 CloudMirror + git-patch bidirectional handoff while pausing source cron/bot triggers"
}

const ROUTE_RFC8693_TOKEN_EXCHANGE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/auth/token-exchange",
  authScope: "authenticated",
  summary: "RFC 8693 OAuth 2.0 Token Exchange minting short-lived host:<agentId> audience passes (~60s refresh skew)"
}

export const CLOUD_AGENT_ROUTE_AUTH_SPECS = {
  listAgents: ROUTE_CLOUD_AGENTS_LIST,
  eligibility: ROUTE_CLOUD_AGENTS_ELIGIBILITY,
  createAgent: ROUTE_CLOUD_AGENTS_CREATE,
  getAgent: ROUTE_CLOUD_AGENTS_GET,
  startAgent: ROUTE_CLOUD_AGENTS_START,
  sleepAgent: ROUTE_CLOUD_AGENTS_SLEEP,
  registerTrigger: ROUTE_CLOUD_AGENTS_REGISTER_TRIGGER,
  dispatchTrigger: ROUTE_CLOUD_AGENTS_DISPATCH_TRIGGER,
  handoffAgent: ROUTE_CLOUD_AGENTS_HANDOFF,
  tokenExchange: ROUTE_RFC8693_TOKEN_EXCHANGE
} as const satisfies Record<string, DeclaredRouteSpec>

export const CLOUD_AGENT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  CLOUD_AGENT_ROUTE_AUTH_SPECS
)

const jsonCloudAgentResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders
    }
  }).pipe(Effect.orDie)

const readHeader = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
  name: string
): string | undefined => {
  const v = headers[name.toLowerCase()]
  if (typeof v === "string") return v.trim() || undefined
  if (Array.isArray(v) && v.length > 0) return v.join(", ").trim() || undefined
  return undefined
}

const extractBearerToken = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): string | undefined => {
  const authHdr = readHeader(headers, "authorization")
  if (!authHdr || !/^bearer\s+/i.test(authHdr)) return undefined
  return authHdr.slice(7).trim() || undefined
}

const decodeJsonOrFormBody = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, CloudAgentError> =>
  Effect.gen(function* () {
    const rawText = yield* req.text.pipe(
      Effect.mapError(
        () => new CloudAgentError({ status: 400, code: "invalid_body", message: "Failed reading request body." })
      )
    )
    const trimmed = rawText.trim()
    if (trimmed.length === 0) return {}

    const ct = (readHeader(req.headers, "content-type") ?? "").toLowerCase()
    if (ct.includes("application/x-www-form-urlencoded")) {
      const params = new URLSearchParams(trimmed)
      const out: Record<string, unknown> = {}
      params.forEach((val, key) => {
        out[key] = val
      })
      return out
    }

    const safeText = yield* assertMcpWireJsonSafeEffect(trimmed).pipe(
      Effect.mapError(
        (e) => new CloudAgentError({ status: 400, code: e.reason, message: e.message })
      )
    )
    const parsed = yield* Effect.try({
      try: () => JSON.parse(safeText) as unknown,
      catch: () => new CloudAgentError({ status: 400, code: "invalid_json", message: "Body must be valid JSON." })
    })
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return yield* new CloudAgentError({
        status: 400,
        code: "invalid_json_object",
        message: "Body must be a JSON object."
      })
    }
    return parsed as Record<string, unknown>
  })

const mapCloudAgentHttpError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonCloudAgentResponse({ error: "unauthenticated", code: "unauthenticated", message: err.message }, err.status)
  }
  if (err instanceof CloudAgentError) {
    return jsonCloudAgentResponse({ error: err.code, code: err.code, message: err.message }, err.status)
  }
  return jsonCloudAgentResponse(
    { error: "cloud_agent_error", code: "cloud_agent_error", message: err instanceof Error ? err.message : String(err) },
    500
  )
}

export const CloudAgentRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const cloudAgents = yield* CloudAgentService

    const authenticatePrimary = (
      req: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<AuthPrincipal, AuthError> =>
      auth.resolveHeaders(req.headers, req.method, req.url)

    /**
     * Authenticates an `/api/v1/cloud-agents/:id*` request using EITHER an RFC 8693
     * `oahost1.*` host-scoped audience token (rejecting `host:A` on `host:B` with `403`!)
     * OR a primary account credential.
     */
    const authenticateAgentScoped = (
      req: HttpServerRequest.HttpServerRequest,
      targetAgentId: string
    ): Effect.Effect<AuthPrincipal, AuthError | CloudAgentError> =>
      Effect.gen(function* () {
        const bearer = extractBearerToken(req.headers)
        if (isHostScopedAudienceToken(bearer)) {
          const claims = yield* cloudAgents.verifyHostAudienceTokenForAgent(bearer!, targetAgentId)
          return {
            accountId: claims.sub,
            kind: "person",
            authMethod: "bearer",
            label: claims.sub,
            ...(claims.org ? { organizationId: claims.org } : {})
          }
        }
        return yield* authenticatePrimary(req)
      })

    return [
      declareRoute(ROUTE_CLOUD_AGENTS_LIST, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticatePrimary(req)
          const isBackground = isPsionicBackgroundNoWakeHeader(req.headers)
          const url = new URL(req.url, "http://localhost")
          const teamId = url.searchParams.get("teamId") ?? readHeader(req.headers, "x-openagents-team-id")
          const agents = yield* cloudAgents.listAgents(principal, { teamId, isBackground })
          return yield* jsonCloudAgentResponse({
            agents,
            backgroundNoWake: isBackground
          })
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_ELIGIBILITY, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticatePrimary(req)
          const url = new URL(req.url, "http://localhost")
          const teamId = url.searchParams.get("teamId") ?? readHeader(req.headers, "x-openagents-team-id")
          const rawPlan = url.searchParams.get("plan")
          const eligibility = yield* cloudAgents.getEligibility(principal, {
            teamId,
            ...(rawPlan ? { planOverride: normalizeSubscriptionPlanId(rawPlan) } : {})
          })
          return yield* jsonCloudAgentResponse(eligibility)
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_CREATE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticatePrimary(req)
          const body = yield* decodeJsonOrFormBody(req)
          const idem = readHeader(req.headers, "idempotency-key") ?? readHeader(req.headers, "x-idempotency-key")
          const teamId =
            (typeof body["teamId"] === "string" ? body["teamId"] : undefined) ??
            readHeader(req.headers, "x-openagents-team-id")
          const out = yield* cloudAgents.createAgent(principal, {
            name: typeof body["name"] === "string" ? body["name"] : "",
            ...(typeof body["repo"] === "string" ? { repo: body["repo"] } : {}),
            ...(typeof body["image"] === "string" ? { image: body["image"] } : {}),
            ...(teamId ? { teamId } : {}),
            ...(idem ? { idempotencyKey: idem } : {})
          })
          return yield* jsonCloudAgentResponse(
            { agent: out.agent },
            out.replayed ? 200 : 201,
            out.replayed ? { "x-idempotent-replay": "true" } : undefined
          )
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_GET, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const agentId = (params["id"] ?? "").trim()
          const principal = yield* authenticateAgentScoped(req, agentId)
          const isBackground = isPsionicBackgroundNoWakeHeader(req.headers)
          const agent = yield* cloudAgents.getAgent(principal, agentId, { isBackground })
          return yield* jsonCloudAgentResponse({ agent })
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_START, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const agentId = (params["id"] ?? "").trim()
          const principal = yield* authenticateAgentScoped(req, agentId)
          const isBackground = isPsionicBackgroundNoWakeHeader(req.headers)
          const out = yield* cloudAgents.startAgent(principal, agentId, { isBackground })
          return yield* jsonCloudAgentResponse(
            {
              status: out.status,
              isSleeping: out.agent.isSleeping,
              wokeContainer: out.wokeContainer,
              agent: out.agent
            },
            out.httpStatus
          )
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_SLEEP, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const agentId = (params["id"] ?? "").trim()
          const principal = yield* authenticateAgentScoped(req, agentId)
          const agent = yield* cloudAgents.sleepAgent(principal, agentId)
          return yield* jsonCloudAgentResponse({ agent }, 200)
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_REGISTER_TRIGGER, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const agentId = (params["id"] ?? "").trim()
          const principal = yield* authenticateAgentScoped(req, agentId)
          const body = yield* decodeJsonOrFormBody(req)
          const routine = yield* cloudAgents.registerCronRoutine(principal, agentId, {
            ...(typeof body["routineId"] === "string" ? { routineId: body["routineId"] } : {}),
            name: typeof body["name"] === "string" ? body["name"] : "",
            cron: typeof body["cron"] === "string" ? body["cron"] : "",
            gateCommand: typeof body["gateCommand"] === "string" ? body["gateCommand"] : "",
            prompt: typeof body["prompt"] === "string" ? body["prompt"] : ""
          })
          return yield* jsonCloudAgentResponse({ routine }, 201)
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_DISPATCH_TRIGGER, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const agentId = (params["id"] ?? "").trim()
          const principal = yield* authenticateAgentScoped(req, agentId)
          const body = yield* decodeJsonOrFormBody(req)
          const outcome = yield* cloudAgents.dispatchCronTrigger(principal, agentId, {
            routineId: typeof body["routineId"] === "string" ? body["routineId"] : "",
            tickId: typeof body["tickId"] === "string" ? body["tickId"] : ""
          })
          return yield* jsonCloudAgentResponse(outcome, 200)
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_CLOUD_AGENTS_HANDOFF, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const agentId = (params["id"] ?? "").trim()
          const principal = yield* authenticateAgentScoped(req, agentId)
          const body = yield* decodeJsonOrFormBody(req)
          const direction =
            body["direction"] === "cloud_to_local" ? "cloud_to_local" : "local_to_cloud"
          const handoff = yield* cloudAgents.handoffAgent(principal, agentId, {
            direction,
            originHostId: typeof body["originHostId"] === "string" ? body["originHostId"] : "local-host",
            originSessionId: typeof body["originSessionId"] === "string" ? body["originSessionId"] : `sess_${agentId}`,
            oa3eSummaryWire: typeof body["oa3eSummaryWire"] === "string" ? body["oa3eSummaryWire"] : "oa3e.v3.summary",
            oa3eTranscriptWire: typeof body["oa3eTranscriptWire"] === "string" ? body["oa3eTranscriptWire"] : "oa3e.v3.transcript",
            ...(typeof body["keyEpoch"] === "number" ? { keyEpoch: body["keyEpoch"] } : {}),
            branchName: typeof body["branchName"] === "string" ? body["branchName"] : "main",
            headCommitSha: typeof body["headCommitSha"] === "string" ? body["headCommitSha"] : "1".repeat(40),
            ...(typeof body["gitDiffPatch"] === "string" ? { gitDiffPatch: body["gitDiffPatch"] } : {})
          })
          return yield* jsonCloudAgentResponse(handoff, 200)
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      ),

      declareRoute(ROUTE_RFC8693_TOKEN_EXCHANGE, (req) =>
        Effect.gen(function* () {
          const body = yield* decodeJsonOrFormBody(req)
          const subjectToken = typeof body["subject_token"] === "string" ? body["subject_token"].trim() : ""
          const headerBearer = extractBearerToken(req.headers)
          if (isHostScopedAudienceToken(subjectToken) || isHostScopedAudienceToken(headerBearer)) {
            return yield* new CloudAgentError({
              status: 401,
              code: "host_token_reexchange_forbidden",
              message: "Host-scoped audience tokens cannot be re-exchanged for another audience."
            })
          }
          const principal = subjectToken
            ? yield* auth.resolveHeaders(
                { ...req.headers, authorization: `Bearer ${subjectToken}`, cookie: undefined },
                req.method,
                req.url
              )
            : yield* authenticatePrimary(req)

          let actorToken: string | undefined
          let actorAccountId: string | undefined
          if ("actor_token" in body && body["actor_token"] !== undefined) {
            if (typeof body["actor_token"] !== "string" || body["actor_token"].trim().length === 0) {
              return yield* new CloudAgentError({
                status: 400,
                code: "invalid_actor_token",
                message: "actor_token must be a non-empty string when provided."
              })
            }
            const cleanActor = body["actor_token"].trim()
            if (isHostScopedAudienceToken(cleanActor)) {
              return yield* new CloudAgentError({
                status: 401,
                code: "invalid_actor_token",
                message: "Host-scoped audience tokens cannot be used as actor_token."
              })
            }
            const resolvedActor = yield* auth
              .resolveHeaders({ authorization: `Bearer ${cleanActor}` }, req.method, req.url)
              .pipe(Effect.result)
            if (resolvedActor._tag === "Success" && resolvedActor.success.accountId !== "dev_local") {
              actorAccountId = resolvedActor.success.accountId
            } else {
              actorToken = cleanActor
            }
          }

          const exchanged = yield* cloudAgents.exchangeHostAudienceToken(principal, {
            grantType: typeof body["grant_type"] === "string" ? body["grant_type"] : "",
            audience: typeof body["audience"] === "string" ? body["audience"] : "",
            ...(actorToken ? { actorToken } : {}),
            ...(actorAccountId ? { actorAccountId } : {}),
            ...(typeof body["ttl_seconds"] === "number" ? { ttlSeconds: body["ttl_seconds"] } : {}),
            ...(typeof body["refresh_skew_seconds"] === "number"
              ? { refreshSkewSeconds: body["refresh_skew_seconds"] }
              : {})
          })
          return yield* jsonCloudAgentResponse(exchanged, 200)
        }).pipe(Effect.catch(mapCloudAgentHttpError))
      )
    ]
  })
)
