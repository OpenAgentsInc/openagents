# Request & Application Lifecycle

Every Coalesce application is defined declaratively through `CoalesceApp.define(options)` in `@openagentsinc/coalesce/server`. Unlike imperative frameworks that mutate module-scoped registries during file import or rely on ambient thread-local state, Coalesce validates the entire dependency graph, environment contract, route table, and capability grants upfront before binding any network socket.

## Application Bootstrap (`CoalesceApp.define`)

```ts
import { CoalesceApp } from "@openagentsinc/coalesce/server"
import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"

export const app = CoalesceApp.define({
  name: "chirper",
  themes: {
    defaultTheme: "psionic",
    allowed: ["psionic", "darklit", "arcade"]
  },
  psionic: {
    cloudApiBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE
  },
  shutdownTimeoutMs: 20_000,
  routes: (router) => {
    router.health("/up")
    router.get("/", (ctx) => ctx.json({ ok: true, service: "chirper" }))
  }
})
```

### Upfront Boot Validation (`CoalesceBootValidationError`)

When `app.boot()` or `app.listen()` runs, Coalesce executes every validation pass before accepting traffic and aggregates all failures into a single `CoalesceBootValidationError` (`errors: ReadonlyArray<BootIssue>`) instead of crashing one missing variable at a time:

1. **Environment & Secret Audit:** Verifies `APP_KEY` (32-byte AES-256-GCM/HMAC root key), `TRUSTED_PROXIES`, `TRUSTED_HOSTS`, `SERVER_BODY_TIMEOUT` (default `60_000` ms), `SERVER_SHUTDOWN_TIMEOUT` (default `20_000` ms), and `OPENAGENTS_API_BASE` (`https://openagents.com/api/v1` or staging/local gateway).
2. **Router & Channel Integrity:** Detects duplicate `(method, normalizedPath)` route registrations, missing named middleware references, and unbound `{param}` model definitions.
3. **Capability & Bridge Admission:** Verifies root `grants` (`CoalesceCapabilityGrant` `{ via, capabilities }`) and ensures every registered host RPC belongs to the 49-method `COALESCE_CONTROL_RPC_METHODS` allowlist.
4. **Database & Queue Readiness:** Constructs scoped Effect `Layer` pools for `Db`, `Queue`, `Workflow`, `Cache`, and `Telemetry`.

```ts
import { Effect } from "effect"
import { app } from "./app.js"

const main = Effect.gen(function* () {
  const running = yield* app.listen({ port: 3000 })
  yield* Effect.logInfo(`Listening on ${running.url}`)
})

void Effect.runPromise(main)
```

## HTTP Request Pipeline (`HttpKernel`)

Every incoming HTTP request executes inside an isolated Effect fiber with a scoped `RequestContext` and OpenTelemetry trace span:

1. **Pre-Middleware Health Probe (`router.health("/up")`):** Responds immediately with `200 OK` without allocating session, database, or CSRF state so load balancers never pollute application telemetry.
2. **Host & Proxy Gate (`TrustHosts` + `TrustedProxies`):** Rejects spoofed `Host` headers and strips `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host` unless the immediate peer IP matches `TRUSTED_PROXIES`.
3. **Body Framing & Amplification Caps:** Enforces `SERVER_BODY_TIMEOUT` (`60_000` ms), byte-size limits, container nesting depth `<= 32`, and object/form key count `<= 1,000`.
4. **Middleware Groups (`global` -> `web` | `api` | `realtime`):** Applies `TrimStrings`, AES-256-GCM cookie decryption, session hydration, CSRF token verification (`web`), and IPv6 `/64`-normalized rate limiting.
5. **Route Dispatch & Scoped Model Binding:** Matches the route, handles automatic `OPTIONS 200` and `405 Method Not Allowed` (`Allow` header), and resolves scoped `{user}` -> `{post}` models.
6. **Isomorphic `precognitive(schema)` Gate:** When `Precognition: true` is present, validates `Effect.Schema` input (optionally filtered by `Precognition-Validate-Only`) and short-circuits with `204 No Content` or `422 Unprocessable Content` before running handler mutations.
7. **Handler & `CoalescePage` Rendering:** Executes the Effect handler, maps typed `Schema.TaggedError` failures to HTTP responses, and emits either full HTML SSR (`<!doctype html>` with `data-color-theme="psionic"`) or a compact `X-Coalesce: true` JSON visit payload.
8. **Telemetry Scrub & Flush:** Filters span attributes strictly through the 34-field `EXPORTED_FIELDS` allowlist before export.

## Graceful Shutdown (`SERVER_SHUTDOWN_TIMEOUT`)

On `SIGTERM` or `SIGINT`, Coalesce stops accepting new connections, marks readiness probes draining, awaits in-flight HTTP fibers, active queue workers, and workflow step commits up to `shutdownTimeoutMs` (default `SERVER_SHUTDOWN_TIMEOUT = 20_000` ms), and closes `Db`, Redis, and telemetry exporters in reverse LIFO `Scope` order.

## Mobile & Desktop Client Lifecycle

On iOS (`WKWebView` / pure-GPU Metal), Android (`WebView` / Vulkan), and Electron Desktop:
- `boot.getInitSnapshot` hydrates initial host state and verifies any staged `PMU1` OTA bundle or `PSB1` continuation snapshot (`composerDraft`, `scrollOffsetPt`, `isFollowingTail`).
- `boot.markInteractive` signals healthy first-frame completion within the `30,000` ms `OTA_HEALTH_WINDOW_MS` window, resetting `PMU1` strike counters to `0`.
- On `willResignActive` / `onStop`, Coalesce closes `gpuSubmissionGate`, drains in-flight Metal/Vulkan command buffers within `MHP_MAX_BG_DRAIN_MS` (`150` ms), and releases transient scratchpads so iOS never terminates the process with `0xdead10cc` / `gpusReturnNotPermittedKillClient`.

See [Directory Structure](./structure.md), [Configuration](./configuration.md), and [Services & Layers](./services.md) for the next foundational guides.
