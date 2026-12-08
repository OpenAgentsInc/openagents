import { timingSafeEqual } from "node:crypto"
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { ActionScopeKindSchema } from "@openagentsinc/shared/action-catalog.ts"
import { ActionInvokeError, ActionInvokeService } from "../ActionInvokeService.ts"
import { Auth } from "../Auth.ts"
import { AutonomousSubstrateService } from "../AutonomousSubstrateService.ts"
import { decodeJsonBody, jsonResponse, mapAnyError } from "../http/apiRouteHelpers.ts"
import { WorkspaceWebsiteService } from "../WorkspaceWebsiteService.ts"
import { resolveActionCallerFromRequest } from "./actionInvokeRoutes.ts"
import { AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS, declareRoute } from "./routeAuth.ts"

const EgressProxyRequestBodySchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  scope: Schema.optional(ActionScopeKindSchema),
  scope_id: Schema.optional(Schema.String),
  url: Schema.String,
  method: Schema.optional(Schema.String),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  body: Schema.optional(Schema.String)
})

const verifyInternalSandboxToken = (req: HttpServerRequest.HttpServerRequest): boolean => {
  const expected = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (expected.length === 0) return false
  const raw = req.headers["x-oa-sandbox-token"]
  const candidate = typeof raw === "string" ? raw.trim() : ""
  if (candidate.length === 0) return false
  const a = Buffer.from(candidate, "utf8")
  const b = Buffer.from(expected, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

const sendEgressError = (err: unknown) => {
  if (err instanceof ActionInvokeError) {
    return jsonResponse(err.toEnvelope(), err.status, { "cache-control": "no-store" })
  }
  return mapAnyError(err)
}

export const AutonomousSubstrateRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const actionInvoke = yield* ActionInvokeService
    const substrate = yield* AutonomousSubstrateService
    const websiteOpt = yield* Effect.serviceOption(WorkspaceWebsiteService)

    const handleWebsiteGet = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        if (websiteOpt._tag === "None") {
          return yield* jsonResponse({ error: "Website service unavailable" }, 503, {
            "cache-control": "no-store"
          })
        }
        const params = yield* HttpRouter.params
        const siteSlug = (params["siteSlug"] ?? "").trim()
        const urlObj = new URL(req.url, "http://localhost")
        const prefix = `/sites/${encodeURIComponent(siteSlug)}`
        const rawPathname = decodeURIComponent(urlObj.pathname)
        const subpath = rawPathname.startsWith(`/sites/${siteSlug}`)
          ? rawPathname.slice(`/sites/${siteSlug}`.length) || "/"
          : rawPathname.startsWith(prefix)
            ? rawPathname.slice(prefix.length) || "/"
            : "/"
        const query: Record<string, string> = {}
        urlObj.searchParams.forEach((v, k) => {
          query[k] = v
        })
        const caller = yield* resolveActionCallerFromRequest(req, auth, actionInvoke).pipe(
          Effect.catch(() => Effect.succeed(null))
        )
        const headers: Record<string, string | undefined> = {}
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") headers[k.toLowerCase()] = v
        }
        const served = yield* websiteOpt.value.serveWebsiteRequest({
          siteSlug,
          subpath,
          method: req.method,
          query,
          headers,
          caller
        })
        return HttpServerResponse.uint8Array(served.body, {
          status: served.status,
          contentType: served.contentType,
          headers: served.headers
        })
      })

    return [
      declareRoute(AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS.egressProxy, (req) =>
        Effect.gen(function*() {
          const caller = yield* resolveActionCallerFromRequest(req, auth, actionInvoke)
          const body = yield* decodeJsonBody(EgressProxyRequestBodySchema, req)
          const scope = caller.pinnedScope?.scope ?? body.scope ?? "account"
          const scopeId = caller.pinnedScope?.scopeId ?? body.scope_id ?? caller.accountId
          const out = yield* substrate.executeEgressProxyRequest({
            accountId: caller.accountId,
            scope,
            scopeId,
            url: body.url,
            method: body.method,
            headers: body.headers,
            body: body.body
          })
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(sendEgressError))
      ),

      declareRoute(AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS.internalSandboxEgressProxy, (req) =>
        Effect.gen(function*() {
          if (!verifyInternalSandboxToken(req)) {
            return yield* jsonResponse(
              { error: "Unauthorized internal sandbox bridge request" },
              401,
              { "cache-control": "no-store" }
            )
          }
          const body = yield* decodeJsonBody(EgressProxyRequestBodySchema, req)
          const accountId = (body.accountId ?? "").trim()
          if (accountId.length === 0) {
            return yield* jsonResponse(
              { error: "accountId is required for sandbox egress proxy" },
              400,
              { "cache-control": "no-store" }
            )
          }
          const scope = body.scope ?? "project"
          const scopeId = body.scope_id?.trim() || accountId
          const out = yield* substrate.executeEgressProxyRequest({
            accountId,
            scope,
            scopeId,
            url: body.url,
            method: body.method,
            headers: body.headers,
            body: body.body
          })
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(sendEgressError))
      ),

      declareRoute(AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS.serveWorkspaceWebsiteRoot, handleWebsiteGet),
      declareRoute(AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS.serveWorkspaceWebsiteSubpath, handleWebsiteGet)
    ]
  })
)
