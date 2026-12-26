# Authentication

Effuse's `Auth` service (`auth.ts` in `@openagentsinc/effuse/server`) unifies encrypted browser sessions, WebAuthn Passkey PRF hardware credentials, and hashed Personal Access Tokens (`pat`) behind composable Effect guards.

All authentication UI actions follow crisp copy conventions (`"Log in"` and `"Log out"`).

## Built-In Authentication Guards

| Guard Name | Credential Mechanism | Primary Use Case |
| --- | --- | --- |
| `session` | AES-256-GCM encrypted cookie + server session store + `rememberFor` selector/validator hash | Browser `EffusePage` SSR & Precognitive web routes |
| `passkey` | WebAuthn assertion + `verifyPasskeyPrf` hardware HKDF salt derivation | Phishing-resistant passwordless & vault unlock flows |
| `pat` | SHA-256 hashed Bearer token (`oat_...`) with scoped abilities & `expiresAt` | CLI tools, webhooks, and third-party `/api/v1` integrations |

## Session Guard: `rememberFor` & `logoutCurrentDevice`

Effuse separates current-device session termination from cross-device credential revocation:

- **`auth.loginById(userId, { rememberFor: Duration.days(30) })`:** Regenerates the session ID (preventing session fixation), issues a split `selector:validator` remember cookie with SHA-256 validator hashing, and emits `Authenticated`.
- **`auth.logoutCurrentDevice()`:** Invalidates **only** the calling browser's session row and remember selector without rotating `user.rememberToken` across the user's other active browsers or devices, emitting `CurrentDeviceLogout`.
- **`auth.logoutAllDevices(currentPassword)`:** Rotates the user's global session epoch, revokes all active session rows, and emits `Logout`.

```ts
import { Duration, Effect } from "effect"
import { Auth, EffuseResponse, type RequestContext } from "@openagentsinc/effuse/server"

export const handleSessionLogin = (_ctx: RequestContext, userId: string) =>
  Effect.gen(function* () {
    const auth = yield* Auth
    yield* auth.loginById(userId, { rememberFor: Duration.days(30) })
    return EffuseResponse.redirect("/dashboard", { status: 303 })
  })

export const handleSingleDeviceLogout = (_ctx: RequestContext) =>
  Effect.gen(function* () {
    const auth = yield* Auth
    yield* auth.logoutCurrentDevice()
    return EffuseResponse.redirect("/login", { status: 303 })
  })
```

## Passkey PRF Verification (`verifyPasskeyPrf`)

`verifyPasskeyPrf(assertion, expectedChallenge)` verifies WebAuthn authenticator signatures, RP ID hashes, sign-count monotonicity (rejecting cloned authenticator counter regressions), and optional `prf` extension outputs for client-side key derivation.

## Personal Access Tokens (`pat`) on Grouped & Ungrouped Routes

Unlike frameworks where PAT authentication silently fails when attached to a standalone ungrouped route outside a router group, Effuse's `auth:pat` (`Guard.pat()`) resolves Bearer headers identically on **both grouped (`router.group`) and top-level ungrouped (`router.get("/api/me", ..., { middleware: ["auth:pat"] })`) routes**, verifying token abilities (`tokenCan("invoices:read")`) and emitting `TokenAuthenticated`.

## Composable Guards (`Guard.or`, `Guard.orSession`, `Guard.optional`)

Combine guards cleanly for endpoints shared between first-party `EffusePage` browser visits and external API callers:

```ts
import { Guard, type EffuseRouter } from "@openagentsinc/effuse/server"
import { chirpsHandler } from "./handlers/chirps.js"

export const registerHybridApiRoutes = (router: EffuseRouter): void => {
  // Accepts a Personal Access Token OR an active CSRF-verified browser session
  const patOrSession = Guard.orSession("pat")

  router.get("/api/v1/chirps", chirpsHandler.index, {
    middleware: [patOrSession]
  })

  // Hydrates ctx.user when present without rejecting anonymous visitors
  router.get("/explore", chirpsHandler.index, {
    middleware: [Guard.optional("session")]
  })
}
```

## Authentication Lifecycle Events

Subscribe to typed `Auth` events in [Events](./events.md) for security audit logs and anomaly alerts:
- `Authenticated`
- `LoginFailed`
- `Logout`
- `CurrentDeviceLogout`
- `TokenAuthenticated`

See [Authorization & Policies](./authorization.md) and [Rate Limiting](./rate-limiting.md) for protecting login and token endpoints.
