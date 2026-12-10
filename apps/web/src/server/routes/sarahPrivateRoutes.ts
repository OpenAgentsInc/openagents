/**
 * Owner-Only Cloud Psionic Sarah Routes (`/api/sarah-private/*`).
 *
 * Strictly locked to the configured owner email allowlist (default: `chris@openagents.com`)
 * verified via WorkOS session auth (`Auth.resolveHeaders`). Unauthenticated and non-owner
 * callers receive `404 Not Found` so the private endpoint is never exposed publicly.
 */
import { Effect, Option, Redacted } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Auth, type AuthPrincipal } from "../Auth.ts"
import { loadHostedSeamsEnvConfigEffect } from "../ServerEnvConfig.ts"
import { declareRoute, SARAH_PRIVATE_ROUTE_AUTH_SPECS } from "./routeAuth.ts"

const NO_STORE_HEADERS = {
  "cache-control": "no-store"
} as const

export function parseAllowedOwnerEmails(raw: string): ReadonlySet<string> {
  const out = new Set<string>()
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase()
    if (clean.length > 0 && clean.includes("@")) {
      out.add(clean)
    }
  }
  if (out.size === 0) {
    out.add("chris@openagents.com")
  }
  return out
}

export function isSarahPrivateOwner(
  principal: AuthPrincipal | null,
  allowedEmails: ReadonlySet<string>
): principal is AuthPrincipal {
  if (!principal || principal.authMethod === "dev_local") return false
  const email = (principal.email ?? "").trim().toLowerCase()
  return email.length > 0 && allowedEmails.has(email)
}

function notFoundJson() {
  return HttpServerResponse.jsonUnsafe(
    { ok: false, error: "Not found" },
    { status: 404, headers: NO_STORE_HEADERS }
  )
}

export const SarahPrivateRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const authOpt = yield* Effect.serviceOption(Auth)

    const requireOwner = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        if (authOpt._tag === "None") return null
        const envCfg = yield* loadHostedSeamsEnvConfigEffect()
        const allowed = parseAllowedOwnerEmails(envCfg.sarahPrivateAllowedEmails)
        const principalOpt = yield* authOpt.value
          .resolveHeaders(req.headers, req.method)
          .pipe(Effect.option)
        const principal = principalOpt._tag === "Some" ? principalOpt.value : null
        if (!isSarahPrivateOwner(principal, allowed)) {
          return null
        }
        return {
          principal,
          gpuUrl: Option.getOrUndefined(envCfg.sarahCloudGpuUrl) ?? "",
          gpuToken: Option.match(envCfg.sarahCloudGpuToken, {
            onNone: () => "",
            onSome: (r) => Redacted.value(r).trim()
          })
        }
      })

    const proxyToGpu = (opts: {
      readonly gpuUrl: string
      readonly gpuToken: string
      readonly method: "GET" | "POST"
      readonly path: string
      readonly body?: Record<string, unknown>
    }) =>
      Effect.tryPromise({
        try: async () => {
          if (!opts.gpuUrl || !opts.gpuToken) {
            return {
              status: 503,
              json: {
                ok: false,
                gpuConfigured: false,
                error: "SARAH_CLOUD_GPU_URL or SARAH_CLOUD_GPU_TOKEN is not configured."
              }
            }
          }
          const res = await defaultApiHttpBoundary.fetch(`${opts.gpuUrl}${opts.path}`, {
            method: opts.method,
            headers: {
              Authorization: `Bearer ${opts.gpuToken}`,
              ...(opts.body ? { "Content-Type": "application/json" } : {}),
              Accept: "application/json"
            },
            ...(opts.body ? { body: JSON.stringify(opts.body) } : {})
          })
          const text = await res.text()
          let parsed: Record<string, unknown>
          try {
            parsed = JSON.parse(text) as Record<string, unknown>
          } catch (err) {
            recordNonFatalError("sarah-private-parse", err)
            parsed = { ok: false, error: text.slice(0, 300) || `HTTP ${res.status}` }
          }
          return { status: res.status, json: parsed }
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((msg) =>
          Effect.succeed({
            status: 502,
            json: { ok: false, error: msg }
          })
        )
      )

    return [
      declareRoute(SARAH_PRIVATE_ROUTE_AUTH_SPECS.health, (req) =>
        Effect.gen(function* () {
          const ctx = yield* requireOwner(req)
          if (!ctx) return notFoundJson()
          const upstream = yield* proxyToGpu({
            gpuUrl: ctx.gpuUrl,
            gpuToken: ctx.gpuToken,
            method: "GET",
            path: "/api/cloud-health"
          })
          return HttpServerResponse.jsonUnsafe(
            {
              ...upstream.json,
              ownerEmail: ctx.principal.email ?? ctx.principal.label,
              gpuConfigured: ctx.gpuUrl.length > 0 && ctx.gpuToken.length > 0
            },
            { status: upstream.status, headers: NO_STORE_HEADERS }
          )
        })
      ),

      declareRoute(SARAH_PRIVATE_ROUTE_AUTH_SPECS.turn, (req) =>
        Effect.gen(function* () {
          const ctx = yield* requireOwner(req)
          if (!ctx) return notFoundJson()
          const bodyObj = yield* req.json.pipe(
            Effect.map((v) =>
              typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
            ),
            Effect.catch((err) => {
              recordNonFatalError("sarah-private-turn-body", err)
              return Effect.succeed({} as Record<string, unknown>)
            })
          )
          const upstream = yield* proxyToGpu({
            gpuUrl: ctx.gpuUrl,
            gpuToken: ctx.gpuToken,
            method: "POST",
            path: "/api/cloud-turn",
            body: {
              ...bodyObj,
              sessionId: `owner:${ctx.principal.accountId}`
            }
          })
          return HttpServerResponse.jsonUnsafe(upstream.json, {
            status: upstream.status,
            headers: NO_STORE_HEADERS
          })
        })
      ),

      declareRoute(SARAH_PRIVATE_ROUTE_AUTH_SPECS.reset, (req) =>
        Effect.gen(function* () {
          const ctx = yield* requireOwner(req)
          if (!ctx) return notFoundJson()
          const upstream = yield* proxyToGpu({
            gpuUrl: ctx.gpuUrl,
            gpuToken: ctx.gpuToken,
            method: "POST",
            path: "/api/cloud-reset",
            body: { sessionId: `owner:${ctx.principal.accountId}` }
          })
          return HttpServerResponse.jsonUnsafe(upstream.json, {
            status: upstream.status,
            headers: NO_STORE_HEADERS
          })
        })
      )
    ] as const
  })
)
