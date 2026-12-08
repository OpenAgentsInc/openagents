import { createHash } from "node:crypto"
import { Context, Data, Effect, Layer } from "effect"
import {
  ConvexAdminClient,
  resolveConvexAdminEnv,
  type ConvexAdminClientApi
} from "./ConvexAdminClient.ts"

/**
 * In-process fixed-window HTTP rate limiter emitting standard IETF RateLimit headers,
 * plus distributed Convex-backed `AuthRateLimitStore` for OTP magic-start / magic-verify
 * counters that outlive serverless cold starts and code resends (#14215).
 *
 * Replaces static decorative headers on `/api/*` with real per-client (and per-email
 * for WorkOS Magic Auth) quota accounting, live `RateLimit-Remaining` countdowns,
 * `RateLimit-Reset` window expiry, and HTTP `429 Too Many Requests` enforcement.
 */

class RateLimitBackendError extends Data.TaggedError("RateLimitBackendError")<{
  readonly message: string
}> {}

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

export const PUBLIC_ASK_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "public-ask",
  limit: 60,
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

export const AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY: RateLimitPolicy = {
  name: "auth-magic-verify-email-1h",
  limit: 15,
  windowSeconds: 3600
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
  "/api/auth/revoke",
  "/api/auth/nostr/nip98"
])

/**
 * Selects the quota bucket for an `/api/*` request. Sensitive authentication routes
 * receive tighter windows than the general `default` API bucket (`120/60s`).
 */
export const resolveRateLimitPolicy = (method: string, pathname: string): RateLimitPolicy => {
  const upper = method.toUpperCase()
  const normalized = pathname.replace(/\/+$/, "") || "/"
  if (normalized === "/ask") {
    return PUBLIC_ASK_RATE_LIMIT_POLICY
  }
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

export const hashNormalizedEmail = (email: string): string =>
  createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex")

export interface AuthRateLimitStoreApi {
  readonly mode: "memory" | "convex"
  readonly checkAndConsumeMagicStart: (email: string) => Effect.Effect<RateLimitDecision>
  readonly checkMagicVerifyAllowed: (email: string) => Effect.Effect<RateLimitDecision>
  readonly recordMagicVerifyFailure: (email: string) => Effect.Effect<void>
  readonly resetMagicVerify: (email: string) => Effect.Effect<void>
}

export interface AuthRateLimitConvexConfig {
  readonly client?: ConvexAdminClientApi | undefined
  readonly convexHttpUrl?: string | undefined
  readonly convexInternalSecret?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly httpTimeoutMs?: number | undefined
  readonly now?: (() => number) | undefined
}

interface ConvexAuthRateLimitDecisionWire {
  readonly allowed: boolean
  readonly policyName: string
  readonly count: number
  readonly limit: number
  readonly remaining: number
  readonly windowSeconds: number
  readonly resetSeconds: number
  readonly resetAtMs: number
}

const DEFAULT_CONVEX_AUTH_RATE_LIMIT_HTTP_TIMEOUT_MS = 4_000

const wireToRateLimitDecision = (
  wire: ConvexAuthRateLimitDecisionWire
): RateLimitDecision => ({
  allowed: wire.allowed,
  policy: {
    name: wire.policyName,
    limit: wire.limit,
    windowSeconds: wire.windowSeconds
  },
  remaining: Math.max(0, wire.remaining),
  resetSeconds: Math.max(1, wire.resetSeconds),
  resetAtMs: wire.resetAtMs
})

const isValidWireDecision = (value: unknown): value is ConvexAuthRateLimitDecisionWire => {
  if (typeof value !== "object" || value === null) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec["allowed"] === "boolean" &&
    typeof rec["policyName"] === "string" &&
    typeof rec["limit"] === "number" &&
    typeof rec["remaining"] === "number" &&
    typeof rec["windowSeconds"] === "number" &&
    typeof rec["resetSeconds"] === "number" &&
    typeof rec["resetAtMs"] === "number"
  )
}

export class AuthRateLimitStore extends Context.Service<
  AuthRateLimitStore,
  AuthRateLimitStoreApi
>()("openagents/AuthRateLimitStore") {
  static readonly makeMemory = (options?: {
    readonly maxEntries?: number | undefined
    readonly now?: (() => number) | undefined
  }): AuthRateLimitStoreApi => {
    const maxEntries = Math.max(64, options?.maxEntries ?? 10_000)
    const nowFn = options?.now ?? (() => Date.now())
    const startLimiter = createMemoryRateLimiter({ maxEntries, now: nowFn })
    const verifyBuckets = new Map<string, BucketEntry>()

    const pruneVerifyExpired = (nowMs: number): void => {
      for (const [k, entry] of verifyBuckets) {
        if (entry.resetAtMs <= nowMs) {
          verifyBuckets.delete(k)
        }
      }
      if (verifyBuckets.size > maxEntries) {
        const overflow = verifyBuckets.size - maxEntries
        let removed = 0
        for (const k of verifyBuckets.keys()) {
          verifyBuckets.delete(k)
          removed += 1
          if (removed >= overflow) break
        }
      }
    }

    const peekBucket = (
      key: string,
      policy: RateLimitPolicy,
      nowMs: number
    ): { readonly count: number; readonly resetAtMs: number; readonly resetSeconds: number } => {
      const windowMs = Math.max(1, policy.windowSeconds) * 1000
      const existing = verifyBuckets.get(key)
      if (!existing || existing.resetAtMs <= nowMs) {
        if (existing) verifyBuckets.delete(key)
        return {
          count: 0,
          resetAtMs: nowMs + windowMs,
          resetSeconds: Math.max(1, policy.windowSeconds)
        }
      }
      return {
        count: existing.count,
        resetAtMs: existing.resetAtMs,
        resetSeconds: Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000))
      }
    }

    const incrementBucket = (key: string, policy: RateLimitPolicy, nowMs: number): void => {
      const windowMs = Math.max(1, policy.windowSeconds) * 1000
      const existing = verifyBuckets.get(key)
      if (!existing || existing.resetAtMs <= nowMs) {
        if (verifyBuckets.size >= maxEntries) {
          pruneVerifyExpired(nowMs)
        }
        verifyBuckets.set(key, { count: 1, resetAtMs: nowMs + windowMs })
      } else {
        existing.count += 1
      }
    }

    return AuthRateLimitStore.of({
      mode: "memory",
      checkAndConsumeMagicStart: (email) =>
        Effect.sync(() => {
          const emailHash = hashNormalizedEmail(email)
          return startLimiter.consume(
            `magic-start:${emailHash}`,
            AUTH_MAGIC_START_EMAIL_RATE_LIMIT_POLICY
          )
        }),
      checkMagicVerifyAllowed: (email) =>
        Effect.sync(() => {
          const nowMs = nowFn()
          const emailHash = hashNormalizedEmail(email)
          const shortState = peekBucket(
            `magic-verify-10m:${emailHash}`,
            AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY,
            nowMs
          )
          const hourlyState = peekBucket(
            `magic-verify-fail:${emailHash}`,
            AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY,
            nowMs
          )
          if (hourlyState.count >= AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY.limit) {
            return {
              allowed: false,
              policy: AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY,
              remaining: 0,
              resetSeconds: hourlyState.resetSeconds,
              resetAtMs: hourlyState.resetAtMs
            }
          }
          if (shortState.count >= AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY.limit) {
            return {
              allowed: false,
              policy: AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY,
              remaining: 0,
              resetSeconds: shortState.resetSeconds,
              resetAtMs: shortState.resetAtMs
            }
          }
          const remainingShort = Math.max(
            0,
            AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY.limit - shortState.count
          )
          const remainingHourly = Math.max(
            0,
            AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY.limit - hourlyState.count
          )
          if (remainingHourly < remainingShort) {
            return {
              allowed: true,
              policy: AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY,
              remaining: remainingHourly,
              resetSeconds: hourlyState.resetSeconds,
              resetAtMs: hourlyState.resetAtMs
            }
          }
          return {
            allowed: true,
            policy: AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY,
            remaining: remainingShort,
            resetSeconds: shortState.resetSeconds,
            resetAtMs: shortState.resetAtMs
          }
        }),
      recordMagicVerifyFailure: (email) =>
        Effect.sync(() => {
          const nowMs = nowFn()
          const emailHash = hashNormalizedEmail(email)
          incrementBucket(
            `magic-verify-10m:${emailHash}`,
            AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY,
            nowMs
          )
          incrementBucket(
            `magic-verify-fail:${emailHash}`,
            AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY,
            nowMs
          )
        }),
      resetMagicVerify: (email) =>
        Effect.sync(() => {
          const emailHash = hashNormalizedEmail(email)
          verifyBuckets.delete(`magic-verify-10m:${emailHash}`)
          verifyBuckets.delete(`magic-verify-fail:${emailHash}`)
        })
    })
  }

  static readonly makeConvex = (config: AuthRateLimitConvexConfig): AuthRateLimitStoreApi => {
    const client = config.client
    const convexHttpUrl = (config.convexHttpUrl ?? "").trim().replace(/\/+$/, "")
    const convexInternalSecret = (config.convexInternalSecret ?? "").trim()
    const fetchFn = config.fetchImpl ?? globalThis.fetch
    const httpTimeoutMs =
      config.httpTimeoutMs !== undefined &&
      Number.isFinite(config.httpTimeoutMs) &&
      config.httpTimeoutMs > 0
        ? Math.floor(config.httpTimeoutMs)
        : DEFAULT_CONVEX_AUTH_RATE_LIMIT_HTTP_TIMEOUT_MS
    const nowFn = config.now
    const fallback = AuthRateLimitStore.makeMemory({ now: nowFn })

    const postConvexHttp = <T>(
      pathname: string,
      body: Record<string, unknown>
    ): Effect.Effect<T, RateLimitBackendError> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), httpTimeoutMs)
          try {
            const res = await fetchFn(`${convexHttpUrl}${pathname}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json",
                authorization: `Bearer ${convexInternalSecret}`,
                "x-oa-convex-secret": convexInternalSecret
              },
              body: JSON.stringify(body),
              signal: controller.signal
            })
            if (!res.ok) {
              throw new Error(`Convex HTTP ${pathname} failed (${res.status})`)
            }
            return (await res.json()) as T
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) =>
          new RateLimitBackendError({
            message: err instanceof Error ? err.message : String(err)
          })
      })

    const hasHttp = convexHttpUrl.length > 0 && convexInternalSecret.length > 0

    const invokeConvex = <T>(
      kind: "query" | "mutation",
      fnPath: string,
      httpPath: string,
      args: Record<string, unknown>
    ): Effect.Effect<T, RateLimitBackendError> => {
      if (client !== undefined) {
        const eff =
          kind === "query"
            ? client.query<T>(fnPath, args)
            : client.mutation<T>(fnPath, args)
        return eff.pipe(
          Effect.mapError((err) => new RateLimitBackendError({ message: err.message })),
          Effect.catch((primaryErr) =>
            hasHttp ? postConvexHttp<T>(httpPath, args) : Effect.fail(primaryErr)
          )
        )
      }
      if (hasHttp) {
        return postConvexHttp<T>(httpPath, args)
      }
      return Effect.fail(
        new RateLimitBackendError({ message: "Convex authRateLimits backend not configured" })
      )
    }

    const withNowArg = (args: Record<string, unknown>): Record<string, unknown> =>
      nowFn !== undefined ? { ...args, nowMs: Math.floor(nowFn()) } : args

    return AuthRateLimitStore.of({
      mode: "convex",
      checkAndConsumeMagicStart: (email) => {
        const emailHash = hashNormalizedEmail(email)
        return invokeConvex<ConvexAuthRateLimitDecisionWire>(
          "mutation",
          "authRateLimits:checkAndConsumeMagicStart",
          "/internal/auth-rate-limit/magic-start",
          withNowArg({
            emailHash,
            limit: AUTH_MAGIC_START_EMAIL_RATE_LIMIT_POLICY.limit,
            windowMs: AUTH_MAGIC_START_EMAIL_RATE_LIMIT_POLICY.windowSeconds * 1000
          })
        ).pipe(
          Effect.flatMap((wire) =>
            isValidWireDecision(wire)
              ? Effect.succeed(wireToRateLimitDecision(wire))
              : Effect.fail(new RateLimitBackendError({ message: "Malformed authRateLimits decision" }))
          ),
          Effect.catch((err) =>
            Effect.logWarning(
              `auth_rate_limit.magic_start_convex_fallback msg=${err.message}`
            ).pipe(Effect.andThen(fallback.checkAndConsumeMagicStart(email)))
          )
        )
      },
      checkMagicVerifyAllowed: (email) => {
        const emailHash = hashNormalizedEmail(email)
        return invokeConvex<ConvexAuthRateLimitDecisionWire>(
          "query",
          "authRateLimits:checkMagicVerifyAllowed",
          "/internal/auth-rate-limit/magic-verify/check",
          withNowArg({
            emailHash,
            shortLimit: AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY.limit,
            shortWindowMs: AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY.windowSeconds * 1000,
            hourlyLimit: AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY.limit,
            hourlyWindowMs: AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY.windowSeconds * 1000
          })
        ).pipe(
          Effect.flatMap((wire) =>
            isValidWireDecision(wire)
              ? Effect.succeed(wireToRateLimitDecision(wire))
              : Effect.fail(new RateLimitBackendError({ message: "Malformed authRateLimits decision" }))
          ),
          Effect.catch((err) =>
            Effect.logWarning(
              `auth_rate_limit.magic_verify_check_convex_fallback msg=${err.message}`
            ).pipe(Effect.andThen(fallback.checkMagicVerifyAllowed(email)))
          )
        )
      },
      recordMagicVerifyFailure: (email) => {
        const emailHash = hashNormalizedEmail(email)
        return invokeConvex<unknown>(
          "mutation",
          "authRateLimits:recordMagicVerifyFailure",
          "/internal/auth-rate-limit/magic-verify/fail",
          withNowArg({
            emailHash,
            shortLimit: AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY.limit,
            shortWindowMs: AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY.windowSeconds * 1000,
            hourlyLimit: AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY.limit,
            hourlyWindowMs: AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY.windowSeconds * 1000
          })
        ).pipe(
          Effect.asVoid,
          Effect.catch((err) =>
            Effect.logWarning(
              `auth_rate_limit.magic_verify_fail_convex_fallback msg=${err.message}`
            ).pipe(Effect.andThen(fallback.recordMagicVerifyFailure(email)))
          )
        )
      },
      resetMagicVerify: (email) => {
        const emailHash = hashNormalizedEmail(email)
        return invokeConvex<unknown>(
          "mutation",
          "authRateLimits:resetMagicVerify",
          "/internal/auth-rate-limit/magic-verify/reset",
          { emailHash }
        ).pipe(
          Effect.asVoid,
          Effect.catch((err) =>
            Effect.logWarning(
              `auth_rate_limit.magic_verify_reset_convex_fallback msg=${err.message}`
            ).pipe(Effect.andThen(fallback.resetMagicVerify(email)))
          )
        )
      }
    })
  }

  static readonly layerMemory: Layer.Layer<AuthRateLimitStore> = Layer.sync(
    AuthRateLimitStore,
    () => AuthRateLimitStore.makeMemory()
  )

  static readonly layerConvex = (
    config: AuthRateLimitConvexConfig
  ): Layer.Layer<AuthRateLimitStore> =>
    Layer.sync(AuthRateLimitStore, () => AuthRateLimitStore.makeConvex(config))

  static readonly layerFromEnv: Layer.Layer<AuthRateLimitStore> = Layer.unwrap(
    Effect.sync(() => {
      const convexEnv = resolveConvexAdminEnv()
      const convexHttpUrl = (
        process.env["OA_CONVEX_HTTP_URL"] ??
        process.env["CONVEX_SITE_URL"] ??
        process.env["VITE_CONVEX_SITE_URL"] ??
        ""
      )
        .trim()
        .replace(/\/+$/, "")
      const convexInternalSecret = (process.env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim()
      if (convexEnv !== null || (convexHttpUrl.length > 0 && convexInternalSecret.length > 0)) {
        return AuthRateLimitStore.layerConvex({
          ...(convexEnv !== null ? { client: ConvexAdminClient.make(convexEnv) } : {}),
          ...(convexHttpUrl.length > 0 ? { convexHttpUrl } : {}),
          ...(convexInternalSecret.length > 0 ? { convexInternalSecret } : {})
        })
      }
      return AuthRateLimitStore.layerMemory
    })
  )
}
