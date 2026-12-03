# Effect v4 `effect/http-api` & `@effect/doctest` Guide

This guide documents two Effect v4.2.0 developer-experience primitives enabled in
the OpenAgents monorepo:

1. **Typed HTTP contracts (`effect/http-api`)** paired with OpenAgents' static
   route authorization policy (`addDeclaredRoute` / `authScope`).
2. **Executable documentation tests (`@effect/doctest`)** via `pnpm doctest`.

## 1. Typed API contracts with `effect/http-api`

In Effect v4.2.0, HTTP API declarations live under `"effect/http-api"` (no
separate `@effect/platform` package required). An `HttpApi` is pure data
composed from `HttpApiGroup`, `HttpApiEndpoint`, `HttpApiMiddleware`, and
`Schema`:

- **Endpoints (`HttpApiEndpoint`)** declare method, path, params/query/headers,
  JSON/stream payload, success schema, and typed error schemas.
- **Groups (`HttpApiGroup`)** cluster related endpoints, attach shared path
  prefixes, and apply `HttpApiMiddleware`.
- **Middleware (`HttpApiMiddleware.Service`)** models auth/session extraction,
  rate limits, and typed failure schemas once across a group or API.
- **Server & client derivation (`HttpApiBuilder`, `HttpApiClient`, `OpenApi`)**
  bind the exact same API value to `HttpRouter` handlers, generated typed
  clients, and OpenAPI specs.

### Runnable `HttpApi` + `HttpApiMiddleware` example

The snippet below is executed directly by `pnpm doctest` (`@effect/doctest`):

```ts import.meta.vitest name="HttpApi contract with middleware and OpenAPI"
import { Context, Schema } from "effect"
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
  OpenApi
} from "effect/http-api"

class SessionUser extends Context.Service<
  SessionUser,
  { readonly userId: string; readonly teamId: string }
>()("openagents/SessionUser") {}

class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 }
) {}

class SessionAuth extends HttpApiMiddleware.Service<
  SessionAuth,
  { readonly provides: SessionUser }
>()("openagents/SessionAuth", {
  error: Unauthorized,
  security: {
    bearer: HttpApiSecurity.bearer
  }
}) {}

const ThreadSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String
})

const ThreadsGroup = HttpApiGroup.make("threads")
  .add(
    HttpApiEndpoint.get("list", "/threads", {
      success: Schema.Array(ThreadSummary)
    }),
    HttpApiEndpoint.post("create", "/threads", {
      payload: Schema.Struct({ title: Schema.String }),
      success: ThreadSummary
    })
  )
  .middleware(SessionAuth)

const OpenAgentsApi = HttpApi.make("openagents")
  .add(ThreadsGroup)
  .prefix("/api/v1")

const spec = OpenApi.fromApi(OpenAgentsApi)
if (spec.openapi !== "3.1.0") {
  throw new Error(`Unexpected OpenAPI version: ${spec.openapi}`)
}
if (!("/api/v1/threads" in spec.paths)) {
  throw new Error("Expected /api/v1/threads path in generated OpenAPI spec")
}
```

## 2. Static `authScope` enforcement (`addDeclaredRoute`)

In `apps/web/src/server/`, `pnpm --dir apps/web check:arch` statically audits
every `HttpRouter` route so no endpoint can ship without an explicit
authorization classification (`RouteAuthScope` in
`apps/web/src/server/routes/routeAuth.ts`):

| `authScope` | Meaning |
| --- | --- |
| `"public"` | Intentionally unauthenticated (health checks, well-known metadata, public pages) |
| `"authenticated"` | Requires a verified user session |
| `"team_member"` | Requires verified membership in the target team/workspace |
| `"internal_secret"` | Protected by shared internal service secret / HMAC |
| `"oauth_scoped"` | Protected by scoped OAuth bearer token (e.g. MCP routes) |

Whenever you register a custom `HttpRouter` route alongside `HttpApi` groups,
declare its static policy object and register it with `addDeclaredRoute` (never
bare `router.add()`):

```ts
import { HttpServerResponse } from "effect/http"
import { addDeclaredRoute, type DeclaredRouteSpec } from "./routes/routeAuth.ts"

const THREAD_HEALTH_SPEC = {
  method: "GET",
  path: "/api/v1/threads/health",
  authScope: "public",
  summary: "Check thread API readiness"
} as const satisfies DeclaredRouteSpec

// Inside an HttpRouter layer:
// yield* addDeclaredRoute(router, THREAD_HEALTH_SPEC, HttpServerResponse.json({ ok: true }))
```

When migrating a route group to `HttpApiBuilder.group` + `HttpApiBuilder.layer`,
attach an `HttpApiMiddleware.Service` (such as `SessionAuth` above) for
authenticated/team/OAuth groups and keep public endpoints in an explicitly
separated public group.

## 3. Running documentation tests (`@effect/doctest`)

`@effect/doctest` extracts any fenced TypeScript code block tagged with the
`ts import.meta.vitest` info string from Markdown files listed in
`vitest.docs.ts` (`includeSource`) and runs each snippet in an isolated Vitest
test module using Vite 8's Oxc TypeScript transform.

Run all documentation tests from the repository root:

```bash
pnpm doctest
```

To add doctest coverage to another Markdown guide:

1. Tag runnable TypeScript code fences with the `ts import.meta.vitest name="descriptive title"` info string.
2. Add the file or glob to `test.includeSource` in `vitest.docs.ts`.
3. Run `pnpm doctest` to verify every snippet compiles and executes against the
   workspace's pinned `effect` catalog version.
