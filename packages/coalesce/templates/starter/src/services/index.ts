import { Telemetry } from "@openagentsinc/coalesce/server"
import { Context, Effect, Layer } from "effect"

export interface ChirpFeedTelemetryShape {
  readonly recordPublished: (chirpId: string) => Effect.Effect<void>
}

/**
 * Explicit Effect 4.2.0 `Context.Service` with zero process globals.
 * Emits only allowlisted 34-field telemetry keys (`event`, `id`, `action`).
 */
export class ChirpFeedTelemetry extends Context.Service<
  ChirpFeedTelemetry,
  ChirpFeedTelemetryShape
>()("app/services/ChirpFeedTelemetry") {}

export const ChirpFeedTelemetryLive = Layer.effect(
  ChirpFeedTelemetry,
  Effect.gen(function* () {
    const telemetry = yield* Telemetry

    return ChirpFeedTelemetry.of({
      recordPublished: Effect.fn("ChirpFeedTelemetry.recordPublished")(function* (chirpId) {
        yield* telemetry.emit({
          event: "chirp.published",
          action: "chirpsHandler.store",
          id: chirpId
        })
      })
    })
  })
)
