/*
 * Composable Effect v4 `Schedule` & retry policy for LLM model calls.
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/model-retry.ts:1-144`,
 * MIT License, Copyright (c) 2025 opencode).
 */

import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Pull from "effect/Pull"
import * as Schedule from "effect/Schedule"

export type ModelRetryReason =
  | {
      readonly _tag: "RateLimit"
      readonly message: string
      readonly retryAfterMs?: number | undefined
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  | {
      readonly _tag: "Provider"
      readonly message: string
      readonly retryAfterMs?: number | undefined
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  | {
      readonly _tag: "Network"
      readonly message: string
      readonly code?: string | undefined
      readonly delivery?: "not-sent" | "unknown" | undefined
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  | {
      readonly _tag: "Timeout"
      readonly message: string
    }
  | {
      readonly _tag: "NonRetryable"
      readonly message: string
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }

export interface ModelRetryCause {
  readonly reason: ModelRetryReason
  readonly isRetryable: boolean
}

export interface ModelRetryInput {
  readonly cause: ModelRetryCause
  readonly retry: boolean
}

export interface ModelRetryDecision {
  readonly attempt: number
  readonly delay: number
  readonly retry: boolean
}

export interface ModelRetryPolicyOptions {
  /** Maximum retries on the general schedule (`0` disables all retries, including unreachable). Default: `10`. */
  readonly maxRetries?: number | undefined
  /** Initial exponential backoff delay in milliseconds. Default: `2_000`. */
  readonly baseDelayMs?: number | undefined
  /** Maximum per-gap exponential backoff delay in milliseconds (before `Retry-After` floor). Default: `10_000`. */
  readonly maxDelayMs?: number | undefined
  /** Hard ceiling on provider-requested `Retry-After` / `retry-after-ms` delays. Default: `15 minutes` (`900_000` ms). */
  readonly maxRetryAfterMs?: number | undefined
  /** Maximum retries for `Timeout` failures before giving up. Default: `3`. */
  readonly maxTimeoutRetries?: number | undefined
  /** Whether unreachable DNS/route errors (`ENOTFOUND`, `EAI_AGAIN`, `ENETUNREACH`, `EHOSTUNREACH`, `ENETDOWN`) use the 1-hour unreachable budget when `maxRetries > 0`. Default: `true`. */
  readonly enableUnreachableWindow?: boolean | undefined
}

/** Bound provider-requested delays so a hostile or buggy `Retry-After` cannot stall a call for hours. */
export const RETRY_AFTER_MAX_MS = Duration.toMillis("15 minutes")

export const DEFAULT_BASE_DELAY_MS = 2_000
export const DEFAULT_MAX_DELAY_MS = 10_000
export const DEFAULT_MAX_RETRIES = 10
export const MAX_TIMEOUT_RETRIES = 3
export const ONE_SHOT_RETRIES = 3

export const UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN"
])
export const UNREACHABLE_WINDOW = Duration.hours(1)
export const UNREACHABLE_GAP_MAX_MS = 30_000

export const NOT_SENT_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN"
])

export const RETRYABLE_HTTP_STATUSES: ReadonlySet<number> = new Set([
  408, 409, 429, 500, 502, 503, 504, 529
])

export const OVERLOAD_HTTP_STATUSES: ReadonlySet<number> = new Set([429, 503, 529])

const CERTIFICATE_FAILURE_RE =
  /(?:ERR_CERT_|ERR_TLS_CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_SIGNATURE_FAILURE|CERT_REVOKED|HOSTNAME_MISMATCH|UNKNOWN_CA|certificate verify failed|self[ -]signed certificate)/i

/** Whether a failure is TLS/certificate validation that another attempt cannot fix. */
export const isCertificateFailureText = (text: string): boolean => CERTIFICATE_FAILURE_RE.test(text)

/** Whether a `ModelRetryReason` is a permanent TLS/certificate validation failure. */
export const isCertificateFailure = (reason: ModelRetryReason): boolean =>
  reason._tag === "Network" &&
  CERTIFICATE_FAILURE_RE.test(`${reason.code ?? ""} ${reason.message}`)

/** Whether the failure says this machine has no network path to the provider's host. */
export const isUnreachable = (error: ModelRetryCause): boolean =>
  error.reason._tag === "Network" &&
  error.reason.code !== undefined &&
  UNREACHABLE_CODES.has(error.reason.code)

export function isRetryableHttpStatus(status: number | undefined): boolean {
  return status !== undefined && RETRYABLE_HTTP_STATUSES.has(status)
}

export function isOverloadHttpStatus(status: number | undefined): boolean {
  return status !== undefined && OVERLOAD_HTTP_STATUSES.has(status)
}

export function extractNetworkErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined
  const rec = err as { readonly code?: unknown; readonly cause?: unknown }
  if (typeof rec.code === "string" && rec.code.trim().length > 0) {
    const trimmed = rec.code.trim()
    if (trimmed === "ConnectionRefused") return "ECONNREFUSED"
    if (trimmed === "ConnectionClosed") return "ECONNRESET"
    return trimmed
  }
  if (typeof rec.cause === "object" && rec.cause !== null) {
    const inner = (rec.cause as { readonly code?: unknown }).code
    if (typeof inner === "string" && inner.trim().length > 0) {
      const trimmed = inner.trim()
      if (trimmed === "ConnectionRefused") return "ECONNREFUSED"
      if (trimmed === "ConnectionClosed") return "ECONNRESET"
      return trimmed
    }
  }
  if (err instanceof Error) {
    const codeMatch =
      /\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR_SOCKET|ERR_TLS_CERT_[A-Z0-9_]+|ERR_CERT_[A-Z0-9_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_SIGNATURE_FAILURE|CERT_REVOKED|HOSTNAME_MISMATCH|UNKNOWN_CA)\b/.exec(
        `${err.name} ${err.message}`
      )
    if (codeMatch?.[1]) return codeMatch[1]
    if (/unable to connect|connection refused/i.test(err.message)) return "ECONNREFUSED"
  }
  return undefined
}

export function isRetryableNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.name === "AbortError") return false
  const code = extractNetworkErrorCode(err) ?? ""
  const causeMsg =
    typeof (err as { readonly cause?: unknown }).cause === "object" &&
    (err as { readonly cause?: unknown }).cause !== null &&
    "message" in ((err as { readonly cause: object }).cause)
      ? String(((err as { readonly cause: { readonly message?: unknown } }).cause).message ?? "")
      : ""
  const combined = `${err.name} ${err.message} ${code} ${causeMsg}`
  if (isCertificateFailureText(combined)) return false
  return /ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|ConnectionRefused|ConnectionClosed|unable to connect|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ENETDOWN|UND_ERR_SOCKET|fetch failed|network|socket hang up/i.test(
    combined
  )
}

/**
 * Parse standard HTTP `Retry-After` (delta-seconds or HTTP-date), capped at `maxRetryAfterMs`
 * (defaults to `RETRY_AFTER_MAX_MS` = 15 minutes).
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
  maxRetryAfterMs: number = RETRY_AFTER_MAX_MS
): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (trimmed.length === 0) return undefined
  const cap = Math.max(0, maxRetryAfterMs)
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number.parseFloat(trimmed)
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(cap, Math.round(secs * 1000))
    }
    return undefined
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.min(cap, Math.max(0, dateMs - nowMs))
  }
  return undefined
}

/**
 * Parse provider retry delay from HTTP headers, checking `retry-after-ms` (numeric ms)
 * first, then standard `retry-after` (seconds or HTTP-date), capped at `maxRetryAfterMs` (15m).
 */
export function parseRetryAfterHeaders(
  headers: Headers | Readonly<Record<string, string | undefined>> | undefined,
  nowMs: number = Date.now(),
  maxRetryAfterMs: number = RETRY_AFTER_MAX_MS
): number | undefined {
  if (!headers) return undefined
  const cap = Math.max(0, maxRetryAfterMs)
  const getHeader = (name: string): string | undefined => {
    if (headers instanceof Headers) {
      return headers.get(name) ?? undefined
    }
    const lower = name.toLowerCase()
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return v
    }
    return undefined
  }

  const rawMs = getHeader("retry-after-ms")?.trim()
  if (rawMs && /^-?\d+(?:\.\d+)?$/.test(rawMs)) {
    const parsedMs = Number.parseFloat(rawMs)
    if (Number.isFinite(parsedMs) && parsedMs >= 0) {
      return Math.min(cap, Math.ceil(parsedMs))
    }
  }

  return parseRetryAfterMs(getHeader("retry-after"), nowMs, cap)
}

const extractRetryAfter = (input: ModelRetryInput, maxRetryAfterMs: number): number | undefined => {
  if (input.cause.reason._tag === "RateLimit" || input.cause.reason._tag === "Provider") {
    return input.cause.reason.retryAfterMs === undefined
      ? undefined
      : Math.min(Math.max(0, input.cause.reason.retryAfterMs), maxRetryAfterMs)
  }
  return undefined
}

/**
 * Build the bounded exponential + jittered + `Retry-After`-aware Effect `Schedule`.
 */
export function makeSchedule(options: ModelRetryPolicyOptions = {}) {
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES))
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS)
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS)
  const maxRetryAfterMs = Math.max(0, options.maxRetryAfterMs ?? RETRY_AFTER_MAX_MS)

  return Schedule.max([
    Schedule.min([
      Schedule.exponential(Duration.millis(baseDelayMs)),
      Schedule.spaced(Duration.millis(maxDelayMs))
    ]),
    Schedule.recurs(maxRetries)
  ]).pipe(
    Schedule.jittered,
    Schedule.setInputType<ModelRetryInput>(),
    Schedule.modifyDelay(({ input, duration: delay }) => {
      const minimum = extractRetryAfter(input, maxRetryAfterMs)
      const effective =
        minimum === undefined ? delay : Duration.max(delay, Duration.millis(minimum))
      return Effect.succeed(Duration.millis(Math.ceil(Duration.toMillis(effective))))
    })
  )
}

/** Default OpenCode retry schedule: exponential from 2s capped at 10s per gap for 10 retries, honoring `Retry-After` up to 15m. */
export const schedule = makeSchedule()

export const unreachableSchedule = Schedule.max([
  Schedule.min([
    Schedule.exponential("2 seconds"),
    Schedule.spaced(Duration.millis(UNREACHABLE_GAP_MAX_MS))
  ]),
  Schedule.during(UNREACHABLE_WINDOW)
]).pipe(
  Schedule.jittered,
  Schedule.setInputType<ModelRetryInput>(),
  // Jitter scales the capped gap by up to 1.2, so cap it again after.
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(
      Duration.millis(Math.min(Math.ceil(Duration.toMillis(duration)), UNREACHABLE_GAP_MAX_MS))
    )
  )
)

/**
 * Create a stateful per-call Effect retry decision policy backed by `Schedule.toStep`
 * and `Clock.currentTimeMillis` (deterministic under `TestClock`).
 */
export const makePolicy = (options: ModelRetryPolicyOptions = {}) =>
  Effect.gen(function* () {
    const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES))
    const maxTimeoutRetries = Math.max(
      0,
      Math.floor(options.maxTimeoutRetries ?? MAX_TIMEOUT_RETRIES)
    )
    const useUnreachableWindow = options.enableUnreachableWindow !== false && maxRetries > 0
    const step = yield* Schedule.toStep(makeSchedule(options))
    const unreachable = yield* Schedule.toStep(unreachableSchedule)
    let attempt = 1
    let timeouts = 0

    return (input: ModelRetryInput): Effect.Effect<ModelRetryDecision | undefined> =>
      Effect.gen(function* () {
        if (isCertificateFailure(input.cause.reason)) return undefined
        if (maxRetries <= 0) return undefined
        const now = yield* Clock.currentTimeMillis
        const activeStep =
          input.retry && useUnreachableWindow && isUnreachable(input.cause) ? unreachable : step
        const next = yield* activeStep(now, input).pipe(
          Pull.catchDone(() => Effect.succeed(undefined))
        )
        if (!next) return undefined
        const [, duration] = next
        attempt += 1
        if (input.cause.reason._tag === "Timeout") timeouts += 1
        return {
          attempt,
          delay: Math.ceil(Duration.toMillis(duration)),
          retry: input.retry && timeouts <= maxTimeoutRetries
        }
      })
  })

/** Default OpenCode retry policy effect. */
export const policy = makePolicy()

/** Retry a buffered model call from scratch; failed attempts never contribute to its returned output. */
export const retry = <A, E extends ModelRetryCause, R>(
  effect: Effect.Effect<A, E, R>,
  options?: ModelRetryPolicyOptions
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const decide = yield* makePolicy(options)
    while (true) {
      const result = yield* Effect.result(effect)
      if (result._tag === "Success") return result.success
      const decision = yield* decide({
        cause: result.failure,
        retry: result.failure.isRetryable
      })
      if (!decision?.retry) return yield* Effect.fail(result.failure)
      yield* Effect.sleep(Duration.millis(decision.delay))
    }
  })

export const notRun = (error: ModelRetryCause): boolean => {
  const reason = error.reason
  if (
    "headers" in reason &&
    reason.headers !== undefined &&
    "status" in reason &&
    reason.status !== undefined &&
    reason.status >= 400
  ) {
    const hint =
      reason.headers["x-should-retry"] ??
      Object.entries(reason.headers).find(([k]) => k.toLowerCase() === "x-should-retry")?.[1]
    if (hint === "true" || hint === "false") return hint === "true"
  }
  if (reason._tag === "RateLimit") return true
  if (reason._tag === "Provider") return reason.status === 503 || reason.status === 529
  if (reason._tag === "Network") {
    if (isCertificateFailure(reason)) return false
    return (
      reason.delivery === "not-sent" ||
      (reason.code !== undefined && NOT_SENT_CODES.has(reason.code))
    )
  }
  return false
}

/** Retry a one-shot call only when the provider clearly didn't run it: rate limits, overload, unreachable hosts. */
export const retryOneShot = <A, E extends ModelRetryCause, R>(
  effect: Effect.Effect<A, E, R>,
  options?: ModelRetryPolicyOptions
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const decide = yield* makePolicy(options)
    const maxOneShot =
      options?.maxRetries !== undefined
        ? Math.min(ONE_SHOT_RETRIES, Math.max(0, Math.floor(options.maxRetries)))
        : ONE_SHOT_RETRIES
    let retries = 0
    while (true) {
      const result = yield* Effect.result(effect)
      if (result._tag === "Success") return result.success
      const decision = yield* decide({
        cause: result.failure,
        retry: notRun(result.failure)
      })
      if (!decision?.retry || retries >= maxOneShot) {
        return yield* Effect.fail(result.failure)
      }
      retries += 1
      yield* Effect.sleep(Duration.millis(decision.delay))
    }
  })

/**
 * Convert an HTTP status + headers into a structured {@link ModelRetryCause}.
 */
export function classifyHttpRetryCause(input: {
  readonly status: number
  readonly message: string
  readonly headers?: Headers | Readonly<Record<string, string | undefined>> | undefined
  readonly nowMs?: number | undefined
  readonly maxRetryAfterMs?: number | undefined
}): ModelRetryCause {
  const retryAfterMs = parseRetryAfterHeaders(
    input.headers,
    input.nowMs,
    input.maxRetryAfterMs ?? RETRY_AFTER_MAX_MS
  )
  const headerRecord: Record<string, string> = {}
  if (input.headers instanceof Headers) {
    input.headers.forEach((value, key) => {
      headerRecord[key.toLowerCase()] = value
    })
  } else if (input.headers) {
    for (const [k, v] of Object.entries(input.headers)) {
      if (v !== undefined) headerRecord[k.toLowerCase()] = v
    }
  }
  const hasHeaders = Object.keys(headerRecord).length > 0

  if (input.status === 429) {
    return {
      isRetryable: true,
      reason: {
        _tag: "RateLimit",
        message: input.message,
        status: input.status,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(hasHeaders ? { headers: headerRecord } : {})
      }
    }
  }
  if (isRetryableHttpStatus(input.status)) {
    return {
      isRetryable: true,
      reason: {
        _tag: "Provider",
        message: input.message,
        status: input.status,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(hasHeaders ? { headers: headerRecord } : {})
      }
    }
  }
  return {
    isRetryable: false,
    reason: {
      _tag: "NonRetryable",
      message: input.message,
      status: input.status,
      ...(hasHeaders ? { headers: headerRecord } : {})
    }
  }
}

/**
 * Convert a network/fetch exception into a structured {@link ModelRetryCause}.
 */
export function classifyNetworkRetryCause(err: unknown): ModelRetryCause {
  const message = err instanceof Error ? err.message : String(err)
  const code = extractNetworkErrorCode(err)
  const reason: ModelRetryReason = {
    _tag: "Network",
    message,
    ...(code !== undefined ? { code } : {}),
    ...(code !== undefined && NOT_SENT_CODES.has(code) ? { delivery: "not-sent" } : {})
  }
  return {
    reason,
    isRetryable: !isCertificateFailure(reason) && isRetryableNetworkError(err)
  }
}

/**
 * Pure helper computing a single retry delay (in milliseconds) honoring `Retry-After` /
 * `retry-after-ms` up to `RETRY_AFTER_MAX_MS` (15 minutes).
 */
export function computeRetryDelayMs(
  attempt: number,
  options: {
    readonly retryAfterMs?: number | undefined
    readonly baseDelayMs?: number | undefined
    readonly maxDelayMs?: number | undefined
    readonly maxRetryAfterMs?: number | undefined
    readonly jitterFactor?: number | undefined
  } = {}
): number {
  const base = Math.max(0, options.baseDelayMs ?? 500)
  const cap = Math.max(base, options.maxDelayMs ?? 32_000)
  const retryAfterCap = Math.max(0, options.maxRetryAfterMs ?? RETRY_AFTER_MAX_MS)
  const exp = Math.min(cap, base * 2 ** Math.max(0, attempt))
  const jitter = options.jitterFactor ?? 0.75 + Math.random() * 0.5
  const jittered = Math.min(cap, Math.round(exp * jitter))
  if (options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs)) {
    const boundedAfter = Math.min(retryAfterCap, Math.max(0, Math.round(options.retryAfterMs)))
    return Math.max(jittered, boundedAfter)
  }
  return jittered
}

export function makeProviderRetrySchedule(
  maxRetries: number = 5,
  baseDelayMs: number = 500,
  maxDelayMs: number = 32_000
) {
  return makeSchedule({
    maxRetries: Math.max(0, Math.min(DEFAULT_MAX_RETRIES, Math.floor(maxRetries))),
    baseDelayMs: Math.max(1, baseDelayMs),
    maxDelayMs: Math.max(1, maxDelayMs)
  })
}
