import { timingSafeEqual } from "node:crypto"
import { assertMcpWireJsonSafeEffect } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import { extractRequestedAccountProfileHeader } from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { Effect, Layer, Schema } from "effect"
import { FetchHttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError } from "../server/Auth.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import {
  executeWithSideEffectOutbox,
  extractSideEffectMetadataFromObject,
  SideEffectBlockedError
} from "../server/SideEffectOutbox.ts"
import { McpCacheStore } from "./CacheStore.ts"
import { McpCredentialVault } from "./CredentialVault.ts"
import { resolveBuiltInMcpAppHtml } from "./ext/Apps.ts"
import { McpGateway } from "./Gateway.ts"
import { McpOAuthClient } from "./OAuthClient.ts"
import { resolveRequestOrigin } from "./OAuthServer.ts"

/**
 * HTTP routes for the Project MCP Connector Gateway, OAuth 2.1 callback,
 * and secret-isolated Cloud Sandbox `/api/internal/mcp/*` relay.
 */

const UpsertConnectorBodySchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  url: Schema.String,
  enabled: Schema.optional(Schema.Boolean),
  authMode: Schema.optional(Schema.Literals(["oauth", "bearer", "none"])),
  bearerToken: Schema.optional(Schema.String),
  clientId: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  protocolPreference: Schema.optional(Schema.Literals(["2026-07-28", "auto"])),
  deferTools: Schema.optional(Schema.Boolean),
  customHeaders: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  roleToolAllowlist: Schema.optional(Schema.Record(Schema.String, Schema.Array(Schema.String)))
})

const StartOAuthBodySchema = Schema.Struct({
  scopes: Schema.optional(Schema.Array(Schema.String)),
  returnTo: Schema.optional(Schema.String),
  wwwAuthenticate: Schema.optional(Schema.String)
})

const CompleteOAuthUrlBodySchema = Schema.Struct({
  callbackUrl: Schema.String
})

const CallToolBodySchema = Schema.Struct({
  connectorId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  qualifiedName: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  inputResponses: Schema.optional(Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))),
  requestState: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
  // Optional turn-scoped side-effect outbox metadata
  turnId: Schema.optional(Schema.String),
  conversationId: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  idempotencyKey: Schema.optional(Schema.String),
  verifiedRetry: Schema.optional(Schema.Boolean),
  confirmationToken: Schema.optional(Schema.String),
  readOnly: Schema.optional(Schema.Boolean),
  // Used only for bridge-authenticated `/api/internal/mcp/call`
  accountId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  callerRole: Schema.optional(Schema.String),
  accountProfile: Schema.optional(Schema.String)
})

const SwitchConnectorAccountBodySchema = Schema.Struct({
  profileId: Schema.String,
  secretValue: Schema.optional(Schema.String),
  headerName: Schema.optional(Schema.String)
})

const InternalToolsBodySchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  projectId: Schema.String,
  connectorId: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  bypassCache: Schema.optional(Schema.Boolean),
  callerRole: Schema.optional(Schema.String)
})

const InternalSkillsBodySchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  projectId: Schema.String,
  connectorId: Schema.optional(Schema.String),
  skillUri: Schema.optional(Schema.String),
  fileUri: Schema.optional(Schema.String)
})

const jsonResp = (data: unknown, status = 200, headers?: Record<string, string>) =>
  HttpServerResponse.json(data, {
    status,
    headers: { "cache-control": "no-store", ...(headers ?? {}) }
  }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.text(JSON.stringify(data), { status }))
  )

const toLowercaseHeaders = (
  req: HttpServerRequest.HttpServerRequest
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    out[k.toLowerCase()] = v
  }
  return out
}

const verifySandboxBridgeToken = (req: HttpServerRequest.HttpServerRequest): boolean => {
  const expected = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (expected.length === 0) return false
  const rawHeader = req.headers["x-oa-sandbox-token"]
  const candidate = typeof rawHeader === "string" ? rawHeader.trim() : ""
  if (candidate.length === 0) return false
  const a = Buffer.from(candidate)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

const sanitizeReturnTo = (raw: string | undefined, fallback = "/"): string => {
  const s = (raw ?? "").trim()
  if (s.startsWith("/") && !s.startsWith("//") && !s.includes("\r") && !s.includes("\n") && !s.includes("\\")) {
    return s
  }
  return fallback
}

const splitQualifiedTool = (
  connectorId: string | undefined,
  toolName: string | undefined,
  qualifiedName: string | undefined
): { readonly connectorId: string; readonly toolName: string } | null => {
  if (connectorId && toolName && connectorId.trim().length > 0 && toolName.trim().length > 0) {
    return { connectorId: connectorId.trim(), toolName: toolName.trim() }
  }
  if (qualifiedName && qualifiedName.includes("__")) {
    const idx = qualifiedName.indexOf("__")
    const cid = qualifiedName.slice(0, idx).trim()
    const tname = qualifiedName.slice(idx + 2).trim()
    if (cid.length > 0 && tname.length > 0) {
      return { connectorId: cid, toolName: tname }
    }
  }
  return null
}

const decodeBody = <A>(
  schema: Schema.Codec<A, unknown, never, never>,
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<
  A,
  { readonly status: number; readonly message: string; readonly code?: string | undefined }
> =>
  req.text.pipe(
    Effect.mapError(() => ({ status: 400, message: "Invalid JSON request body" })),
    Effect.flatMap((rawText) => {
      if (rawText.trim().length === 0) {
        return Effect.fail({ status: 400, message: "Invalid JSON request body" })
      }
      return assertMcpWireJsonSafeEffect(rawText).pipe(
        Effect.mapError((err) => ({
          status: 400,
          code: err.reason,
          message: err.message
        }))
      )
    }),
    Effect.flatMap((safeText) =>
      Effect.try({
        try: () => JSON.parse(safeText) as unknown,
        catch: () => ({ status: 400, message: "Invalid JSON request body" })
      })
    ),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError((err) => ({ status: 400, message: `Validation error: ${String(err)}` }))
      )
    )
  )

const mapGatewayRouteError = (err: unknown) => {
  if (err instanceof AuthError) return jsonResp({ error: err.message }, err.status)
  if (err instanceof SideEffectBlockedError) {
    return jsonResp(
      {
        error: err.message,
        code: err.code,
        state: err.state,
        idempotencyKey: err.idempotencyKey,
        toolName: err.toolName,
        argsHash: err.argsHash,
        blocked: true,
        ...(err.receipt !== undefined ? { receipt: err.receipt } : {})
      },
      409
    )
  }
  if (typeof err === "object" && err !== null) {
    const rec = err as Record<string, unknown>
    const tag = typeof rec["_tag"] === "string" ? rec["_tag"] : undefined
    const explicitCode = typeof rec["code"] === "string" ? rec["code"] : undefined
    const diagnostics = Array.isArray(rec["diagnostics"]) ? rec["diagnostics"] : undefined
    const msg = typeof rec["message"] === "string" ? rec["message"] : String(err)
    if (typeof rec["status"] === "number" && rec["status"] >= 400 && rec["status"] < 600) {
      return jsonResp(
        {
          error: msg,
          ...(explicitCode ? { code: explicitCode } : tag ? { code: tag } : {}),
          ...(diagnostics && diagnostics.length > 0 ? { diagnostics } : {})
        },
        rec["status"]
      )
    }
    if (
      tag === "InsecureEndpointError" ||
      tag === "InvalidMetadataError" ||
      tag === "AudienceMismatchError" ||
      tag === "OAuthMixUpError" ||
      tag === "VaultError"
    ) {
      const reason = typeof rec["reason"] === "string" ? rec["reason"] : undefined
      const status =
        reason === "not_found"
          ? 404
          : reason === "persistence"
            ? 503
            : tag === "VaultError" && reason === "crypto"
              ? 500
              : 400
      return jsonResp({ error: msg, code: tag }, status)
    }
    if (tag === "OAuthDiscoveryError" || tag === "OAuthTokenError") {
      return jsonResp({ error: msg, code: tag }, 502)
    }
  }
  return jsonResp({ error: String(err) }, 500)
}

/**
 * Default live services layer for the Phase 2 MCP Gateway (`McpCredentialVault`,
 * `McpCacheStore`, `McpOAuthClient`, `McpGateway`).
 */
export const McpGatewayServicesLive = McpGateway.layer.pipe(
  Layer.provideMerge(McpOAuthClient.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      McpCredentialVault.layerFromEnv,
      McpCacheStore.layerMemory(),
      FetchHttpClient.layer
    )
  )
)

/**
 * `HttpRouter` routes exposing Project MCP Connector CRUD, OAuth 2.1 start/callback,
 * live tool & SEP-2640 skill discovery/execution, and Cloud Sandbox `/api/internal/mcp/*`.
 */
export const McpGatewayRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const vault = yield* McpCredentialVault
    const oauth = yield* McpOAuthClient
    const gateway = yield* McpGateway
    const eventStoreOpt = yield* Effect.serviceOption(SessionEventStore)
    const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)

    const resolveCallerRole = (
      accountId: string,
      projectId: string,
      fallbackRole?: string | undefined
    ): Effect.Effect<string | undefined> => {
      if (teamStoreOpt._tag !== "Some") return Effect.succeed(fallbackRole)
      return Effect.gen(function*() {
        const proj = yield* teamStoreOpt.value
          .getProject(accountId, projectId)
          .pipe(Effect.orElseSucceed(() => null))
        if (!proj) return fallbackRole
        if (!proj.teamId) return proj.accountId === accountId ? "owner" : (fallbackRole ?? "member")
        const teamDetail = yield* teamStoreOpt.value
          .getTeam(accountId, proj.teamId)
          .pipe(Effect.orElseSucceed(() => null))
        return teamDetail?.currentUserRole ?? fallbackRole ?? "member"
      })
    }

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(toLowercaseHeaders(req), req.method)

    const resolveHeaderIdempotencyKey = (req: HttpServerRequest.HttpServerRequest): string | undefined => {
      const headers = toLowercaseHeaders(req)
      const val = headers["idempotency-key"]
      return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined
    }

    const executeMcpToolCall = (opts: {
      readonly req: HttpServerRequest.HttpServerRequest
      readonly accountId: string
      readonly projectId: string
      readonly connectorId: string
      readonly toolName: string
      readonly body: typeof CallToolBodySchema.Type
      readonly publicOrigin: string
    }) => {
      const headers = toLowercaseHeaders(opts.req)
      const headerIdemKey = resolveHeaderIdempotencyKey(opts.req)
      const explicitIdemKey =
        headerIdemKey ??
        (opts.body.idempotencyKey && opts.body.idempotencyKey.trim().length > 0
          ? opts.body.idempotencyKey.trim()
          : undefined)
      const outboxAlreadyRecorded = headers["x-oa-outbox-recorded"] === "1"
      const turnId = opts.body.turnId?.trim() || ""
      const conversationId = opts.body.conversationId?.trim() || ""
      const verifiedRetry =
        opts.body.verifiedRetry === true || headers["x-oa-verified-retry"] === "true"
      const confirmationToken =
        opts.body.confirmationToken?.trim() ||
        headers["x-oa-confirmation-token"]?.trim() ||
        undefined
      const requestedProfile =
        opts.body.accountProfile?.trim() || extractRequestedAccountProfileHeader(headers)

      const invokeGateway = (idempotencyKey?: string | undefined) =>
        Effect.gen(function*() {
          const callerRole = yield* resolveCallerRole(
            opts.accountId,
            opts.projectId,
            opts.body.callerRole
          )
          return yield* gateway.callConnectorTool({
            accountId: opts.accountId,
            projectId: opts.projectId,
            connectorId: opts.connectorId,
            toolName: opts.toolName,
            arguments: opts.body.arguments,
            inputResponses: opts.body.inputResponses as any,
            requestState: opts.body.requestState,
            publicOrigin: opts.publicOrigin,
            timeoutMs: opts.body.timeoutMs,
            ...(callerRole ? { callerRole } : {}),
            ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
            ...(requestedProfile ? { accountProfile: requestedProfile } : {}),
            ...(turnId.length > 0 ? { turnId } : {})
          })
        })

      if (
        eventStoreOpt._tag === "Some" &&
        !outboxAlreadyRecorded &&
        turnId.length > 0 &&
        conversationId.length > 0 &&
        opts.body.readOnly !== true
      ) {
        return executeWithSideEffectOutbox(eventStoreOpt.value, {
          ctx: {
            accountId: opts.accountId,
            conversationId,
            turnId,
            ...(opts.body.toolCallId !== undefined ? { toolCallId: opts.body.toolCallId } : {}),
            ...(explicitIdemKey !== undefined ? { idempotencyKey: explicitIdemKey } : {}),
            verifiedRetry,
            ...(confirmationToken !== undefined ? { confirmationToken } : {}),
            sourceDevice: "mcp_gateway"
          },
          target: "mcp",
          toolName: `${opts.connectorId}__${opts.toolName}`,
          args: opts.body.arguments ?? {},
          execute: (resolvedKey) => invokeGateway(resolvedKey),
          extractReceipt: (outcome) => {
            if (outcome.status === "complete") {
              if (outcome.result.isError === true) {
                return { status: "failed", httpStatus: 200, error: "MCP tool returned isError=true" }
              }
              const meta = extractSideEffectMetadataFromObject(outcome.result.structuredContent)
              return {
                status: "committed",
                httpStatus: 200,
                ...meta
              }
            }
            return {
              status: "failed",
              httpStatus: outcome.status === "auth_required" ? 401 : 202,
              error: outcome.status
            }
          }
        })
      }

      return invokeGateway(explicitIdemKey)
    }

    const handlePluginUpstreamRelay = (
      req: HttpServerRequest.HttpServerRequest,
      method: "GET" | "POST" | "DELETE"
    ) =>
      Effect.gen(function*() {
        const headers = toLowercaseHeaders(req)
        const url = new URL(req.url, "http://localhost")
        let accountId = ""
        if (verifySandboxBridgeToken(req)) {
          accountId = (
            headers["x-openagents-account-id"] ??
            url.searchParams.get("accountId") ??
            ""
          ).trim()
          if (accountId.length === 0) {
            return yield* jsonResp(
              { error: "accountId is required for bridge-authenticated /mcp/up/:plugin" },
              400
            )
          }
        } else {
          const principal = yield* authenticate(req)
          accountId = principal.accountId
        }
        const params = yield* HttpRouter.params
        const pluginId = (params["plugin"] ?? "").trim()
        if (pluginId.length === 0) {
          return yield* jsonResp({ error: "Invalid plugin identifier" }, 400)
        }
        const projectId =
          (
            headers["x-openagents-project-id"] ??
            url.searchParams.get("projectId") ??
            "default"
          ).trim() || "default"
        const turnId = (
          headers["x-openagents-turn-id"] ??
          url.searchParams.get("turnId") ??
          ""
        ).trim()
        const rawBody =
          method === "POST" ? yield* req.text.pipe(Effect.orElseSucceed(() => "")) : undefined
        const relayed = yield* gateway.relayPluginUpstream({
          accountId,
          projectId,
          pluginId,
          method,
          ...(rawBody !== undefined ? { rawBody } : {}),
          headers,
          publicOrigin: resolveRequestOrigin(headers),
          ...(turnId.length > 0 ? { turnId } : {})
        })
        return HttpServerResponse.text(relayed.body, {
          status: relayed.status,
          headers: relayed.headers
        })
      }).pipe(Effect.catch(mapGatewayRouteError))

    return [
      HttpRouter.route("GET", "/api/projects/:id/mcp/connectors", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (projectId.length === 0) return yield* jsonResp({ error: "Invalid project id" }, 400)
          const rawConnectors = yield* vault.listConnectors(principal.accountId, projectId)
          const healthList = yield* gateway.listProjectConnectorHealth(principal.accountId, projectId)
          const healthById = new Map(healthList.map((h) => [h.connectorId, h]))
          const connectors = rawConnectors.map((c) => ({
            ...c,
            health: healthById.get(c.id)
          }))
          return yield* jsonResp({ connectors }, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("GET", "/api/projects/:id/mcp/connectors/:connectorId/health", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const connectorId = (params["connectorId"] ?? "").trim()
          if (projectId.length === 0 || connectorId.length === 0) {
            return yield* jsonResp({ error: "Invalid project or connector id" }, 400)
          }
          const health = yield* gateway.getConnectorHealth(principal.accountId, projectId, connectorId)
          return yield* jsonResp({ health }, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/projects/:id/mcp/connectors/:connectorId/probe", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const connectorId = (params["connectorId"] ?? "").trim()
          if (projectId.length === 0 || connectorId.length === 0) {
            return yield* jsonResp({ error: "Invalid project or connector id" }, 400)
          }
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const health = yield* gateway.probeConnectorHealth({
            accountId: principal.accountId,
            projectId,
            connectorId,
            publicOrigin
          })
          return yield* jsonResp({ health }, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/projects/:id/mcp/connectors", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (projectId.length === 0) return yield* jsonResp({ error: "Invalid project id" }, 400)
          const body = yield* decodeBody(UpsertConnectorBodySchema, req)
          const connector = yield* vault.upsertConnector(principal.accountId, projectId, body)
          return yield* jsonResp({ connector }, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("DELETE", "/api/projects/:id/mcp/connectors/:connectorId", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const connectorId = (params["connectorId"] ?? "").trim()
          if (projectId.length === 0 || connectorId.length === 0) {
            return yield* jsonResp({ error: "Invalid project or connector id" }, 400)
          }
          const deleted = yield* vault.deleteConnector(principal.accountId, projectId, connectorId)
          return yield* jsonResp({ ok: deleted, connectorId }, deleted ? 200 : 404)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/projects/:id/mcp/connectors/:connectorId/account", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const connectorId = (params["connectorId"] ?? "").trim()
          if (projectId.length === 0 || connectorId.length === 0) {
            return yield* jsonResp({ error: "Invalid project or connector id" }, 400)
          }
          const body = yield* decodeBody(SwitchConnectorAccountBodySchema, req)
          const switched = yield* gateway.switchConnectorAccountProfile({
            accountId: principal.accountId,
            projectId,
            connectorId,
            profileId: body.profileId,
            secretValue: body.secretValue,
            headerName: body.headerName
          })
          return yield* jsonResp({ ok: true, ...switched }, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/projects/:id/mcp/connectors/:connectorId/oauth/start", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const connectorId = (params["connectorId"] ?? "").trim()
          const connector = yield* vault.getConnector(principal.accountId, projectId, connectorId)
          if (!connector) {
            return yield* jsonResp({ error: `Connector '${connectorId}' not found` }, 404)
          }
          const body = yield* decodeBody(StartOAuthBodySchema, req).pipe(
            Effect.orElseSucceed(() => ({} as typeof StartOAuthBodySchema.Type))
          )
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const started = yield* oauth.startAuthorization({
            accountId: principal.accountId,
            projectId,
            connectorId,
            resourceUrl: connector.url,
            publicOrigin,
            wwwAuthenticate: body.wwwAuthenticate,
            preconfiguredClientId: connector.clientId,
            extraScopes: body.scopes ?? connector.scopes,
            returnTo: sanitizeReturnTo(body.returnTo, `/projects/${projectId}`)
          })
          return yield* jsonResp(started, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("GET", "/api/mcp/oauth/callback", (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const oauthErr = url.searchParams.get("error")?.trim()
          if (oauthErr) {
            const desc = url.searchParams.get("error_description")?.trim() || oauthErr
            return yield* jsonResp({ error: oauthErr, error_description: desc }, 400)
          }
          const state = (url.searchParams.get("state") ?? "").trim()
          const code = (url.searchParams.get("code") ?? "").trim()
          const issParam = url.searchParams.get("iss")?.trim() || undefined
          if (state.length === 0 || code.length === 0) {
            return yield* jsonResp({ error: "Missing OAuth 'state' or 'code' parameter" }, 400)
          }
          const completed = yield* oauth.completeAuthorization({
            state,
            code,
            iss: issParam
          })
          const accept = (req.headers["accept"] ?? "").toLowerCase()
          if (accept.includes("application/json")) {
            return yield* jsonResp({ ok: true, ...completed }, 200)
          }
          const target = sanitizeReturnTo(completed.returnTo, `/projects/${completed.projectId}`)
          const sep = target.includes("?") ? "&" : "?"
          return HttpServerResponse.empty({
            status: 302,
            headers: {
              location: `${target}${sep}mcp_connected=${encodeURIComponent(completed.connectorId)}`,
              "cache-control": "no-store"
            }
          })
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/mcp/oauth/complete-url", (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const body = yield* decodeBody(CompleteOAuthUrlBodySchema, req)
          const rawInput = body.callbackUrl.trim()
          if (rawInput.length === 0) {
            return yield* jsonResp({ error: "Callback URL is required" }, 400)
          }
          const normalized =
            /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawInput) ? rawInput : `http://${rawInput}`
          let parsed: URL
          try {
            parsed = new URL(normalized)
          } catch {
            return yield* jsonResp({ error: "Invalid callback URL" }, 400)
          }
          const oauthErr = parsed.searchParams.get("error")?.trim()
          if (oauthErr) {
            const desc = parsed.searchParams.get("error_description")?.trim() || oauthErr
            return yield* jsonResp({ error: oauthErr, error_description: desc }, 400)
          }
          const state = (parsed.searchParams.get("state") ?? "").trim()
          const code = (parsed.searchParams.get("code") ?? "").trim()
          const issParam = parsed.searchParams.get("iss")?.trim() || undefined
          if (state.length === 0 || code.length === 0) {
            return yield* jsonResp({ error: "Callback URL is missing 'state' or 'code'" }, 400)
          }
          const completed = yield* oauth.completeAuthorization({
            state,
            code,
            iss: issParam
          })
          return yield* jsonResp({ ok: true, ...completed }, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("GET", "/api/projects/:id/mcp/resource", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const url = new URL(req.url, "http://localhost")
          const connectorId = (url.searchParams.get("connectorId") ?? "").trim()
          const uri = (url.searchParams.get("uri") ?? "").trim()
          if (projectId.length === 0 || uri.length === 0) {
            return yield* jsonResp({ error: "projectId and uri are required" }, 400)
          }
          if (!uri.startsWith("ui://")) {
            return yield* jsonResp({ error: "Only ui:// MCP app resource URIs are supported" }, 400)
          }
          const builtInHtml = resolveBuiltInMcpAppHtml(uri)
          if (builtInHtml !== null) {
            return yield* jsonResp(
              {
                uri,
                mimeType: "text/html;profile=mcp-app",
                html: builtInHtml,
                contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: builtInHtml }]
              },
              200
            )
          }
          if (connectorId.length === 0) {
            return yield* jsonResp({ error: "connectorId is required for external MCP app resources" }, 400)
          }
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const res = yield* gateway.readConnectorResource({
            accountId: principal.accountId,
            projectId,
            connectorId,
            uri,
            publicOrigin
          })
          if (res.status === "auth_required") {
            return yield* jsonResp(res, 401)
          }
          const htmlItem = res.contents.find(
            (c) =>
              "text" in c &&
              typeof c.text === "string" &&
              (c.mimeType?.includes("html") || c.text.trimStart().startsWith("<"))
          )
          const firstText = res.contents.find((c) => "text" in c && typeof c.text === "string")
          const html =
            htmlItem && "text" in htmlItem
              ? htmlItem.text
              : firstText && "text" in firstText
                ? firstText.text
                : null
          const mimeType =
            (htmlItem?.mimeType ?? firstText?.mimeType) ?? "text/html;profile=mcp-app"
          return yield* jsonResp({ uri, mimeType, html, contents: res.contents }, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("GET", "/api/projects/:id/mcp/tools", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const url = new URL(req.url, "http://localhost")
          const query = url.searchParams.get("q") ?? undefined
          const connectorId = url.searchParams.get("connectorId")?.trim() || undefined
          const bypassCache = url.searchParams.get("refresh") === "1"
          const callerRole = yield* resolveCallerRole(
            principal.accountId,
            projectId,
            url.searchParams.get("callerRole")?.trim() || undefined
          )
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const res = yield* gateway.listProjectTools({
            accountId: principal.accountId,
            projectId,
            publicOrigin,
            connectorId,
            query,
            bypassCache,
            ...(callerRole ? { callerRole } : {})
          })
          return yield* jsonResp(res, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("GET", "/api/projects/:id/mcp/skills", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const url = new URL(req.url, "http://localhost")
          const connectorId = url.searchParams.get("connectorId")?.trim() || undefined
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const res = yield* gateway.listProjectSkills({
            accountId: principal.accountId,
            projectId,
            publicOrigin,
            connectorId
          })
          return yield* jsonResp(res, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/projects/:id/mcp/call", (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          const body = yield* decodeBody(CallToolBodySchema, req)
          const target = splitQualifiedTool(body.connectorId, body.toolName, body.qualifiedName)
          if (!target) {
            return yield* jsonResp(
              { error: "Provide connectorId + toolName or qualifiedName ('connectorId__toolName')" },
              400
            )
          }
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const outcome = yield* executeMcpToolCall({
            req,
            accountId: principal.accountId,
            projectId,
            connectorId: target.connectorId,
            toolName: target.toolName,
            body,
            publicOrigin
          })
          const status =
            outcome.status === "auth_required"
              ? 401
              : outcome.status === "input_required"
                ? 202
                : 200
          return yield* jsonResp(outcome, status)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      // ---- Secret-isolated Cloud Sandbox Bridge internal MCP proxy endpoints ----
      HttpRouter.route("POST", "/api/internal/mcp/tools", (req) =>
        Effect.gen(function*() {
          const body = yield* decodeBody(InternalToolsBodySchema, req)
          let accountId = ""
          if (verifySandboxBridgeToken(req)) {
            accountId = (body.accountId ?? "").trim()
            if (accountId.length === 0) {
              return yield* jsonResp({ error: "accountId is required for bridge-authenticated MCP tools" }, 400)
            }
          } else {
            const principal = yield* authenticate(req)
            accountId = principal.accountId
          }
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const callerRole = yield* resolveCallerRole(accountId, body.projectId, body.callerRole)
          const res = yield* gateway.listProjectTools({
            accountId,
            projectId: body.projectId,
            publicOrigin,
            connectorId: body.connectorId,
            query: body.query,
            bypassCache: body.bypassCache,
            ...(callerRole ? { callerRole } : {})
          })
          return yield* jsonResp(res, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/internal/mcp/skills", (req) =>
        Effect.gen(function*() {
          const body = yield* decodeBody(InternalSkillsBodySchema, req)
          let accountId = ""
          if (verifySandboxBridgeToken(req)) {
            accountId = (body.accountId ?? "").trim()
            if (accountId.length === 0) {
              return yield* jsonResp({ error: "accountId is required for bridge-authenticated MCP skills" }, 400)
            }
          } else {
            const principal = yield* authenticate(req)
            accountId = principal.accountId
          }
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          if (body.connectorId && body.skillUri) {
            const readRes = yield* gateway.readConnectorSkill({
              accountId,
              projectId: body.projectId,
              connectorId: body.connectorId,
              skillUri: body.skillUri,
              fileUri: body.fileUri,
              publicOrigin
            })
            return yield* jsonResp(readRes, readRes.status === "auth_required" ? 401 : 200)
          }
          const listRes = yield* gateway.listProjectSkills({
            accountId,
            projectId: body.projectId,
            publicOrigin,
            connectorId: body.connectorId
          })
          return yield* jsonResp(listRes, 200)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/api/internal/mcp/call", (req) =>
        Effect.gen(function*() {
          const body = yield* decodeBody(CallToolBodySchema, req)
          let accountId = ""
          if (verifySandboxBridgeToken(req)) {
            accountId = (body.accountId ?? "").trim()
            if (accountId.length === 0) {
              return yield* jsonResp({ error: "accountId is required for bridge-authenticated MCP call" }, 400)
            }
          } else {
            const principal = yield* authenticate(req)
            accountId = principal.accountId
          }
          const projectId = (body.projectId ?? "").trim()
          if (projectId.length === 0) {
            return yield* jsonResp({ error: "projectId is required" }, 400)
          }
          const target = splitQualifiedTool(body.connectorId, body.toolName, body.qualifiedName)
          if (!target) {
            return yield* jsonResp(
              { error: "Provide connectorId + toolName or qualifiedName ('connectorId__toolName')" },
              400
            )
          }
          const publicOrigin = resolveRequestOrigin(toLowercaseHeaders(req))
          const outcome = yield* executeMcpToolCall({
            req,
            accountId,
            projectId,
            connectorId: target.connectorId,
            toolName: target.toolName,
            body,
            publicOrigin
          })
          const status =
            outcome.status === "auth_required"
              ? 401
              : outcome.status === "input_required"
                ? 202
                : 200
          return yield* jsonResp(outcome, status)
        }).pipe(Effect.catch(mapGatewayRouteError))
      ),

      HttpRouter.route("POST", "/mcp/up/:plugin", (req) => handlePluginUpstreamRelay(req, "POST")),
      HttpRouter.route("GET", "/mcp/up/:plugin", (req) => handlePluginUpstreamRelay(req, "GET")),
      HttpRouter.route("DELETE", "/mcp/up/:plugin", (req) => handlePluginUpstreamRelay(req, "DELETE"))
    ]
  })
)
