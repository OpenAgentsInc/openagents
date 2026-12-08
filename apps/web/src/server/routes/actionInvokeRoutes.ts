import { Effect } from "effect"
import { HttpRouter, HttpServerResponse, type HttpServerRequest } from "effect/http"
import {
  ActionInvokeRequestSchema,
  type ActionQueryOptions,
  type ActionScopeKind
} from "@openagentsinc/shared/action-catalog.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  callerFromAuthPrincipal,
  makeActionRequestId
} from "../ActionInvokeService.ts"
import { Auth, type AuthError } from "../Auth.ts"
import { decodeJsonBody, jsonResponse, mapAnyError } from "../http/apiRouteHelpers.ts"
import { normalizeV1AuthHeaders } from "./proContextRoutes.ts"
import { ACTION_INVOKE_ROUTE_AUTH_SPECS, declareRoute } from "./routeAuth.ts"

const extractBearerToken = (headers: Readonly<Record<string, string | undefined>>): string | null => {
  const raw = headers["authorization"] ?? headers["Authorization"]
  if (typeof raw !== "string") return null
  const m = /^Bearer\s+(.+)$/i.exec(raw.trim())
  return m?.[1]?.trim() ?? null
}

const resolveRequestOriginSimple = (req: HttpServerRequest.HttpServerRequest): string => {
  const proto = req.headers["x-forwarded-proto"] ?? "http"
  const host = req.headers["x-forwarded-host"] ?? req.headers["host"] ?? "localhost"
  return `${proto}://${host}`
}

export const resolveActionCallerFromRequest = (
  req: HttpServerRequest.HttpServerRequest,
  auth: Context.Service.Shape<typeof Auth>,
  actionInvoke: Context.Service.Shape<typeof ActionInvokeService>
): Effect.Effect<ActionCallerContext, ActionInvokeError | AuthError> =>
  Effect.gen(function*() {
    const normalizedHeaders = normalizeV1AuthHeaders(req.headers)
    const origin = resolveRequestOriginSimple(req)
    const bearer = extractBearerToken(normalizedHeaders)
    if (bearer && bearer.startsWith("oa_collab1.")) {
      const collabCaller = yield* actionInvoke.resolveBearerCaller(bearer, origin)
      if (!collabCaller) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 401,
            code: "unauthenticated",
            message: "Invalid, expired, or revoked collaborator/service-account credential.",
            outcome: "not_started"
          })
        )
      }
      return collabCaller
    }
    const principal = yield* auth.resolveHeaders(normalizedHeaders, req.method)
    return callerFromAuthPrincipal(principal, origin)
  })

import type { Context } from "effect"

const sendActionError = (err: unknown) => {
  if (err instanceof ActionInvokeError) {
    return jsonResponse(err.toEnvelope(), err.status, { "cache-control": "no-store" })
  }
  if (
    err &&
    typeof err === "object" &&
    "_tag" in err &&
    (err as { _tag: string })._tag === "AuthError"
  ) {
    const authErr = err as { status?: number; message?: string }
    const wrapped = new ActionInvokeError({
      status: authErr.status ?? 401,
      code: "unauthenticated",
      message: authErr.message ?? "Authentication required.",
      outcome: "not_started"
    })
    return jsonResponse(wrapped.toEnvelope(), wrapped.status, { "cache-control": "no-store" })
  }
  if (
    err &&
    typeof err === "object" &&
    "status" in err &&
    typeof (err as { status: unknown }).status === "number" &&
    "message" in err
  ) {
    const httpErr = err as { status: number; message: string }
    const wrapped = new ActionInvokeError({
      status: httpErr.status,
      code: httpErr.status === 400 ? "invalid_input" : "request_failed",
      message: httpErr.message,
      outcome: "not_started"
    })
    return jsonResponse(wrapped.toEnvelope(makeActionRequestId()), wrapped.status, {
      "cache-control": "no-store"
    })
  }
  return mapAnyError(err)
}

const matchesIfNoneMatch = (headerVal: string | undefined, etag: string): boolean => {
  if (!headerVal) return false
  const trimmed = headerVal.trim()
  if (trimmed === "*") return true
  return trimmed
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .some((candidate) => candidate === etag)
}

export const ActionInvokeRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const actionInvoke = yield* ActionInvokeService

    return [
      declareRoute(ACTION_INVOKE_ROUTE_AUTH_SPECS.invokePost, (req) =>
        Effect.gen(function*() {
          const caller = yield* resolveActionCallerFromRequest(req, auth, actionInvoke)
          const body = yield* decodeJsonBody(ActionInvokeRequestSchema, req)
          const workspaceHeader = req.headers["oa-workspace-id"] ?? req.headers["x-oa-scope-id"]
          const scopeHeader = req.headers["x-oa-scope"]
          const parsedHeaderScope: ActionScopeKind | undefined =
            scopeHeader === "account" || scopeHeader === "team" || scopeHeader === "project"
              ? scopeHeader
              : undefined
          const mergedReq = {
            ...body,
            ...(body.scope === undefined && parsedHeaderScope !== undefined
              ? { scope: parsedHeaderScope }
              : {}),
            ...(body.scope_id === undefined &&
            typeof workspaceHeader === "string" &&
            workspaceHeader.trim().length > 0
              ? { scope_id: workspaceHeader.trim() }
              : {})
          }
          const envelope = yield* actionInvoke.invoke({ caller, request: mergedReq })
          return yield* jsonResponse(envelope, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(sendActionError))
      ),

      declareRoute(ACTION_INVOKE_ROUTE_AUTH_SPECS.invokeGet, (req) =>
        Effect.gen(function*() {
          const caller = yield* resolveActionCallerFromRequest(req, auth, actionInvoke)
          const params = yield* HttpRouter.params
          const rawScope = params["scope"] ?? "account"
          const scope: ActionScopeKind =
            rawScope === "team" || rawScope === "project" || rawScope === "account"
              ? rawScope
              : "account"
          const scopeId = (params["scopeId"] ?? caller.accountId).trim()
          const rawVer = (params["version"] ?? "1").replace(/^v/i, "")
          const version = Number.parseInt(rawVer, 10)
          const action = (params["action"] ?? "").trim()
          const rawUrlBytes = Buffer.byteLength(req.url, "utf8")

          const parsedUrl = new URL(req.url, "http://localhost")
          let input: Record<string, unknown> = {}
          const rawInputJson = parsedUrl.searchParams.get("input")
          if (rawInputJson !== null && rawInputJson.trim().length > 0) {
            try {
              const decoded = JSON.parse(rawInputJson)
              if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
                throw new Error("input must be a JSON object")
              }
              input = decoded as Record<string, unknown>
            } catch {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 400,
                  code: "invalid_input",
                  message: "Query parameter 'input' must be a valid JSON object.",
                  outcome: "not_started"
                })
              )
            }
          }

          let query: ActionQueryOptions | undefined
          const rawQueryJson = parsedUrl.searchParams.get("query")
          if (rawQueryJson !== null && rawQueryJson.trim().length > 0) {
            try {
              const decoded = JSON.parse(rawQueryJson)
              if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
                throw new Error("query must be a JSON object")
              }
              query = decoded as ActionQueryOptions
            } catch {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 400,
                  code: "invalid_input",
                  message: "Query parameter 'query' must be a valid JSON object.",
                  outcome: "not_started"
                })
              )
            }
          }

          const { envelope, etag } = yield* actionInvoke.invokeGet({
            caller,
            scope,
            scopeId,
            version: Number.isNaN(version) ? -1 : version,
            action,
            rawUrlByteLength: rawUrlBytes,
            input,
            ...(query !== undefined ? { query } : {})
          })

          const ifNoneMatch = req.headers["if-none-match"]
          const cacheHeaders = {
            etag,
            "cache-control": "private, max-age=0, must-revalidate",
            vary: "Authorization"
          }
          if (matchesIfNoneMatch(ifNoneMatch, etag)) {
            return HttpServerResponse.empty({
              status: 304,
              headers: cacheHeaders
            })
          }
          return yield* jsonResponse(envelope, 200, cacheHeaders)
        }).pipe(Effect.catch(sendActionError))
      ),

      declareRoute(ACTION_INVOKE_ROUTE_AUTH_SPECS.exportCatalog, (req) =>
        Effect.gen(function*() {
          const caller = yield* resolveActionCallerFromRequest(req, auth, actionInvoke)
          const parsedUrl = new URL(req.url, "http://localhost")
          const rawMode = (parsedUrl.searchParams.get("catalog") ?? "scoped").trim().toLowerCase()
          const catalogMode: "scoped" | "all" = rawMode === "all" ? "all" : "scoped"
          const rawScope = parsedUrl.searchParams.get("scope")
          const scope: ActionScopeKind | undefined =
            rawScope === "account" || rawScope === "team" || rawScope === "project"
              ? rawScope
              : undefined
          const scopeId = parsedUrl.searchParams.get("scope_id")?.trim() || undefined
          const namespace = parsedUrl.searchParams.get("namespace")?.trim() || undefined
          const exported = yield* actionInvoke.exportCatalog({
            caller,
            catalogMode,
            scope,
            scopeId,
            namespace
          })
          return yield* jsonResponse(exported, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(sendActionError))
      )
    ]
  })
)
