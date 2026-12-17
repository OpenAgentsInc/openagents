/**
 * `SharedEvents` — Multiplexed Tier 1 SSE event subscription with connection status
 * tracking (`connecting` | `connected` | `reconnecting` | `disconnected`), `2,000ms`
 * connect timeout, and `45,000ms` heartbeat idle watchdog (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/client/src/solid/connection.ts`, MIT).
 */
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as PubSub from "effect/PubSub"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import type { PsionicServerEvent } from "../protocol/events.ts"
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  type PsionicClientShape
} from "./psionicClient.ts"

export type SharedConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"

export interface SharedConnectionState {
  readonly status: SharedConnectionStatus
  readonly attempt: number
  readonly error?: string | undefined
}

export interface SharedEventsOptions {
  readonly reconnectDelayMs?: number | undefined
  readonly maxAttempts?: number | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
}

export interface SharedEventsHandle {
  readonly events: Stream.Stream<PsionicServerEvent>
  readonly status: SubscriptionRef.SubscriptionRef<SharedConnectionState>
  readonly getStatus: () => Effect.Effect<SharedConnectionState>
}

export const makeSharedEvents = Effect.fn("PsionicClient.SharedEvents.make")(function* (
  client: PsionicClientShape,
  options: SharedEventsOptions = {}
) {
  const scope = yield* Scope.Scope
  const pubsub = yield* PubSub.unbounded<PsionicServerEvent>()
  yield* Scope.addFinalizer(scope, PubSub.shutdown(pubsub))

  const statusRef = yield* SubscriptionRef.make<SharedConnectionState>({
    status: "connecting",
    attempt: 0
  })

  const reconnectDelay = Math.max(10, options.reconnectDelayMs ?? 500)
  const maxAttempts = options.maxAttempts ?? Number.POSITIVE_INFINITY
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS

  const loop = (attempt: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* SubscriptionRef.set(statusRef, {
        status: attempt === 0 ? "connecting" : "reconnecting",
        attempt
      })

      const exit = yield* client
        .subscribeEvents({
          connectTimeoutMs,
          idleTimeoutMs
        })
        .pipe(
          Stream.runForEach((ev) =>
            Effect.gen(function* () {
              if (ev.type === "server.connected") {
                yield* SubscriptionRef.set(statusRef, {
                  status: "connected",
                  attempt: 0
                })
              }
              yield* PubSub.publish(pubsub, ev)
            })
          ),
          Effect.exit
        )

      if (exit._tag === "Failure" && attempt + 1 < maxAttempts) {
        yield* SubscriptionRef.set(statusRef, {
          status: "reconnecting",
          attempt: attempt + 1,
          error: String(exit.cause)
        })
        yield* Effect.sleep(Duration.millis(reconnectDelay))
        return yield* loop(attempt + 1)
      }

      yield* SubscriptionRef.set(statusRef, {
        status: "disconnected",
        attempt
      })
    })

  yield* Effect.forkScoped(loop(0))

  return {
    events: Stream.fromPubSub(pubsub),
    status: statusRef,
    getStatus: () => SubscriptionRef.get(statusRef)
  } satisfies SharedEventsHandle
})
