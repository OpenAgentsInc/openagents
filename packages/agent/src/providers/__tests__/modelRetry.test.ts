import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { describe, expect, it } from "vitest"
import * as ModelRetry from "../modelRetry.ts"

describe("ModelRetry — Effect v4 Schedule, Retry-After (15m cap), TLS fast-fail & 0-retry cap (#14801)", () => {
  it("retries transient provider failures on TestClock with exponential backoff capped at 10s", async () => {
    let attempts = 0
    const program = Effect.gen(function* () {
      const fiber = yield* ModelRetry.retry(
        Effect.suspend(() => {
          attempts += 1
          if (attempts < 4) {
            return Effect.fail<ModelRetry.ModelRetryCause>({
              isRetryable: true,
              reason: { _tag: "Provider", status: 529, message: "Server overloaded" }
            })
          }
          return Effect.succeed("recovered-on-attempt-4")
        })
      ).pipe(Effect.forkChild)

      // Advance virtual time across jittered 2s + 4s + 8s gaps (<= 1.2x each)
      for (let step = 0; step < 3; step += 1) {
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.seconds(12))
      }
      return yield* Fiber.join(fiber)
    })

    const result = await Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())))
    expect(result).toBe("recovered-on-attempt-4")
    expect(attempts).toBe(4)
  })

  it("honors Retry-After and retry-after-ms headers and caps hostile values at 15 minutes", async () => {
    expect(ModelRetry.RETRY_AFTER_MAX_MS).toBe(15 * 60 * 1_000)

    // retry-after-ms takes precedence over retry-after
    const headersWithMs = new Headers({
      "retry-after-ms": "4500",
      "retry-after": "120"
    })
    expect(ModelRetry.parseRetryAfterHeaders(headersWithMs)).toBe(4_500)

    // Standard seconds & HTTP-date
    const nowMs = Date.parse("2026-12-17T08:00:00Z")
    expect(ModelRetry.parseRetryAfterHeaders({ "Retry-After": "30" }, nowMs)).toBe(30_000)
    expect(
      ModelRetry.parseRetryAfterHeaders({ "Retry-After": "Thu, 17 Dec 2026 08:02:00 GMT" }, nowMs)
    ).toBe(120_000)

    // Hostile 24-hour Retry-After capped strictly at 15 minutes (900,000 ms)
    expect(ModelRetry.parseRetryAfterHeaders({ "Retry-After": "86400" }, nowMs)).toBe(
      ModelRetry.RETRY_AFTER_MAX_MS
    )
    expect(ModelRetry.parseRetryAfterHeaders({ "retry-after-ms": "99999999" }, nowMs)).toBe(
      ModelRetry.RETRY_AFTER_MAX_MS
    )

    // Policy decision applies Retry-After floor capped at 15m
    const decision = await Effect.runPromise(
      Effect.gen(function* () {
        const decide = yield* ModelRetry.policy
        return yield* decide({
          retry: true,
          cause: ModelRetry.classifyHttpRetryCause({
            status: 429,
            message: "Rate limited",
            headers: { "retry-after": "86400" }
          })
        })
      })
    )
    expect(decision?.retry).toBe(true)
    expect(decision?.delay).toBe(ModelRetry.RETRY_AFTER_MAX_MS)
  })

  it("fast-fails immediately on TLS / certificate validation errors with 0 retries", async () => {
    const certErrors = [
      Object.assign(new Error("unable to verify the first certificate"), {
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
      }),
      Object.assign(new Error("self-signed certificate in certificate chain"), {
        code: "SELF_SIGNED_CERT_IN_CHAIN"
      }),
      Object.assign(new Error("Hostname/IP does not match certificate's altnames"), {
        code: "ERR_TLS_CERT_ALTNAME_INVALID"
      }),
      new Error("request failed: certificate verify failed")
    ]

    for (const err of certErrors) {
      expect(ModelRetry.isRetryableNetworkError(err)).toBe(false)
      const cause = ModelRetry.classifyNetworkRetryCause(err)
      expect(cause.isRetryable).toBe(false)

      let calls = 0
      const exit = await Effect.runPromiseExit(
        ModelRetry.retry(
          Effect.suspend(() => {
            calls += 1
            return Effect.fail(cause)
          })
        )
      )
      expect(Exit.isFailure(exit)).toBe(true)
      expect(calls).toBe(1)
    }
  })

  it("uses separate 1-hour unreachable schedule for ENOTFOUND without spending the general 10-retry budget", async () => {
    const decisions = await Effect.runPromise(
      Effect.gen(function* () {
        const decide = yield* ModelRetry.policy
        const unreachableSteps: Array<ModelRetry.ModelRetryDecision | undefined> = []
        // 12 DNS unreachable errors (would exhaust general 10-retry schedule if shared!)
        for (let i = 0; i < 12; i += 1) {
          const d = yield* decide({
            retry: true,
            cause: {
              isRetryable: true,
              reason: { _tag: "Network", code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" }
            }
          })
          unreachableSteps.push(d)
          if (d) {
            yield* TestClock.adjust(Duration.millis(d.delay))
          }
        }
        // General retry budget is still intact for subsequent 529 provider errors!
        const providerDecision = yield* decide({
          retry: true,
          cause: {
            isRetryable: true,
            reason: { _tag: "Provider", status: 529, message: "Overloaded" }
          }
        })
        return { unreachableSteps, providerDecision }
      }).pipe(Effect.provide(TestClock.layer()))
    )

    expect(decisions.unreachableSteps.every((d) => d?.retry === true)).toBe(true)
    expect(
      decisions.unreachableSteps.every((d) => (d?.delay ?? 0) <= ModelRetry.UNREACHABLE_GAP_MAX_MS)
    ).toBe(true)
    expect(decisions.providerDecision?.retry).toBe(true)
  })

  it("caps Timeout retries at MAX_TIMEOUT_RETRIES (3) and enforces 0-retry background side-inference cap", async () => {
    // 1. Timeout cap = 3 retries (4th timeout decision has retry: false)
    const timeoutOutcomes = await Effect.runPromise(
      Effect.gen(function* () {
        const decide = yield* ModelRetry.policy
        const list: Array<boolean | undefined> = []
        for (let i = 0; i < 4; i += 1) {
          const d = yield* decide({
            retry: true,
            cause: { isRetryable: true, reason: { _tag: "Timeout", message: "Idle timeout" } }
          })
          list.push(d?.retry)
        }
        return list
      })
    )
    expect(timeoutOutcomes).toEqual([true, true, true, false])

    // 2. maxRetries: 0 (background compaction / side-inference) NEVER retries any error
    for (const cause of [
      ModelRetry.classifyHttpRetryCause({ status: 429, message: "Rate limit" }),
      ModelRetry.classifyHttpRetryCause({ status: 529, message: "Overloaded" }),
      ModelRetry.classifyNetworkRetryCause(
        Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" })
      )
    ]) {
      let attempts = 0
      const exit = await Effect.runPromiseExit(
        ModelRetry.retry(
          Effect.suspend(() => {
            attempts += 1
            return Effect.fail(cause)
          }),
          { maxRetries: 0 }
        )
      )
      expect(Exit.isFailure(exit)).toBe(true)
      expect(attempts).toBe(1)
    }
  })

  it("retryOneShot retries not-run causes at most 3 times and honors x-should-retry", async () => {
    let overloadCalls = 0
    const overloadExit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const fiber = yield* ModelRetry.retryOneShot(
          Effect.suspend(() => {
            overloadCalls += 1
            return Effect.fail(
              ModelRetry.classifyHttpRetryCause({ status: 529, message: "Overloaded" })
            )
          }),
          { baseDelayMs: 10, maxDelayMs: 20 }
        ).pipe(Effect.forkChild)
        for (let i = 0; i < 5; i += 1) {
          yield* Effect.yieldNow
          yield* TestClock.adjust(Duration.seconds(1))
        }
        return yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer()))
    )
    expect(Exit.isFailure(overloadExit)).toBe(true)
    expect(overloadCalls).toBe(4) // 1 initial + 3 retries

    // HTTP 500 without x-should-retry may have executed on server -> 0 one-shot retries
    let serverErrCalls = 0
    const serverErrExit = await Effect.runPromiseExit(
      ModelRetry.retryOneShot(
        Effect.suspend(() => {
          serverErrCalls += 1
          return Effect.fail(
            ModelRetry.classifyHttpRetryCause({ status: 500, message: "Internal error" })
          )
        })
      )
    )
    expect(Exit.isFailure(serverErrExit)).toBe(true)
    expect(serverErrCalls).toBe(1)

    // Explicit x-should-retry: false suppresses retry even on 429
    expect(
      ModelRetry.notRun(
        ModelRetry.classifyHttpRetryCause({
          status: 429,
          message: "Quota exhausted",
          headers: { "x-should-retry": "false" }
        })
      )
    ).toBe(false)
  })

  propTest(
    "parseRetryAfterHeaders and computeRetryDelayMs remain bounded within [0, 15m] and honor retry-after-ms precedence",
    property(
      gen.int({ min: 0, max: 12 }),
      gen.option(gen.int({ min: 0, max: 2_000_000 })),
      gen.option(gen.int({ min: 0, max: 4_000 })),
      (attempt, retryAfterMsHeader, retryAfterSecHeader, cx) => {
        const headers: Record<string, string | undefined> = {
          ...(retryAfterMsHeader !== null ? { "retry-after-ms": String(retryAfterMsHeader) } : {}),
          ...(retryAfterSecHeader !== null ? { "retry-after": String(retryAfterSecHeader) } : {})
        }
        const parsed = ModelRetry.parseRetryAfterHeaders(headers)
        cx.collect(
          retryAfterMsHeader !== null
            ? "ms-header"
            : retryAfterSecHeader !== null
              ? "sec-header"
              : "no-header"
        )
        if (retryAfterMsHeader !== null) {
          expect(parsed).toBe(Math.min(ModelRetry.RETRY_AFTER_MAX_MS, retryAfterMsHeader))
        } else if (retryAfterSecHeader !== null) {
          expect(parsed).toBe(Math.min(ModelRetry.RETRY_AFTER_MAX_MS, retryAfterSecHeader * 1_000))
        } else {
          expect(parsed).toBeUndefined()
        }

        const delay = ModelRetry.computeRetryDelayMs(attempt, {
          retryAfterMs: parsed,
          baseDelayMs: 200,
          maxDelayMs: 5_000,
          jitterFactor: 1
        })
        expect(delay).toBeGreaterThanOrEqual(0)
        expect(delay).toBeLessThanOrEqual(ModelRetry.RETRY_AFTER_MAX_MS)
        if (parsed !== undefined) {
          expect(delay).toBeGreaterThanOrEqual(parsed)
        }
      }
    )
  )
})
