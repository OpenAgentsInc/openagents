# Authentication

Coalesce's `Auth` service (`auth.ts` in `@openagentsinc/coalesce/server`) unifies browser sessions, WebAuthn Passkey PRF hardware credentials, `OA3E` `pss1.*` device pairing, and hashed Personal Access Tokens (`pat`) behind composable Effect guards.

All authentication UI surfaces use `"Log in"` and `"Log out"` copy (`@openagentsinc/ui` `AuthScreen`).

## Built-In Authentication Guards

| Guard Name | Credential Mechanism | Primary Use Case |
| --- | --- | --- |
| `session` | AES-256-GCM encrypted cookie + server session store + `rememberFor` selector/validator hash | Browser `CoalescePage` SSR & Precognitive web routes |
| `passkey` | WebAuthn assertion + `verifyPasskeyPrf` hardware HKDF salt derivation | Phishing-resistant passwordless & vault unlock flows |
| `oa3e` | `pss1.*` paired-device token (`400`-day HMAC + `X25519 + ML-KEM-768` channel binding) | Mobile/Desktop `Mode 1` paired workstation & daemon RPCs |
| `pat` | SHA-256 hashed Bearer token (`oat_...`) with scoped abilities & `expiresAt` | CLI tools, webhooks, and third-party `/api/v1` integrations |

## Session Guard: `rememberFor` & `logoutCurrentDevice`

Coalesce separates current-device session termination from cross-device credential revocation:

- **`ctx.auth.login(user, { rememberFor: Duration.days(30) })`:** Regenerates the session ID (preventing session fixation), issues a split `selector:validator` remember cookie with SHA-256 validator hashing, and emits `Authenticated`.
- **`ctx.auth.logoutCurrentDevice()`:** Invalidates **only** the calling browser's session row and remember selector without rotating `user.rememberToken` across the user's other signed-in laptops or phones, emitting `CurrentDeviceLogout`.
- **`ctx.auth.logoutAllDevices(currentPassword)`:** Rotates the user's global session epoch, revokes all active session rows, and emits `Logout`.

```ts
import { Duration, Effect } from "effect"
import { Auth, type RequestContext } from "@openagentsinc/coalesce/server"

export const handleSessionLogin = (ctx: RequestContext, userId: string) =>
  Effect.gen(function* () {
    const auth = yield* Auth
    yield* auth.loginById(userId, { rememberFor: Duration.days(30) })
    return yield* ctx.redirect("/dashboard", { status: 303 })
  })

export const handleSingleDeviceLogout = (ctx: RequestContext) =>
  Effect.gen(function* () {
    const auth = yield* Auth
    yield* auth.logoutCurrentDevice()
    return yield* ctx.redirect("/login", { status: 303 })
  })
```

## Passkey PRF & `OA3E` `pss1.*` Device Pairing

- **`verifyPasskeyPrf(assertion, expectedChallenge)`:** Verifies WebAuthn authenticator signatures, RP ID hashes, sign-count monotonicity, and optional `prf` extension outputs for zero-knowledge client key wrapping.
- **`OA3E` Pairing (`pss1.*`):** Redeems short-lived QR/code pairing tickets into `400`-day HMAC-authenticated `pss1.<id>.<mac>` host tokens validated in constant time alongside `runtime/local/coalesce/oa3e-transport.coax` (`64`-packet anti-replay window).

## Personal Access Tokens (`pat`) on Grouped & Ungrouped Routes

Unlike frameworks where PAT authentication silently fails when attached to a standalone ungrouped route outside a router group, Coalesce's `auth:pat` guard resolves Bearer headers self-containedly on **both grouped (`router.group`) and top-level ungrouped (`router.get("/api/me", ..., { middleware: ["auth:pat"] })`) routes**, verifying token abilities (`tokenCan("invoices:read")`) and emitting `TokenAuthenticated`.

## Composable Guards (`Guard.or`, `Guard.orSession`, `Guard.optional`)

Combine guards cleanly for endpoints shared between first-party `CoalescePage` visits and external CLI/mobile callers:

```ts
import { Guard, type CoalesceRouter } from "@openagentsinc/coalesce/server"
import { projectsHandler } from "./handlers/projects.js"

export const registerHybridApiRoutes = (router: CoalesceRouter): void => {
  // Accepts PAT, OA3E paired device token, OR active CSRF-verified browser session
  const apiOrSession = Guard.orSession(Guard.or("pat", "oa3e"))

  router.get("/api/v1/projects", projectsHandler.index, {
    middleware: [apiOrSession]
  })

  // Hydrates ctx.auth.user Option<User> when present without rejecting anonymous visitors
  router.get("/explore", projectsHandler.index, {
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
