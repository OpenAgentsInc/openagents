import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  AcpCookieJarService,
  makeAcpCookieJarLayer
} from "./src/transports/http.ts"

describe("AcpCookieJarService (#14510)", () => {
  it("tracks sticky cookies in Effect Ref and expires cookies deterministically via TestClock", async () => {
    const startMs = Date.parse("2026-12-08T00:00:00.000Z")
    const expiresAt = new Date(startMs + 60_000).toUTCString()
    const layer = Layer.mergeAll(
      TestClock.layer(),
      makeAcpCookieJarLayer({ initial: "1" })
    )

    await Effect.runPromise(
      Effect.gen(function*() {
        yield* TestClock.setTime(startMs)
        const jar = yield* AcpCookieJarService
        yield* jar.ingestSetCookieHeaderEffect(`affinity=node-a; Expires=${expiresAt}`)
        expect(yield* jar.toCookieHeaderEffect).toBe("initial=1; affinity=node-a")

        yield* TestClock.adjust(Duration.millis(60_001))
        yield* jar.ingestSetCookieHeaderEffect(`affinity=node-a; Expires=${expiresAt}`)
        expect(yield* jar.toCookieHeaderEffect).toBe("initial=1")
      }).pipe(Effect.provide(layer))
    )
  })
})
