# Request & Application Lifecycle

Every Effuse application is defined declaratively through `EffuseApp.define(options)` in `@openagentsinc/effuse/server`. Unlike imperative web frameworks that mutate module-scoped registries during file import or rely on hidden thread-local state, Effuse validates the entire Effect `Layer` graph, environment contract, middleware references, and route table upfront before binding any network socket.

## Application Bootstrap (`EffuseApp.define`)

```ts
import { EffuseApp, EffuseResponse } from "@openagentsinc/effuse/server"

export const app = EffuseApp.define({
  name: "chirper",
  shutdownTimeoutMs: 20_000,
  routes: (router) => {
    router.health("/up")
    router.get("/", () => EffuseResponse.json({ ok: true, service: "chirper" }))
  }
})
```

### Upfront Boot Validation (`EffuseBootValidationError`)

When `app.boot()` or `app.listen()` runs, Effuse executes every validation pass before accepting traffic and aggregates all failures into a single `EffuseBootValidationError` (`issues: ReadonlyArray<BootValidationIssue>`) instead of crashing one missing variable at a time:

1. **Environment & Secret Audit:** Verifies `APP_KEY` (32-byte AES-256-GCM/HMAC root key), `APP_PREVIOUS_KEYS`, `APP_URL`, `PORT`, `TRUSTED_PROXIES`, `TRUSTED_HOSTS`, `SERVER_BODY_TIMEOUT` (default `60_000` ms), and `SERVER_SHUTDOWN_TIMEOUT` (default `20_000` ms).
2. **Router & Channel Integrity:** Detects duplicate `(method, normalizedPath)` route registrations, duplicate channel patterns, and unknown named middleware references across `global`, `web`, `api`, `realtime`, and route-level stacks.
3. **Typography & Asset Hygiene:** Rejects retired font configurations and verifies static `publicDir` / Vite manifest settings.
4. **Scoped Service Readiness:** Constructs Effect `Layer`s for `Db`, `Queue`, `Workflow`, `Cache`, `Mail`, `Notifications`, `Storage`, `RateLimit`, `Events`, and `Telemetry`.

```ts
import { Effect } from "effect"
import { app } from "./app.js"

const main = Effect.gen(function* () {
  const running = yield* app.listen({ host: "127.0.0.1", port: 3000 })
  yield* Effect.logInfo(`Listening on ${running.url}`)
})

void Effect.runPromise(main)
```

## HTTP Request Pipeline (`HttpKernel`)

Every incoming HTTP request executes inside an isolated Effect fiber with an immutable `RequestContext` and scrubbed OpenTelemetry trace span:

1. **Pre-Middleware Health Probe (`router.health("/up")`):** Responds immediately with `200 OK` (`503 Service Unavailable` once draining) without allocating session, database, or CSRF state so load balancers never pollute application telemetry.
2. **Host & Proxy Gate (`TrustHosts` + `TrustProxies`):** Rejects spoofed `Host` headers and ignores `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host` unless the immediate TCP peer IP matches `TRUSTED_PROXIES`.
3. **Body Framing & Amplification Caps:** Enforces `SERVER_BODY_TIMEOUT` (`60_000` ms), byte-size limits, container nesting depth `<= 32`, and object/form key count `<= 1,000`.
4. **Middleware Groups (`global` -> `web` | `api` | `realtime`):** Applies `TrimStrings`, AES-256-GCM cookie decryption, session hydration, CSRF token verification (`web`), and IPv6 `/64`-normalized rate limiting.
5. **Route Dispatch & Scoped Model Binding:** Matches the route, handles automatic `OPTIONS 200` and `405 Method Not Allowed` (`Allow` header), and resolves parent-scoped `{user}` -> `{post}` models.
6. **Isomorphic `precognitive(schema)` Gate:** When `Precognition: true` is present, validates `Effect.Schema` input (optionally filtered by `Precognition-Validate-Only`) and short-circuits with `204 No Content` or `422 Unprocessable Content` before running handler mutations.
7. **Handler & `EffusePage` Rendering:** Executes the Effect handler, maps typed `Schema.TaggedError` failures to HTTP responses, and emits either full HTML5 SSR (`<!doctype html>`) or a compact `X-Effuse: true` JSON visit envelope.
8. **Telemetry Scrub & `afterResponse` Flush:** Filters span attributes strictly through the 34-field `EXPORTED_FIELDS` allowlist and schedules post-response background Effects.

## Graceful Shutdown (`SERVER_SHUTDOWN_TIMEOUT`)

On `SIGTERM`, `SIGINT`, or `running.close()`, Effuse stops accepting new connections, flips `/up` readiness probes to `503`, aborts idle Server-Sent Event streams cleanly, awaits in-flight HTTP fibers, `afterResponse` tasks, active queue workers, and workflow step commits up to `shutdownTimeoutMs` (default `SERVER_SHUTDOWN_TIMEOUT = 20_000` ms), and closes `Db`, Redis, and telemetry resources in reverse LIFO `Scope` order.

See [Directory Structure](./structure.md), [Configuration](./configuration.md), and [Services & Layers](./services.md) for the next foundational guides.
