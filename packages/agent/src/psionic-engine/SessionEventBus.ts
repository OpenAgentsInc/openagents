/**
 * Typed Effect v4 `SessionEventBus` (`Effect.PubSub` + `SubscriptionRef` session state)
 * for `PsionicEngine`.
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/bus.ts`, MIT).
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as PubSub from "effect/PubSub"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

export const SessionRuntimeStatus = Schema.Literals(["idle", "running", "stopping", "closed"])
export type SessionRuntimeStatus = typeof SessionRuntimeStatus.Type

export interface SessionRuntimeState {
  readonly sessionId: string
  readonly status: SessionRuntimeStatus
  readonly activeTurnId?: string | undefined
  readonly turns: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly totalCachedInputTokens: number
  readonly updatedAt: number
}

export const SessionRuntimeState = Schema.Struct({
  sessionId: Schema.String,
  status: SessionRuntimeStatus,
  activeTurnId: Schema.optionalKey(Schema.String),
  turns: Schema.Number,
  totalInputTokens: Schema.Number,
  totalOutputTokens: Schema.Number,
  totalCachedInputTokens: Schema.Number,
  updatedAt: Schema.Number
})

export const SessionBusEventKind = Schema.Literals([
  "turn.started",
  "turn.event",
  "turn.aborted",
  "turn.completed",
  "turn.failed",
  "tool.started",
  "tool.completed",
  "hook.dispatched",
  "state.updated"
])
export type SessionBusEventKind = typeof SessionBusEventKind.Type

export interface SessionBusEnvelope {
  readonly seq: number
  readonly sessionId: string
  readonly createdAt: number
  readonly kind: SessionBusEventKind
  readonly turnId?: string | undefined
  readonly payload: unknown
}

export interface PublishSessionEventInput {
  readonly sessionId?: string | undefined
  readonly kind: SessionBusEventKind
  readonly turnId?: string | undefined
  readonly payload: unknown
}

export interface SessionEventBusConfigShape {
  readonly sessionId: string
}

export class SessionEventBusConfig extends Context.Service<
  SessionEventBusConfig,
  SessionEventBusConfigShape
>()("@openagentsinc/agent/psionic-engine/SessionEventBusConfig") {}

export const makeSessionEventBusConfigLayer = (
  sessionId: string
): Layer.Layer<SessionEventBusConfig> =>
  Layer.succeed(SessionEventBusConfig, SessionEventBusConfig.of({ sessionId }))

export const SessionEventBusConfigNode = makeLocationNode({
  service: SessionEventBusConfig,
  layer: makeSessionEventBusConfigLayer("psionic-session"),
  deps: []
})

export interface SessionEventBusShape {
  readonly sessionId: string
  readonly publish: (input: PublishSessionEventInput) => Effect.Effect<SessionBusEnvelope>
  readonly publishSync: (
    input: PublishSessionEventInput,
    nowMs?: number
  ) => SessionBusEnvelope
  readonly subscribe: () => Effect.Effect<Stream.Stream<SessionBusEnvelope>, never, Scope.Scope>
  readonly events: Stream.Stream<SessionBusEnvelope>
  readonly getState: () => Effect.Effect<SessionRuntimeState>
  readonly getStateSync: () => SessionRuntimeState
  readonly updateState: (
    updater: (previous: SessionRuntimeState) => SessionRuntimeState
  ) => Effect.Effect<SessionRuntimeState>
  readonly stateChanges: Stream.Stream<SessionRuntimeState>
}

export class SessionEventBus extends Context.Service<SessionEventBus, SessionEventBusShape>()(
  "@openagentsinc/agent/psionic-engine/SessionEventBus"
) {}

export const makeSessionEventBus = Effect.fn("PsionicEngine.SessionEventBus.make")(function* (
  config: SessionEventBusConfigShape
) {
  const scope = yield* Effect.scope
  const now = yield* Clock.currentTimeMillis
  const pubsub = yield* PubSub.unbounded<SessionBusEnvelope>()
  yield* Scope.addFinalizer(scope, PubSub.shutdown(pubsub))

  const stateRef = yield* SubscriptionRef.make<SessionRuntimeState>({
    sessionId: config.sessionId,
    status: "idle",
    turns: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCachedInputTokens: 0,
    updatedAt: now
  })

  let nextSeq = 0

  const makeEnvelope = (input: PublishSessionEventInput, createdAt: number): SessionBusEnvelope => {
    nextSeq += 1
    return {
      seq: nextSeq,
      sessionId: input.sessionId ?? config.sessionId,
      createdAt,
      kind: input.kind,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      payload: input.payload
    }
  }

  const publish = Effect.fn("PsionicEngine.SessionEventBus.publish")(function* (
    input: PublishSessionEventInput
  ) {
    const createdAt = yield* Clock.currentTimeMillis
    const envelope = makeEnvelope(input, createdAt)
    yield* PubSub.publish(pubsub, envelope)
    return envelope
  })

  const publishSync = (input: PublishSessionEventInput, nowMs = Date.now()): SessionBusEnvelope => {
    const envelope = makeEnvelope(input, nowMs)
    pubsub.pubsub.publish(envelope)
    pubsub.strategy.completeSubscribersUnsafe(pubsub.pubsub, pubsub.subscribers)
    return envelope
  }

  const subscribe = Effect.fn("PsionicEngine.SessionEventBus.subscribe")(function* () {
    const sub = yield* PubSub.subscribe(pubsub)
    return Stream.fromSubscription(sub)
  })

  const getState = Effect.fn("PsionicEngine.SessionEventBus.getState")(function* () {
    return yield* SubscriptionRef.get(stateRef)
  })

  const updateState = Effect.fn("PsionicEngine.SessionEventBus.updateState")(function* (
    updater: (previous: SessionRuntimeState) => SessionRuntimeState
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    let committed!: SessionRuntimeState
    yield* SubscriptionRef.update(stateRef, (prev) => {
      committed = {
        ...updater(prev),
        updatedAt: nowMs
      }
      return committed
    })
    const envelope = makeEnvelope(
      {
        sessionId: committed.sessionId,
        kind: "state.updated",
        ...(committed.activeTurnId !== undefined ? { turnId: committed.activeTurnId } : {}),
        payload: committed
      },
      nowMs
    )
    yield* PubSub.publish(pubsub, envelope)
    return committed
  })

  return SessionEventBus.of({
    sessionId: config.sessionId,
    publish,
    publishSync,
    subscribe,
    events: Stream.fromPubSub(pubsub),
    getState,
    getStateSync: () => SubscriptionRef.getUnsafe(stateRef),
    updateState,
    stateChanges: SubscriptionRef.changes(stateRef)
  })
})

export const SessionEventBusLayer: Layer.Layer<SessionEventBus, never, SessionEventBusConfig> =
  Layer.effect(
    SessionEventBus,
    Effect.gen(function* () {
      const config = yield* SessionEventBusConfig
      return yield* makeSessionEventBus(config)
    })
  )

export const SessionEventBusNode = makeLocationNode({
  service: SessionEventBus,
  layer: SessionEventBusLayer,
  deps: [SessionEventBusConfigNode]
})
