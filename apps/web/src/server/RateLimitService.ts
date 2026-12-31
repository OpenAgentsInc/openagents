import { createHash } from "node:crypto"
import { Db, type DbApi } from "@openagentsinc/server-core/server"
import { Context, Data, Effect, Layer } from "effect"
import {
  makeD1AuthRepository,
  makeLazySqliteMemoryDb,
  normalizeClientRateLimitKey,
  resolveD1DbRuntimeFromEnv
} from "./domains/d1-accounts-billing/index.ts"

/**
 * In-process fixed-window HTTP rate limiter emitting standard IETF RateLimit headers,
 * plus distributed Effuse SQL-backed `AuthRateLimitStore` (`auth_rate_limits`) for OTP
 * magic-start / magic-verify counters and IPv6 `/64` prefix-normalized client buckets
 * that outlive serverless cold starts and IPv6 host rotation (`#15131`).
 */

export class RateLimitBackendError extends Data.TaggedError("RateLimitBackendError")<{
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
  return normalizeClientRateLimitKey(first)
}

/**
 * Extracts a stable client identifier from proxy forwarding headers (`x-vercel-forwarded-for`,
 * `x-forwarded-for`, `cf-connecting-ip`, `x-real-ip`), normalizing IPv6 addresses to their
 * `/64` routing prefix via Effuse `normalizeRateLimitIp` and falling back to `"local"`.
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
 * Creates a bounded in-memory fixed-window rate limiter for fast per-isolate HTTP headers.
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
  readonly mode: "effuse_db" | "memory" | "convex"
  readonly checkAndConsumeMagicStart: (email: string) => Effect.Effect<RateLimitDecision>
  readonly checkMagicVerifyAllowed: (email: string) => Effect.Effect<RateLimitDecision>
  readonly recordMagicVerifyFailure: (email: string) => Effect.Effect<void>
  readonly resetMagicVerify: (email: string) => Effect.Effect<void>
  readonly checkAndConsumeIpBucket?: (
    rawIp: string | null | undefined,
    scope: string,
    policy: RateLimitPolicy
  ) => Effect.Effect<RateLimitDecision>
}

export interface AuthRateLimitEffuseDbConfig {
  readonly db: DbApi
  readonly mode?: AuthRateLimitStoreApi["mode"] | undefined
  readonly now?: (() => number) | undefined
}

export class AuthRateLimitStore extends Context.Service<
  AuthRateLimitStore,
  AuthRateLimitStoreApi
>()("openagents/AuthRateLimitStore") {
  static readonly makeEffuseDb = (config: AuthRateLimitEffuseDbConfig): AuthRateLimitStoreApi => {
    const repo = makeD1AuthRepository({
      db: config.db,
      now: config.now
    })
    const mode = config.mode ?? "effuse_db"
    let fallbackStore: AuthRateLimitStoreApi | null = null
    const getTransientFallback = (): AuthRateLimitStoreApi => {
      if (!fallbackStore) {
        fallbackStore = AuthRateLimitStore.makeEffuseDb({
          db: makeLazySqliteMemoryDb(),
          mode: "memory",
          now: config.now
        })
      }
      return fallbackStore
    }

    return AuthRateLimitStore.of({
      mode,
      checkAndConsumeMagicStart: (email) =>
        repo
          .checkAndConsumeMagicStart(
            hashNormalizedEmail(email),
            AUTH_MAGIC_START_EMAIL_RATE_LIMIT_POLICY
          )
          .pipe(
            Effect.catch((err) =>
              mode === "memory"
                ? Effect.die(err)
                : Effect.logWarning(
                    `auth_rate_limit.magic_start_db_fallback msg=${err.message}`
                  ).pipe(Effect.andThen(getTransientFallback().checkAndConsumeMagicStart(email)))
            )
          ),
      checkMagicVerifyAllowed: (email) =>
        repo
          .checkMagicVerifyAllowed(
            hashNormalizedEmail(email),
            AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY,
            AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY
          )
          .pipe(
            Effect.catch((err) =>
              mode === "memory"
                ? Effect.die(err)
                : Effect.logWarning(
                    `auth_rate_limit.magic_verify_check_db_fallback msg=${err.message}`
                  ).pipe(Effect.andThen(getTransientFallback().checkMagicVerifyAllowed(email)))
            )
          ),
      recordMagicVerifyFailure: (email) =>
        repo
          .recordMagicVerifyFailure(
            hashNormalizedEmail(email),
            AUTH_MAGIC_VERIFY_EMAIL_RATE_LIMIT_POLICY,
            AUTH_MAGIC_VERIFY_EMAIL_HOURLY_RATE_LIMIT_POLICY
          )
          .pipe(
            Effect.catch((err) =>
              mode === "memory"
                ? Effect.die(err)
                : Effect.logWarning(
                    `auth_rate_limit.magic_verify_fail_db_fallback msg=${err.message}`
                  ).pipe(Effect.andThen(getTransientFallback().recordMagicVerifyFailure(email)))
            )
          ),
      resetMagicVerify: (email) =>
        repo.resetMagicVerify(hashNormalizedEmail(email)).pipe(
          Effect.catch((err) =>
            mode === "memory"
              ? Effect.die(err)
              : Effect.logWarning(
                  `auth_rate_limit.magic_verify_reset_db_fallback msg=${err.message}`
                ).pipe(Effect.andThen(getTransientFallback().resetMagicVerify(email)))
          )
        ),
      checkAndConsumeIpBucket: (rawIp, scope, policy) =>
        repo.consumeClientIpBucket(rawIp, scope, policy).pipe(
          Effect.catch((err) =>
            mode === "memory"
              ? Effect.die(err)
              : Effect.logWarning(
                  `auth_rate_limit.ip_bucket_db_fallback msg=${err.message}`
                ).pipe(
                  Effect.andThen(
                    getTransientFallback().checkAndConsumeIpBucket!(rawIp, scope, policy)
                  )
                )
          )
        )
    })
  }

  static readonly makeMemory = (options?: {
    readonly maxEntries?: number | undefined
    readonly now?: (() => number) | undefined
  }): AuthRateLimitStoreApi =>
    AuthRateLimitStore.makeEffuseDb({
      db: makeLazySqliteMemoryDb(),
      mode: "memory",
      now: options?.now
    })

  static readonly layerEffuseDb = (
    options?: {
      readonly now?: (() => number) | undefined
    }
  ): Layer.Layer<AuthRateLimitStore, never, Db> =>
    Layer.effect(
      AuthRateLimitStore,
      Effect.map(Db, (db) =>
        AuthRateLimitStore.makeEffuseDb({
          db,
          mode: db.dialect === "sqlite" ? "memory" : "effuse_db",
          now: options?.now
        })
      )
    )

  static readonly layerMemory: Layer.Layer<AuthRateLimitStore> = Layer.sync(
    AuthRateLimitStore,
    () => AuthRateLimitStore.makeMemory()
  )

  static readonly layerFromEnv: Layer.Layer<AuthRateLimitStore> = Layer.effect(
    AuthRateLimitStore,
    Effect.gen(function* () {
      const resolved = yield* resolveD1DbRuntimeFromEnv.pipe(Effect.orDie)
      return AuthRateLimitStore.makeEffuseDb({
        db: resolved.db,
        mode: resolved.mode
      })
    })
  )
}
