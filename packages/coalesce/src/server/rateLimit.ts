/**
 * IPv6 `/64` Network-Prefix Normalized Rate Limiting (`normalizeRateLimitIp`)
 * & Multi-Bucket Sliding/Fixed-Window Throttles (`#15085`, `docs/rate-limiting.md`).
 */
import * as net from "node:net"
import { Clock, Context, Duration, Effect, Layer, Option, Schema } from "effect"
import { Telemetry } from "./telemetry.js"

export class RateLimitExceededError extends Schema.TaggedError<RateLimitExceededError>()(
  "RateLimitExceededError",
  {
    limiter: Schema.String,
    limit: Schema.Number,
    remaining: Schema.Number,
    retryAfterSec: Schema.Number,
    message: Schema.String
  }
) {}

function parseIpv4DottedQuad(input: string): string | null {
  const parts = input.split(".")
  if (parts.length !== 4) return null
  const nums: Array<number> = []
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null
    const n = Number(part)
    if (!Number.isInteger(n) || n < 0 || n > 255) return null
    nums.push(n)
  }
  return nums.join(".")
}

/**
 * Expands a valid IPv6 address (excluding `%zone` and `[brackets]`) into 8 16-bit unsigned hextets.
 */
export function expandIpv6Hextets(rawIpv6: string): ReadonlyArray<number> | null {
  let addr = rawIpv6.trim().toLowerCase()
  const zoneIdx = addr.indexOf("%")
  if (zoneIdx >= 0) {
    addr = addr.slice(0, zoneIdx)
  }
  if (net.isIPv6(addr) === false) {
    return null
  }

  // Handle embedded trailing IPv4 quad (e.g. ::ffff:198.51.100.7)
  const lastColon = addr.lastIndexOf(":")
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes(".")) {
    const v4Part = parseIpv4DottedQuad(addr.slice(lastColon + 1))
    if (v4Part === null) return null
    const octets = v4Part.split(".").map(Number)
    const hi = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0)
    const lo = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0)
    addr = `${addr.slice(0, lastColon)}:${hi.toString(16)}:${lo.toString(16)}`
  }

  const doubleColonParts = addr.split("::")
  if (doubleColonParts.length > 2) return null

  const parseSide = (side: string): ReadonlyArray<number> | null => {
    if (side.length === 0) return []
    const groups = side.split(":")
    const vals: Array<number> = []
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null
      vals.push(Number.parseInt(g, 16))
    }
    return vals
  }

  if (doubleColonParts.length === 1) {
    const full = parseSide(doubleColonParts[0] ?? "")
    return full !== null && full.length === 8 ? full : null
  }

  const left = parseSide(doubleColonParts[0] ?? "")
  const right = parseSide(doubleColonParts[1] ?? "")
  if (left === null || right === null) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  const combined: Array<number> = [...left]
  for (let i = 0; i < missing; i++) {
    combined.push(0)
  }
  for (const r of right) {
    combined.push(r)
  }
  return combined.length === 8 ? combined : null
}

function stripHostBracketsAndPort(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "127.0.0.1"
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]")
    if (closeIdx > 1) {
      return trimmed.slice(1, closeIdx)
    }
  }
  // Single colon with IPv4:port -> strip :port
  const firstColon = trimmed.indexOf(":")
  const lastColon = trimmed.lastIndexOf(":")
  if (firstColon > 0 && firstColon === lastColon && trimmed.includes(".")) {
    return trimmed.slice(0, firstColon)
  }
  return trimmed
}

/**
 * Canonicalizes client IP addresses for rate-limit buckets:
 * - IPv4 (`203.0.113.42`) & IPv4-mapped IPv6 (`::ffff:198.51.100.7`) -> `"198.51.100.7"`
 * - IPv6 loopback (`::1`) -> `"::1"`
 * - Any other IPv6 address -> 4-digit lowercase hex `/64` network prefix:
 *   `normalizeRateLimitIp("2001:db8:abcd:1234:5678:90ab:cdef:0001") === "2001:0db8:abcd:1234::/64"`
 *   preventing host-bit rotation bypasses inside residential/cloud `/64` allocations!
 */
export function normalizeRateLimitIp(rawIp: string): string {
  const clean = stripHostBracketsAndPort(rawIp)
  const v4 = parseIpv4DottedQuad(clean)
  if (v4 !== null) {
    return v4
  }
  const hextets = expandIpv6Hextets(clean)
  if (hextets === null) {
    return "unknown"
  }
  const h0 = hextets[0] ?? 0
  const h1 = hextets[1] ?? 0
  const h2 = hextets[2] ?? 0
  const h3 = hextets[3] ?? 0
  const h4 = hextets[4] ?? 0
  const h5 = hextets[5] ?? 0
  const h6 = hextets[6] ?? 0
  const h7 = hextets[7] ?? 0

  // IPv6 loopback ::1
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 1) {
    return "::1"
  }
  // IPv6 unspecified ::
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 0) {
    return "::"
  }
  // IPv4-mapped IPv6 ::ffff:w.x.y.z
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    const a = (h6 >> 8) & 0xff
    const b = h6 & 0xff
    const c = (h7 >> 8) & 0xff
    const d = h7 & 0xff
    return `${a}.${b}.${c}.${d}`
  }

  const prefix = [h0, h1, h2, h3]
    .map((group) => group.toString(16).padStart(4, "0"))
    .join(":")
  return `${prefix}::/64`
}

export interface RateLimitWindowRule {
  readonly key: string
  readonly maxAttempts: number
  readonly windowMs: number
}

export interface RateLimiterRequestView {
  readonly request: {
    readonly ip: () => string
    readonly header: (name: string) => string | undefined
    readonly method: string
    readonly path: string
  }
  readonly body: unknown
  readonly auth: {
    readonly actorIdOrUndefined: () => string | undefined
  }
}

export interface NamedRateLimiter<Ctx = RateLimiterRequestView> {
  readonly _kind: "CoalesceNamedRateLimiter"
  readonly name: string
  readonly resolveRules: (ctx: Ctx) => RateLimitWindowRule | ReadonlyArray<RateLimitWindowRule>
}

export interface RateLimitDecision {
  readonly allowed: boolean
  readonly limit: number
  readonly remaining: number
  readonly retryAfterSec: number
}

interface BucketWindowState {
  readonly count: number
  readonly resetAtMs: number
}

export interface RateLimitApi {
  readonly consumeRule: (
    limiterName: string,
    rule: RateLimitWindowRule
  ) => Effect.Effect<RateLimitDecision>
  readonly consumeRules: (
    limiterName: string,
    rules: ReadonlyArray<RateLimitWindowRule>
  ) => Effect.Effect<void, RateLimitExceededError>
  readonly attempt: <A, E, R>(
    key: string,
    maxAttempts: number,
    window: Duration.Input,
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | RateLimitExceededError, R>
  readonly resetKey: (key: string) => Effect.Effect<void>
  readonly resetAll: Effect.Effect<void>
}

export class RateLimit extends Context.Service<RateLimit, RateLimitApi>()(
  "@openagentsinc/coalesce/server/RateLimit"
) {
  static readonly perWindow = (options: {
    readonly key: string
    readonly maxAttempts: number
    readonly window: Duration.Input
  }): RateLimitWindowRule => ({
    key: options.key,
    maxAttempts: Math.max(1, Math.trunc(options.maxAttempts)),
    windowMs: Math.max(1, Duration.toMillis(Duration.fromInputUnsafe(options.window)))
  })

  static readonly define = <Ctx = RateLimiterRequestView>(
    name: string,
    resolveRules: (ctx: Ctx) => RateLimitWindowRule | ReadonlyArray<RateLimitWindowRule>
  ): NamedRateLimiter<Ctx> => ({
    _kind: "CoalesceNamedRateLimiter",
    name,
    resolveRules
  })

  static readonly memoryLayer = (): Layer.Layer<RateLimit> => {
    const buckets = new Map<string, BucketWindowState>()

    const consumeRule: RateLimitApi["consumeRule"] = Effect.fn("RateLimit.consumeRule")(
      function* (limiterName, rule) {
        const nowMs = yield* Clock.currentTimeMillis
        const decision = yield* Effect.sync((): RateLimitDecision => {
          const existing = buckets.get(rule.key)
          if (!existing || nowMs >= existing.resetAtMs) {
            const resetAtMs = nowMs + rule.windowMs
            buckets.set(rule.key, { count: 1, resetAtMs })
            return {
              allowed: true,
              limit: rule.maxAttempts,
              remaining: Math.max(0, rule.maxAttempts - 1),
              retryAfterSec: Math.max(1, Math.ceil(rule.windowMs / 1_000))
            }
          }
          if (existing.count >= rule.maxAttempts) {
            const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1_000))
            return {
              allowed: false,
              limit: rule.maxAttempts,
              remaining: 0,
              retryAfterSec
            }
          }
          const nextCount = existing.count + 1
          buckets.set(rule.key, { count: nextCount, resetAtMs: existing.resetAtMs })
          return {
            allowed: true,
            limit: rule.maxAttempts,
            remaining: Math.max(0, rule.maxAttempts - nextCount),
            retryAfterSec: Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1_000))
          }
        })

        const telOpt = yield* Effect.serviceOption(Telemetry)
        if (Option.isSome(telOpt) && !decision.allowed) {
          // Scrubbed `key` via Telemetry 34-field policy — never raw email/IP!
          yield* telOpt.value.emit({
            event: "rate_limit.exceeded",
            action: limiterName,
            key: rule.key,
            status: 429
          })
        }
        return decision
      }
    )

    const consumeRules: RateLimitApi["consumeRules"] = Effect.fn("RateLimit.consumeRules")(
      function* (limiterName, rules) {
        for (const rule of rules) {
          const dec = yield* consumeRule(limiterName, rule)
          if (!dec.allowed) {
            return yield* new RateLimitExceededError({
              limiter: limiterName,
              limit: dec.limit,
              remaining: 0,
              retryAfterSec: dec.retryAfterSec,
              message: "Too many requests."
            })
          }
        }
      }
    )

    return Layer.succeed(
      RateLimit,
      RateLimit.of({
        consumeRule,
        consumeRules,
        attempt: (key, maxAttempts, window, effect) =>
          Effect.gen(function* () {
            yield* consumeRules("programmatic", [
              RateLimit.perWindow({ key, maxAttempts, window })
            ])
            return yield* effect
          }),
        resetKey: (key) =>
          Effect.sync(() => {
            buckets.delete(key)
          }),
        resetAll: Effect.sync(() => {
          buckets.clear()
        })
      })
    )
  }

  static readonly layer = RateLimit.memoryLayer
}
