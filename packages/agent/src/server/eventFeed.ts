/**
 * Tier 1 global `EventFeed` service (`Queue.dropping(4096)` + `SubscriberOverflowError`)
 * for `PsionicServer` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/server/src/event-feed.ts`, MIT).
 * Slow consumers that exceed `capacity` fail cleanly with `SubscriberOverflowError`
 * rather than applying backpressure to `PsionicEngine`.
 */
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { SubscriberOverflowError } from "../protocol/errors.ts"
import type { PsionicServerEvent, PsionicServerEventType } from "../protocol/events.ts"

export const DEFAULT_SUBSCRIBER_CAPACITY = 4_096

export interface EventFeedSubscription {
  readonly id: string
  readonly events: Stream.Stream<PsionicServerEvent, SubscriberOverflowError>
}

export interface PublishServerEventInput {
  readonly type: PsionicServerEventType
  readonly directory?: string | undefined
  readonly sessionID?: string | undefined
  readonly data: Readonly<Record<string, unknown>>
}

export interface EventFeedShape {
  readonly capacity: number
  readonly publish: (input: PublishServerEventInput) => Effect.Effect<PsionicServerEvent>
  readonly publishSync: (
    input: PublishServerEventInput,
    nowMs?: number
  ) => PsionicServerEvent
  readonly subscribe: (
    types?: ReadonlyArray<string>
  ) => Effect.Effect<EventFeedSubscription, never, Scope.Scope>
  readonly subscriberCount: () => number
  readonly closeAll: () => Effect.Effect<void>
}

export class EventFeed extends Context.Service<EventFeed, EventFeedShape>()(
  "@openagentsinc/agent/server/EventFeed"
) {}

export function formatServerEventSseFrame(event: PsionicServerEvent): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

export function formatSubscriberOverflowSseFrame(error: SubscriberOverflowError): string {
  return `event: subscriber.overflow\ndata: ${JSON.stringify({
    _tag: "SubscriberOverflowError",
    capacity: error.capacity,
    message: error.message
  })}\n\n`
}

const makeEventId = (() => {
  let counter = 0
  return (nowMs: number): string => {
    counter += 1
    return `ev_${nowMs}_${counter}`
  }
})()

export interface MakeEventFeedOptions {
  readonly capacity?: number | undefined
}

export const makeEventFeed = Effect.fn("PsionicServer.EventFeed.make")(function* (
  options: MakeEventFeedOptions = {}
) {
  const capacity = Math.max(1, options.capacity ?? DEFAULT_SUBSCRIBER_CAPACITY)
  const subscribers = new Map<
    Queue.Queue<PsionicServerEvent, SubscriberOverflowError | Cause.Done>,
    ReadonlySet<string> | undefined
  >()

  const offerToSubscriber = (
    queue: Queue.Queue<PsionicServerEvent, SubscriberOverflowError | Cause.Done>,
    event: PsionicServerEvent
  ): void => {
    if (Queue.offerUnsafe(queue, event)) return
    subscribers.delete(queue)
    Queue.failCauseUnsafe(
      queue,
      Cause.fail(
        new SubscriberOverflowError({
          capacity,
          message: `Event stream subscriber exceeded dropping buffer capacity (${capacity})`
        })
      )
    )
  }

  const dispatch = (event: PsionicServerEvent): PsionicServerEvent => {
    for (const [queue, filter] of [...subscribers.entries()]) {
      if (filter && !filter.has(event.type)) continue
      offerToSubscriber(queue, event)
    }
    return event
  }

  const publish = Effect.fn("PsionicServer.EventFeed.publish")(function* (
    input: PublishServerEventInput
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    const event: PsionicServerEvent = {
      id: makeEventId(nowMs),
      type: input.type,
      createdAt: nowMs,
      ...(input.directory !== undefined ? { directory: input.directory } : {}),
      ...(input.sessionID !== undefined ? { sessionID: input.sessionID } : {}),
      data: input.data
    }
    return dispatch(event)
  })

  const publishSync = (
    input: PublishServerEventInput,
    nowMs = Date.now()
  ): PsionicServerEvent => {
    const event: PsionicServerEvent = {
      id: makeEventId(nowMs),
      type: input.type,
      createdAt: nowMs,
      ...(input.directory !== undefined ? { directory: input.directory } : {}),
      ...(input.sessionID !== undefined ? { sessionID: input.sessionID } : {}),
      data: input.data
    }
    return dispatch(event)
  }

  const subscribe = Effect.fn("PsionicServer.EventFeed.subscribe")(function* (
    types?: ReadonlyArray<string>
  ) {
    const filter = types && types.length > 0 ? new Set(types) : undefined
    const queue = yield* Effect.acquireRelease(
      Queue.dropping<PsionicServerEvent, SubscriberOverflowError | Cause.Done>(capacity).pipe(
        Effect.tap((q) =>
          Effect.sync(() => {
            subscribers.set(q, filter)
          })
        )
      ),
      (q) =>
        Effect.sync(() => {
          subscribers.delete(q)
        }).pipe(Effect.andThen(Queue.end(q)), Effect.ignore)
    )
    const nowMs = yield* Clock.currentTimeMillis
    const id = `sub_${nowMs}_${Math.random().toString(36).slice(2, 10)}`
    return {
      id,
      events: Stream.fromQueue(queue)
    }
  })

  const closeAll = Effect.fn("PsionicServer.EventFeed.closeAll")(function* () {
    const active = [...subscribers.keys()]
    subscribers.clear()
    yield* Effect.forEach(active, (q) => Queue.end(q).pipe(Effect.ignore), { discard: true })
  })

  yield* Effect.addFinalizer(() => closeAll())

  return EventFeed.of({
    capacity,
    publish,
    publishSync,
    subscribe,
    subscriberCount: () => subscribers.size,
    closeAll
  })
})

export const makeEventFeedLayer = (options: MakeEventFeedOptions = {}): Layer.Layer<EventFeed> =>
  Layer.effect(EventFeed, makeEventFeed(options))
