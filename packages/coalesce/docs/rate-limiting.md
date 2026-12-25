# Rate Limiting

Coalesce's `RateLimit` service (`rateLimit.ts` in `@openagentsinc/coalesce/server`) provides deterministic token-bucket and sliding-window throttles backed by in-memory stores (single-node / `@anomaly/tear` tests) or atomic Redis Lua scripts (multi-replica production).

## IPv6 `/64` Network Prefix Normalization (`normalizeRateLimitIp`)

Standard ISPs and cloud networks allocate an entire IPv6 `/64` subnet (`2^64` addresses) to a single residential router, mobile handset, or VM. Naive rate limiters that key on full 128-bit IPv6 strings allow trivial credential-stuffing bypasses by rotating the lower 64 interface bits on every HTTP request.

Coalesce's `normalizeRateLimitIp(ip)` canonicalizes every client address before computing rate-limit keys:

- **IPv4 (`203.0.113.42`) & IPv4-mapped IPv6 (`::ffff:203.0.113.42`):** Normalized to exact 32-bit IPv4 `"203.0.113.42"`.
- **Global / ULA IPv6 (`2001:db8:abcd:0012:89ab:cdef:0123:4567`):** Masks bits `64..127` to zero and formats the canonical `/64` prefix `"2001:db8:abcd:12::/64"`.
- **Loopback (`::1` / `127.0.0.1`):** Preserved distinctly for local dev and test harnesses.

```ts
import { normalizeRateLimitIp } from "@openagentsinc/coalesce/server"

const a = normalizeRateLimitIp("2001:0db8:85a3:0042:0001:0002:0003:0004")
const b = normalizeRateLimitIp("2001:db8:85a3:42:ffff:eeee:dddd:cccc")
// Both normalize to "2001:db8:85a3:42::/64" -> share one rate-limit bucket!

const v4Mapped = normalizeRateLimitIp("::ffff:198.51.100.7")
// Normalizes to "198.51.100.7"

void [a, b, v4Mapped]
```

## Defining Named Limiters (`RateLimit.define`)

Compose multi-tier buckets (for example, per normalized IP **and** per target login email) so attackers neither lock out an entire office NAT without per-account limits nor spray passwords across one victim account from a botnet:

```ts
import { Duration } from "effect"
import { normalizeRateLimitIp, RateLimit } from "@openagentsinc/coalesce/server"

export const loginLimiter = RateLimit.define("login", (ctx) => {
  const ipKey = normalizeRateLimitIp(ctx.request.ip())
  const rawEmail =
    typeof (ctx.body as Record<string, unknown> | null)?.["email"] === "string"
      ? String((ctx.body as Record<string, unknown>)["email"]).trim().toLowerCase()
      : "unknown"

  return [
    // Max 5 attempts per minute for a specific email + /64 network pair
    RateLimit.perWindow({
      key: `login:acct:${rawEmail}:${ipKey}`,
      maxAttempts: 5,
      window: Duration.minutes(1)
    }),
    // Max 30 total login attempts per minute from any single /64 network
    RateLimit.perWindow({
      key: `login:ip:${ipKey}`,
      maxAttempts: 30,
      window: Duration.minutes(1)
    })
  ]
})

export const apiPatLimiter = RateLimit.define("api", (ctx) => {
  const actorId = ctx.auth.actorIdOrUndefined()
  const key = actorId
    ? `api:user:${actorId}`
    : `api:guest:${normalizeRateLimitIp(ctx.request.ip())}`

  return RateLimit.perWindow({
    key,
    maxAttempts: actorId ? 120 : 30,
    window: Duration.minutes(1)
  })
})
```

## `429 Too Many Requests` Headers & Programmatic Throttling

When any bucket in a limiter is exhausted, Coalesce short-circuits with `429 Too Many Requests` (`RateLimitExceededError`) and sets:
- `Retry-After`: integer seconds until the earliest blocked window resets
- `X-RateLimit-Limit`: configured ceiling for the tightest matched rule
- `X-RateLimit-Remaining`: `0`

Inside background jobs, workflows, or custom commands, call `RateLimit.attempt(key, maxAttempts, window, effect)` directly. In tests, advance rate-limit windows deterministically in `0 ms` wall time via `SimClock` (`app.travel("2 minutes")`).

See [Middleware](./middleware.md) for `TRUSTED_PROXIES` client-IP safety and [Testing](./testing.md) for virtual-clock window testing.
