---
name: validation-and-auth
description: Validate requests with isomorphic Effect.Schema + regex-free Precognition, authenticate sessions/Passkeys/OA3E/PATs, authorize with Policy.define, and apply IPv6 /64 rate limiting.
---

# Validation, Precognition, Auth & Rate Limiting

Consult the offline security and validation guides first:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse validation
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse authentication
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse authorization
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse rate-limiting
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse middleware
```

## Isomorphic `Effect.Schema` & Precognition

- Share the exact `Schema.Struct({ ... })` definition across `CoalescePage` forms and server `store`/`update` handlers.
- Decode inputs on the server with `yield* validateInput(CreateChirpInput, payload)`.
- Attach `precognitive(CreateChirpInput)` middleware to form routes:
  - Requests carrying `Precognition: true` (and optional `Precognition-Validate-Only: field1,nested.field2`) validate against the schema using deterministic segment/wildcard matching (zero dynamic `new RegExp` compilation).
  - Returns `204 No Content` (`Precognition: true`, `Precognition-Success: true`, `Vary: Precognition`) when valid or `422 Unprocessable Content` (`{ message, errors }`) without running handler side effects.

## Authentication Guards (`auth.ts`)

- **Session Guard**: AES-256-GCM cookies + CSRF protection, `rememberFor(duration)`, and `logoutCurrentDevice` (invalidating only the active session without logging out sibling devices).
- **Passkey PRF**: `verifyPasskeyPrf` WebAuthn authentication + PRF key derivation.
- **`OA3E` Device Pairing**: `pss1.*` 400-day HMAC workstation/mobile pairing tokens.
- **Personal Access Tokens (`pat`)**: Works identically on grouped and ungrouped routes.
- **Composable Guards**: Combine via `Guard.or`, `Guard.orSession`, and `Guard.optional`.

## Policies & IPv6 `/64` Rate Limiting

- Define resource policies via `Policy.define("Chirp", { view, create, update, delete })` and enforce with `yield* Policy.authorize(ctx, "delete", chirp)`.
- Rate limiters normalize IPv6 addresses to their `/64` prefix (`normalizeRateLimitIp`) so rotating host bits within a `/64` allocation cannot bypass login, signup, or API throttles.
- Body parsers enforce `SERVER_BODY_TIMEOUT` (`60_000 ms`), container nesting `<= 32`, and key count `<= 1_000`; `back()` redirects strip cross-origin `Referer` headers.
