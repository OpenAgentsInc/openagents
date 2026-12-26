# Middleware

Middleware in `@openagentsinc/effuse/server` wraps HTTP and WebSocket/SSE route pipelines with composable, Effect-typed guards for host verification, input normalization, encrypted sessions, CSRF protection, authentication, and rate limiting.

## Built-In Middleware Groups

Effuse organizes default middleware into four named stacks configurable via `EffuseApp.define({ middleware })`:

| Group | Default Pipeline | Target Routes |
| --- | --- | --- |
| `global` | `telemetry` -> `trustProxies` -> `trustHosts` -> `bodyLimits` (`SERVER_BODY_TIMEOUT`) -> `securityHeaders` -> `trimStrings` | Every non-health HTTP & upgrade request |
| `web` | `encryptedCookies` (AES-256-GCM) -> `session` -> `csrf` -> `sharePageProps` | Browser SSR & `EffusePage` form routes |
| `api` | `forceJsonErrors` -> `throttle:api` -> `cors` | Stateless PAT and webhook JSON endpoints |
| `realtime` | `preUpgradeAuth` -> `throttle:realtime` -> `originGuard` | `routes/channels.ts` WebSocket & SSE upgrades |

Note: `router.health("/up")` executes **before** `global` middleware so container health checks never touch sessions or rate-limit counters.

## Core Security Middleware

### `trustProxies` & `trustHosts`
- **`trustProxies`:** Parses `TRUSTED_PROXIES` CIDRs. Only when the immediate TCP peer IP matches a trusted proxy CIDR does Effuse honor `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host`. Direct internet peers attempting to spoof `X-Forwarded-For` have those headers ignored.
- **`trustHosts`:** Validates the `Host` header against `TRUSTED_HOSTS` (derived from `APP_URL` by default), returning `400 Bad Request` on host-header injection attempts before `signedUrl` or redirect logic runs.

### `trimStrings` & Wildcard Exceptions
`trimStrings` trims leading and trailing Unicode whitespace on parsed JSON/form string fields and converts empty `""` strings to `null` where optional schemas expect nullability, while preserving exact secret/password fields matching `except` patterns (`["password", "password_confirmation", "*.secret", "raw_*"]`) using deterministic segment matching.

### AES-256-GCM Encrypted Cookies, Sessions & CSRF
- **`encryptedCookies`:** Encrypts and authenticates all cookies (except explicit `unencrypted` opt-outs) with AES-256-GCM keyed via HKDF from `APP_KEY` (and rotated cleanly against `APP_PREVIOUS_KEYS`), binding cookie name into the AEAD additional authenticated data (`AAD`) so cookie-swapping attacks fail authentication.
- **`csrf`:** Protects `POST`, `PUT`, `PATCH`, and `DELETE` requests in the `web` group using constant-time HMAC token comparison (`X-CSRF-Token` header or `_token` form field) paired with `SameSite=Lax; HttpOnly; Secure` session cookies.

## Authoring Custom Middleware (`Middleware.define`)

Custom middleware receives `(ctx, next)` and returns an `Effect.Effect<EffuseResponse, E, R>`, allowing clean before/after timing, scoped `Layer` provision, or early short-circuit responses:

```ts
import { Effect } from "effect"
import { EffuseResponse, Middleware, type MiddlewareConfig } from "@openagentsinc/effuse/server"

export const requireOrganizationHeader = Middleware.define({
  name: "org.header",
  handle: (ctx, next) =>
    Effect.gen(function* () {
      const orgId = ctx.request.header("x-organization-id")
      if (!orgId || orgId.trim().length === 0) {
        return EffuseResponse.json(
          { message: "Missing X-Organization-Id header." },
          { status: 400 }
        )
      }
      const response = yield* next(ctx)
      return response.withHeader("X-Verified-Org", orgId.trim())
    })
})

export const middlewareConfig: MiddlewareConfig = {
  aliases: {
    "org.header": requireOrganizationHeader
  },
  trimStrings: {
    except: ["password", "current_password", "*.raw_token"]
  }
}
```

## Route-Level Middleware & Precognition Ordering

Attach middleware aliases or inline middleware instances to groups or individual routes. When combining `precognitive(schema)` with `auth` and `Policy` middleware, place `auth` **before** `precognitive(schema)` so unauthenticated probes receive `401 Unauthorized` without leaking field-uniqueness rules:

```ts
import { precognitive, type EffuseRouter } from "@openagentsinc/effuse/server"
import { CreateChirpInput } from "../schemas/chirp.js"
import { chirpsHandler } from "./handlers/chirps.js"

export const registerChirpRoutes = (router: EffuseRouter): void => {
  router.group({ middleware: ["web", "auth:session"] }, (authed) => {
    authed.post("/chirps", chirpsHandler.store, {
      middleware: [precognitive(CreateChirpInput)]
    })
  })
}
```

See [Requests](./requests.md) for body-parsing safety limits and [Authentication](./authentication.md) for guard aliases.
