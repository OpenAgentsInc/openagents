import { timingSafeEqual } from "node:crypto"
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { ActionScopeKindSchema } from "@openagentsinc/shared/action-catalog.ts"
import { ActionInvokeError, ActionInvokeService } from "../ActionInvokeService.ts"
import { Auth } from "../Auth.ts"
import { AutonomousSubstrateService } from "../AutonomousSubstrateService.ts"
import { decodeJsonBody, jsonResponse, mapAnyError } from "../http/apiRouteHelpers.ts"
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
      )
    ]
  })
)
