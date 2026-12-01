/**
 * In-process fixed-window HTTP rate limiter emitting standard IETF RateLimit headers.
 *
 * Replaces static decorative headers on `/api/*` with real per-client (and per-email
 * for WorkOS Magic Auth) quota accounting, live `RateLimit-Remaining` countdowns,
 * `RateLimit-Reset` window expiry, and HTTP `429 Too Many Requests` enforcement.
 */

export interface RateLimitPolicy {
  readonly name: string
  readonly limit: number
  readonly windowSeconds: number
}

export interface RateLimitDecision {
  readonly allowed: boolean
  readonly policy: RateLimitPolicy
  readonly remaining: number
  readonly resetSeconds: number
  readonly resetAtMs: number
}

export interface MemoryRateLimiter {
  readonly consume: (key: string, policy: RateLimitPolicy) => RateLimitDecision
  readonly reset: (key: string) => void
  readonly size: () => number
}

export const DEFAULT_API_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "default",
  limit: 120,
  windowSeconds: 60
}

export const AUTH_API_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "auth",
  limit: 20,
  windowSeconds: 60
}

export const AUTH_MAGIC_START_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "auth-magic-start",
  limit: 5,
  windowSeconds: 600
}

export const AUTH_MAGIC_VERIFY_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "auth-magic-verify",
  limit: 10,
  windowSeconds: 600
}

export const AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "auth-magic-verify-email",
  limit: 5,
  windowSeconds: 600
}

export const AUTH_MAGIC_START_EMAIL_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "auth-magic-start-email",
  limit: 5,
  windowSeconds: 600
}

const STRICT_AUTH_PATHS: ReadonlySet<string> = new Set([
  "/api/auth/workos/exchange",
  "/api/auth/workos/callback",
  "/api/auth/workos/oauth/start",
  "/api/auth/login",
  "/api/auth/refresh",
  "/api/auth/nostr/nip98"
])

/**
 * Selects the quota bucket for an `/api/*` request. Sensitive authentication routes
 * receive tighter windows than the general `default` API bucket (`120/60s`).
 */
export const resolveRateLimitPolicy = (method: string, pathname: string): RateLimitPolicy => {
  const upper = method.toUpperCase()
  const normalized = pathname.replace(/\/+$/, "") || "/"
  if (upper === "POST" && normalized === "/api/auth/workos/magic/verify") {
    return AUTH_MAGIC_VERIFY_RATE_LIMIT_POLICY
  }
  if (upper === "POST" && normalized === "/api/auth/workos/magic/start") {
    return AUTH_MAGIC_START_RATE_LIMIT_POLICY
  }
  if (STRICT_AUTH_PATHS.has(normalized)) {
    return AUTH_API_RATE_LIMIT_POLICY
  }
  return DEFAULT_API_RATE_LIMIT_POLICY
}

const firstForwardedIp = (raw: string | undefined): string | null => {
  if (!raw) return null
  const first = raw.split(",")[0]?.trim()
  if (!first || first.length === 0) return null
  return first.toLowerCase().slice(0, 128)
}

/**
 * Extracts a stable client identifier from proxy forwarding headers (`x-vercel-forwarded-for`,
 * `x-forwarded-for`, `cf-connecting-ip`, `x-real-ip`), falling back to `"local"` when absent.
 */
export const extractRateLimitClientKey = (
  headers: Readonly<Record<string, string | undefined>>
): string =>
  firstForwardedIp(headers["x-vercel-forwarded-for"]) ??
  firstForwardedIp(headers["x-forwarded-for"]) ??
  firstForwardedIp(headers["cf-connecting-ip"]) ??
  firstForwardedIp(headers["x-real-ip"]) ??
  "local"

/**
 * Formats IETF `RateLimit-Policy`, `RateLimit`, and companion `RateLimit-Limit`,
 * `RateLimit-Remaining`, `RateLimit-Reset` (and `Retry-After` on 429) headers.
 */
export const formatRateLimitHeaders = (decision: RateLimitDecision): Record<string, string> => {
  const reset = Math.max(1, decision.resetSeconds)
  const headers: Record<string, string> = {
    "ratelimit-policy": `"${decision.policy.name}";q=${decision.policy.limit};w=${decision.policy.windowSeconds}`,
    ratelimit: `"${decision.policy.name}";r=${decision.remaining};t=${reset}`,
    "ratelimit-limit": String(decision.policy.limit),
    "ratelimit-remaining": String(decision.remaining),
    "ratelimit-reset": String(reset)
  }
  if (!decision.allowed) {
    headers["retry-after"] = String(reset)
  }
  return headers
}

interface BucketEntry {
  count: number
  resetAtMs: number
}

/**
 * Creates a bounded in-memory fixed-window rate limiter.
 */
export const createMemoryRateLimiter = (options?: {
  readonly maxEntries?: number
  readonly now?: () => number
}): MemoryRateLimiter => {
  const maxEntries = Math.max(64, options?.maxEntries ?? 10_000)
  const nowFn = options?.now ?? (() => Date.now())
  const buckets = new Map<string, BucketEntry>()

  const pruneExpired = (nowMs: number): void => {
    for (const [k, entry] of buckets) {
      if (entry.resetAtMs <= nowMs) {
        buckets.delete(k)
      }
    }
    if (buckets.size > maxEntries) {
      const overflow = buckets.size - maxEntries
      let removed = 0
      for (const k of buckets.keys()) {
        buckets.delete(k)
        removed += 1
        if (removed >= overflow) break
      }
    }
  }

  return {
    consume: (key: string, policy: RateLimitPolicy): RateLimitDecision => {
      const nowMs = nowFn()
      const windowMs = Math.max(1, policy.windowSeconds) * 1000
      const existing = buckets.get(key)

      if (!existing || existing.resetAtMs <= nowMs) {
        if (buckets.size >= maxEntries) {
          pruneExpired(nowMs)
        }
        const resetAtMs = nowMs + windowMs
        const allowed = policy.limit > 0
        buckets.set(key, { count: allowed ? 1 : 0, resetAtMs })
        const remaining = allowed ? Math.max(0, policy.limit - 1) : 0
        return {
          allowed,
          policy,
          remaining,
          resetSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
          resetAtMs
        }
      }

      const resetSeconds = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000))
      if (existing.count >= policy.limit) {
        return {
          allowed: false,
          policy,
          remaining: 0,
          resetSeconds,
          resetAtMs: existing.resetAtMs
        }
      }

      existing.count += 1
      return {
        allowed: true,
        policy,
        remaining: Math.max(0, policy.limit - existing.count),
        resetSeconds,
        resetAtMs: existing.resetAtMs
      }
    },
    reset: (key: string): void => {
      buckets.delete(key)
    },
    size: (): number => buckets.size
  }
}
