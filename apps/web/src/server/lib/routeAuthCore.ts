import type { Effect } from "effect"
import { HttpRouter, type HttpServerRequest, type HttpServerResponse } from "effect/http"

/** Static route authorization policy contract enforced by `scripts/check-architecture.mjs`. */
export type RouteAuthScope =
  | "public"
  | "authenticated"
  | "team_member"
  | "internal_secret"
  | "oauth_scoped"

export const ROUTE_AUTH_SCOPES: ReadonlyArray<RouteAuthScope> = [
  "public",
  "authenticated",
  "team_member",
  "internal_secret",
  "oauth_scoped"
]

export type RouteHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS"

export interface DeclaredRouteSpec {
  readonly method: RouteHttpMethod
  readonly path: HttpRouter.PathInput
  readonly authScope: RouteAuthScope
  readonly summary: string
}

export const isValidRouteAuthScope = (value: string): value is RouteAuthScope =>
  ROUTE_AUTH_SCOPES.includes(value as RouteAuthScope)

export type DeclaredRouteHandler<E, R> =
  | HttpServerResponse.HttpServerResponse
  | Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
  | ((
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>)

export const declareRoute = <E = never, R = never>(
  spec: DeclaredRouteSpec,
  handler: DeclaredRouteHandler<E, R>
) => HttpRouter.route(spec.method, spec.path, handler)

export const addDeclaredRoute = <E = never, R = never>(
  router: HttpRouter.HttpRouter,
  spec: DeclaredRouteSpec,
  handler: DeclaredRouteHandler<E, R>
) => router.add(spec.method, spec.path, handler)

/**
 * Validates that every declared route spec in a modular route table specifies
 * an explicit, recognized `RouteAuthScope` and a non-empty summary.
 */
export const validateDeclaredRouteSpecs = (
  specs: ReadonlyArray<DeclaredRouteSpec>
): ReadonlyArray<string> => {
  const issues: Array<string> = []
  for (const spec of specs) {
    if (!isValidRouteAuthScope(spec.authScope)) {
      issues.push(`${spec.method} ${spec.path}: invalid authScope "${String(spec.authScope)}"`)
    }
    if (spec.summary.trim().length === 0) {
      issues.push(`${spec.method} ${spec.path}: missing route summary`)
    }
  }
  return issues
}
