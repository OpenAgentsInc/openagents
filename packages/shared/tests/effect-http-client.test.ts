import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  ApiHttpClient,
  createApiHttpBoundary,
  makeTestApiHttpClientLayer
} from "../src/effect-http-client.ts"

describe("ApiHttpClient (@openagentsinc/shared/effect-http-client.ts, #14522)", () => {
  it("decodes Schema responses via injected HttpClient test layer with zero global fetch mocking", async () => {
    const ReplySchema = Schema.Struct({
      ok: Schema.Boolean,
      worldId: Schema.String
    })

    const calls: Array<{ method: string; pathname: string; body: string | null }> = []
    const testLayer = makeTestApiHttpClientLayer((req) => {
      calls.push({ method: req.method, pathname: req.url.pathname, body: req.bodyText })
      return {
        status: 200,
        body: { ok: true, worldId: "w_123" }
      }
    })

    const res = await Effect.runPromise(
      Effect.gen(function*() {
        const http = yield* ApiHttpClient
        return yield* http.requestJson(
          {
            method: "POST",
            url: "/api/worlds",
            jsonBody: { name: "Mars" }
          },
          ReplySchema
        )
      }).pipe(Effect.provide(testLayer))
    )

    expect(res).toEqual({ ok: true, worldId: "w_123" })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      method: "POST",
      pathname: "/api/worlds",
      body: JSON.stringify({ name: "Mars" })
    })
  })

  it("retries transient 503 responses with Schedule.exponential and succeeds", async () => {
    let attempts = 0
    const testLayer = makeTestApiHttpClientLayer(() => {
      attempts += 1
      if (attempts < 3) {
        return { status: 503, body: { error: "busy" } }
      }
      return { status: 200, body: { ready: true } }
    })

    const res = await Effect.runPromise(
      Effect.gen(function*() {
        const http = yield* ApiHttpClient
        return yield* http.request({
          url: "/api/health",
          retries: 3,
          retryBaseDelayMs: 10
        })
      }).pipe(Effect.provide(testLayer))
    )

    expect(attempts).toBe(3)
    expect(res.ok).toBe(true)
    expect(res.json<{ ready: boolean }>()).toEqual({ ready: true })
  })

  it("fails with typed HttpApiError on timeout", async () => {
    const testLayer = makeTestApiHttpClientLayer(async () => {
      await new Promise((r) => setTimeout(r, 80))
      return { status: 200, body: { late: true } }
    })

    const err = await Effect.runPromise(
      Effect.flip(
        Effect.gen(function*() {
          const http = yield* ApiHttpClient
          return yield* http.request({ url: "/api/slow", timeoutMs: 20 })
        }).pipe(Effect.provide(testLayer))
      )
    )

    expect(err._tag).toBe("HttpApiError")
    expect(err.status).toBeNull()
    expect(err.message).toContain("timed out")
  })

  it("supports createApiHttpBoundary.fetch compat over an injected test HttpClient layer", async () => {
    const testLayer = makeTestApiHttpClientLayer((req) => ({
      status: 201,
      body: { path: req.url.pathname, method: req.method }
    }))
    const boundary = createApiHttpBoundary(testLayer)
    try {
      const res = await boundary.fetch("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Demo" })
      })
      expect(res.status).toBe(201)
      expect(await res.json()).toEqual({ path: "/api/projects", method: "POST" })
    } finally {
      await boundary.dispose()
    }
  })
})
