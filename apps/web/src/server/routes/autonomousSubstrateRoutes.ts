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
      declareRoute(AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS.serveWorkspaceWebsiteSubpath, handleWebsiteGet),

      declareRoute(AUTONOMOUS_SUBSTRATE_ROUTE_AUTH_SPECS.projectSubstrateOverview, (req) =>
        Effect.gen(function*() {
          const caller = yield* resolveActionCallerFromRequest(req, auth, actionInvoke)
          const params = yield* HttpRouter.params
          const projectId = (params["projectId"] ?? "").trim()
          if (projectId.length === 0) {
            return yield* jsonResponse({ error: "projectId is required" }, 400, {
              "cache-control": "no-store"
            })
          }

          const callSafe = (action: string, input: Record<string, unknown> = {}) =>
            actionInvoke
              .invoke({
                caller,
                request: {
                  action,
                  scope: "project",
                  scope_id: projectId,
                  input,
                  options: { version: 1 }
                }
              })
              .pipe(
                Effect.map((env) => (env.result ?? {}) as Record<string, any>),
                Effect.catch((err) =>
                  err.status === 401 || err.status === 403
                    ? Effect.fail(err)
                    : Effect.succeed({} as Record<string, any>)
                )
              )

          const [
            schedRes,
            fnRes,
            wfRes,
            dbRes,
            machRes,
            siteRes,
            tagRes,
            billRes,
            telemRes
          ] = yield* Effect.all([
            callSafe("openagents.schedule.list"),
            callSafe("openagents.function.list"),
            callSafe("openagents.workflow.list_runs"),
            callSafe("openagents.database.list"),
            callSafe("openagents.machine.list"),
            callSafe("openagents.website.list"),
            callSafe("openagents.tag.list"),
            callSafe("openagents.billing.summarize_tag_usage"),
            callSafe("openagents.telemetry.query_aggregate")
          ])

          const tagSpends = Array.isArray(billRes["tags"]) ? billRes["tags"] : []
          const totalSpendUsdMicros =
            typeof billRes["total_month_spend_usd_micros"] === "number"
              ? billRes["total_month_spend_usd_micros"]
              : tagSpends.reduce(
                  (acc: number, row: any) =>
                    acc + (typeof row?.month_spend_usd_micros === "number" ? row.month_spend_usd_micros : 0),
                  0
                )

          return yield* jsonResponse(
            {
              project_id: projectId,
              schedules: Array.isArray(schedRes["schedules"]) ? schedRes["schedules"] : [],
              functions: Array.isArray(fnRes["functions"]) ? fnRes["functions"] : [],
              workflow_runs: Array.isArray(wfRes["runs"]) ? wfRes["runs"] : [],
              databases: Array.isArray(dbRes["databases"]) ? dbRes["databases"] : [],
              machines: Array.isArray(machRes["machines"]) ? machRes["machines"] : [],
              websites: Array.isArray(siteRes["websites"]) ? siteRes["websites"] : [],
              tags: Array.isArray(tagRes["tags"]) ? tagRes["tags"] : [],
              billing: {
                total_month_spend_usd_micros: totalSpendUsdMicros,
                tags: tagSpends
              },
              telemetry: {
                total_count:
                  typeof telemRes["total_count"] === "number" ? telemRes["total_count"] : 0,
                p50_ms: typeof telemRes["p50_ms"] === "number" ? telemRes["p50_ms"] : 0,
                p95_ms: typeof telemRes["p95_ms"] === "number" ? telemRes["p95_ms"] : 0,
                rate_5xx_bps:
                  typeof telemRes["rate_5xx_bps"] === "number" ? telemRes["rate_5xx_bps"] : 0
              }
            },
            200,
            { "cache-control": "no-store" }
          )
        }).pipe(Effect.catch(sendEgressError))
      )
    ]
  })
)
