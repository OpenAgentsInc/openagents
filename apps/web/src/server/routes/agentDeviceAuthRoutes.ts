// Firm reason: 1 (Zero-install RFC 8628-compatible browser-approved agent device authorization and scoped token management HTTP routes #14514).
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { ConversationAccessSchema } from "@openagentsinc/shared/conversation-access.ts"
import {
  AgentDeviceAuthError,
  AgentDeviceAuthService
} from "../AgentDeviceAuthService.ts"
import { Auth, resolvePrincipalSessionId } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  resolveRequestOrigin
} from "../http/apiRouteHelpers.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS,
  declareRoute,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

const StartDeviceAuthBodySchema = Schema.Struct({
  client_name: Schema.optional(Schema.String),
  clientName: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  team_id: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  default_access: Schema.optional(ConversationAccessSchema),
  defaultAccess: Schema.optional(ConversationAccessSchema)
})

const PollDeviceAuthBodySchema = Schema.Struct({
  device_code: Schema.optional(Schema.String),
  deviceCode: Schema.optional(Schema.String),
  grant_type: Schema.optional(Schema.String)
})

const ApproveDeviceAuthBodySchema = Schema.Struct({
  user_code: Schema.optional(Schema.String),
  userCode: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.NullOr(Schema.String)),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.optional(Schema.NullOr(Schema.String)),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  default_access: Schema.optional(ConversationAccessSchema),
  defaultAccess: Schema.optional(ConversationAccessSchema),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  ttl_seconds: Schema.optional(Schema.Number),
  ttlSeconds: Schema.optional(Schema.Number)
})

const DenyDeviceAuthBodySchema = Schema.Struct({
  user_code: Schema.optional(Schema.String),
  userCode: Schema.optional(Schema.String)
})

const IssueAgentTokenBodySchema = Schema.Struct({
  client_name: Schema.optional(Schema.String),
  clientName: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.NullOr(Schema.String)),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  project_id: Schema.optional(Schema.NullOr(Schema.String)),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  default_access: Schema.optional(ConversationAccessSchema),
  defaultAccess: Schema.optional(ConversationAccessSchema),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  ttl_seconds: Schema.optional(Schema.Number),
  ttlSeconds: Schema.optional(Schema.Number)
})

const DEVICE_CORS_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "Content-Type, Accept, Authorization"
}

const corsPreflightResponse = Effect.succeed(
  HttpServerResponse.empty({
    status: 204,
    headers: {
      allow: "POST, OPTIONS",
      ...DEVICE_CORS_HEADERS
    }
  })
)

const parseScopeList = (
  scopeStr?: string | undefined,
  scopesArr?: ReadonlyArray<string> | undefined
): ReadonlyArray<string> | undefined => {
  if (scopesArr && scopesArr.length > 0) return scopesArr
  if (typeof scopeStr === "string" && scopeStr.trim().length > 0) {
    return scopeStr
      .trim()
      .split(/[\s,]+/)
      .filter((s) => s.length > 0)
  }
  return undefined
}

const parseFlexibleRecord = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, AgentDeviceAuthError> =>
  Effect.gen(function*() {
    const raw = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
    const trimmed = raw.trim()
    if (trimmed.length === 0) return {}
    const ct = (req.headers["content-type"] ?? "").toLowerCase()
    if (ct.includes("application/x-www-form-urlencoded") || (!trimmed.startsWith("{") && trimmed.includes("="))) {
      const params = new URLSearchParams(trimmed)
      const rec: Record<string, unknown> = {}
      for (const [k, v] of params.entries()) {
        rec[k] = v
      }
      return rec
    }
    return yield* Effect.try({
      try: () => {
        const parsed: unknown = JSON.parse(trimmed)
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("Expected JSON object")
        }
        return parsed as Record<string, unknown>
      },
      catch: () => new AgentDeviceAuthError("Request body must be valid JSON or form-urlencoded.", 400, "invalid_request")
    })
  })

export const AGENT_DEVICE_AUTH_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS
)

export const AgentDeviceAuthRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const syncTokens = yield* SyncTokenService
    const teamProjectStore = yield* TeamProjectStore
    const deviceAuth = yield* AgentDeviceAuthService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, req.originalUrl || req.url).pipe(
        Effect.flatMap((principal) => {
          const sid = resolvePrincipalSessionId(principal)
          if (principal.authMethod !== "dev_local" && syncTokens.isSessionRevoked(sid)) {
            return Effect.fail(new AgentDeviceAuthError("Session has been revoked", 401, "unauthorized"))
          }
          return Effect.succeed(principal)
        })
      )

    return [
      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.startOptions, () => corsPreflightResponse),
      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.pollOptions, () => corsPreflightResponse),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.start, (req) =>
        Effect.gen(function*() {
          const origin = resolveRequestOrigin(req)
          const rawObj = yield* parseFlexibleRecord(req)
          const parsed = yield* Schema.decodeUnknownEffect(StartDeviceAuthBodySchema)(rawObj).pipe(
            Effect.mapError(
              () => new AgentDeviceAuthError("Invalid device start payload.", 400, "invalid_request")
            )
          )
          const scopes = parseScopeList(parsed.scope, parsed.scopes)
          const started = yield* deviceAuth.startDeviceAuth({
            origin,
            clientName: parsed.clientName ?? parsed.client_name,
            ...(scopes !== undefined ? { requestedScopes: scopes } : {}),
            teamHint: parsed.teamId ?? parsed.team_id,
            projectHint: parsed.projectId ?? parsed.project_id,
            accessHint: parsed.defaultAccess ?? parsed.default_access
          })
          return yield* jsonResponse(
            {
              ...started,
              skill_url: `${origin}/import.md`
            },
            200,
            DEVICE_CORS_HEADERS
          )
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.poll, (req) =>
        Effect.gen(function*() {
          const origin = resolveRequestOrigin(req)
          const rawObj = yield* parseFlexibleRecord(req)
          const parsed = yield* Schema.decodeUnknownEffect(PollDeviceAuthBodySchema)(rawObj).pipe(
            Effect.mapError(
              () => new AgentDeviceAuthError("Invalid device poll payload.", 400, "invalid_request")
            )
          )
          const deviceCode = (parsed.deviceCode ?? parsed.device_code ?? "").trim()
          if (deviceCode.length === 0) {
            return yield* jsonResponse(
              {
                error: "invalid_request",
                error_description: "device_code is required."
              },
              400,
              DEVICE_CORS_HEADERS
            )
          }
          const poll = yield* deviceAuth.pollDeviceAuth(origin, deviceCode)
          if (poll.status === "approved" && poll.tokenResponse) {
            return yield* jsonResponse(poll.tokenResponse, 200, DEVICE_CORS_HEADERS)
          }
          const descriptions: Record<string, string> = {
            authorization_pending:
              "Waiting for the user to open verification_uri_complete and click Approve.",
            slow_down: "Polling too frequently; wait at least interval seconds between polls.",
            access_denied: "The user denied the authorization request or the token was already consumed.",
            expired_token: "The device_code has expired; call /api/auth/device/start to obtain a new code."
          }
          return yield* jsonResponse(
            {
              error: poll.status,
              error_description: descriptions[poll.status] ?? "Authorization pending."
            },
            400,
            DEVICE_CORS_HEADERS
          )
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.lookup, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const code = (url.searchParams.get("code") ?? url.searchParams.get("user_code") ?? "").trim()
          const lookup =
            code.length > 0
              ? yield* deviceAuth.lookupUserCode(code)
              : { found: false, userCode: "" }
          const teamsRes = yield* teamProjectStore
            .listTeams(principal.accountId, principal.email)
            .pipe(Effect.orElseSucceed(() => ({ teams: [], pendingInvitations: [] })))
          const projects = yield* teamProjectStore
            .listProjects(principal.accountId)
            .pipe(Effect.orElseSucceed(() => []))
          return yield* jsonResponse(
            {
              account: {
                accountId: principal.accountId,
                label: principal.label,
                ...(principal.email ? { email: principal.email } : {})
              },
              device: lookup,
              teams: teamsRes.teams.map((t) => ({
                id: t.id,
                slug: t.slug,
                name: t.name,
                role: t.role,
                visibility: t.visibility
              })),
              projects: projects.map((p) => ({
                id: p.id,
                teamId: p.teamId,
                slug: p.slug,
                name: p.name
              }))
            },
            200,
            { "cache-control": "no-store" }
          )
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.approve, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const origin = resolveRequestOrigin(req)
          const body = yield* decodeJsonBody(ApproveDeviceAuthBodySchema, req)
          const userCode = (body.userCode ?? body.user_code ?? "").trim()
          if (userCode.length === 0) {
            return yield* jsonError(400, "userCode is required.")
          }
          const rawTeam = body.teamId !== undefined ? body.teamId : body.team_id
          const rawProj = body.projectId !== undefined ? body.projectId : body.project_id
          const approved = yield* deviceAuth.approveDeviceAuth({
            origin,
            principal,
            userCode,
            ...(typeof rawTeam === "string" && rawTeam.trim().length > 0
              ? { teamId: rawTeam.trim() }
              : {}),
            ...(typeof rawProj === "string" && rawProj.trim().length > 0
              ? { projectId: rawProj.trim() }
              : {}),
            defaultAccess: body.defaultAccess ?? body.default_access,
            ...(body.scopes ? { scopes: body.scopes } : {}),
            ttlSeconds: body.ttlSeconds ?? body.ttl_seconds
          })
          return yield* jsonResponse(approved, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.deny, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(DenyDeviceAuthBodySchema, req)
          const userCode = (body.userCode ?? body.user_code ?? "").trim()
          if (userCode.length === 0) {
            return yield* jsonError(400, "userCode is required.")
          }
          const res = yield* deviceAuth.denyDeviceAuth(principal.accountId, userCode)
          return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.listTokens, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const teamId = (url.searchParams.get("teamId") ?? "").trim() || undefined
          const tokens = yield* deviceAuth.listTokens(principal.accountId, teamId)
          return yield* jsonResponse({ tokens }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.issueToken, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const origin = resolveRequestOrigin(req)
          const body = yield* decodeJsonBody(IssueAgentTokenBodySchema, req)
          const rawTeam = body.teamId !== undefined ? body.teamId : body.team_id
          const rawProj = body.projectId !== undefined ? body.projectId : body.project_id
          const issued = yield* deviceAuth.issueDirectToken({
            origin,
            principal,
            clientName: body.clientName ?? body.client_name,
            ...(typeof rawTeam === "string" && rawTeam.trim().length > 0
              ? { teamId: rawTeam.trim() }
              : {}),
            ...(typeof rawProj === "string" && rawProj.trim().length > 0
              ? { projectId: rawProj.trim() }
              : {}),
            defaultAccess: body.defaultAccess ?? body.default_access,
            ...(body.scopes ? { scopes: body.scopes } : {}),
            ttlSeconds: body.ttlSeconds ?? body.ttl_seconds
          })
          return yield* jsonResponse({ ok: true, ...issued }, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(AGENT_DEVICE_AUTH_ROUTE_AUTH_SPECS.revokeToken, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["sessionId"] ?? "").trim()
          if (sessionId.length === 0) {
            return yield* jsonError(400, "Missing sessionId parameter.")
          }
          const res = yield* deviceAuth.revokeToken(principal.accountId, sessionId)
          return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
)
