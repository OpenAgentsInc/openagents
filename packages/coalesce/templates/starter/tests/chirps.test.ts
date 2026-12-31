import {
  AiTestLayer,
  CoalesceTearTestLayer,
  DbTestLayer,
  SimClock,
  SimClockLayer
} from "@openagentsinc/coalesce/testing"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { app } from "../bootstrap/app.ts"
import { createChirpsTable } from "../database/migrations/0001_create_chirps_table.ts"
import { CreateChirpLive } from "../src/actions/CreateChirp.ts"
import { ChirpFeedTelemetryLive } from "../src/services/index.ts"

function makeStarterTestLayer() {
  const simLayer = SimClockLayer("2026-12-25T00:00:00.000Z")
  const dbLayer = DbTestLayer({
    url: "sqlite::memory:",
    migrations: [createChirpsTable]
  }).pipe(Layer.provide(simLayer))
  const baseLayer = Layer.mergeAll(
    app.serviceLayer,
    CoalesceTearTestLayer(),
    simLayer,
    dbLayer,
    AiTestLayer()
  )
  const telemetryLayer = ChirpFeedTelemetryLive.pipe(Layer.provide(baseLayer))
  const actionLayer = CreateChirpLive.pipe(
    Layer.provide(Layer.mergeAll(baseLayer, telemetryLayer))
  )
  return Layer.mergeAll(baseLayer, telemetryLayer, actionLayer)
}

describe("Chirps resource, Schema validation, and SimClock", () => {
  it("rejects empty chirp payloads with 422 via Effect Schema", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* Layer.build(makeStarterTestLayer())
        const testApp = app.withLayer(Layer.succeedContext(ctx))

        const invalid = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ body: "" })
          })
        )
        expect(invalid.status).toBe(422)
      })
    ).pipe(Effect.runPromise))

  it("stores a chirp and renders Psionic SSR", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* Layer.build(makeStarterTestLayer())
        const testApp = app.withLayer(Layer.succeedContext(ctx))

        const created = yield* testApp.handleEffect(
          new Request("http://localhost:3000/api/v1/chirps", {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ body: "Zero React bytes on wire." })
          })
        )
        expect(created.status).toBe(201)

        const page = yield* testApp.handleEffect(new Request("http://localhost:3000/"))
        expect(page.status).toBe(200)
        const html = yield* Effect.promise(() => page.text())
        expect(html).toContain('data-color-theme="psionic"')
        expect(html).toContain("__COALESCE_PAGE__")
      })
    ).pipe(Effect.runPromise))

  it("advances SimClock deterministically across time travel", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const before = yield* SimClock.coaxEpochMs()
        yield* SimClock.travel("3 days")
        const after = yield* SimClock.coaxEpochMs()
        expect(after - before).toBe(BigInt(3 * 24 * 60 * 60 * 1_000))
      }).pipe(Effect.provide(makeStarterTestLayer()))
    ).pipe(Effect.runPromise))
})
