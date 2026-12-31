/**
 * Typed Reactive `LiveQuery` Engine & `afterCommit` Topic Invalidation
 * (`@openagentsinc/server-core/server/liveQuery`, `#15111`).
 *
 * Bridges `Db.observeTransaction("committed")` (and `CurrentTransactionBuffer`) to
 * `BroadcastHub` (and any configured multi-node `BroadcastBackplane`) so mutations
 * committed on Replica A automatically re-evaluate and push updated snapshots to
 * subscribed WebSocket clients on Replica B — while rolled-back or unknown-outcome
 * transactions emit zero invalidations.
 */
import * as crypto from "node:crypto"
import { Context, Effect, Layer, Result, Schema } from "effect"
import {
  createChannelSubscriptionContext,
  type BroadcastHub
} from "./broadcast.js"
import { CurrentTransactionBuffer } from "./events.js"

export const LIVE_QUERY_INTERNAL_CHANNEL_PREFIX = "__effuse_lq__." as const
export const LIVE_QUERY_INTERNAL_CHANNEL_PATTERN = "__effuse_lq__.{topic}" as const
export const LIVE_QUERY_INVALIDATE_EVENT = "effuse.live_query.invalidate" as const

export const LiveQueryErrorCode = Schema.Literals([
  "query_not_registered",
  "invalid_args",
  "unauthorized",
  "execution_failed"
])
export type LiveQueryErrorCode = typeof LiveQueryErrorCode.Type

export class LiveQueryError extends Schema.TaggedError<LiveQueryError>()("LiveQueryError", {
  code: LiveQueryErrorCode,
  query: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown)
}) {}

export interface LiveQueryContext<Actor = unknown> {
  readonly socketId: string
  readonly actor?: Actor | undefined
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined
  readonly clientIp?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export interface LiveQueryDefinition<
  ArgsSchema extends Schema.Top = Schema.Top,
  ResultSchema extends Schema.Top = Schema.Top,
  Actor = unknown,
  E = unknown,
  R = unknown
> {
  readonly _kind: "EffuseLiveQueryDefinition"
  readonly name: string
  readonly argsSchema: ArgsSchema
  readonly resultSchema: ResultSchema
  readonly topics: (args: ArgsSchema["Type"], ctx: LiveQueryContext<Actor>) => ReadonlyArray<string>
  readonly authorize?:
    | ((
        args: ArgsSchema["Type"],
        ctx: LiveQueryContext<Actor>
      ) => boolean | Promise<boolean> | Effect.Effect<boolean, unknown, R>)
    | undefined
  readonly run: (
    args: ArgsSchema["Type"],
    ctx: LiveQueryContext<Actor>
  ) => Effect.Effect<ResultSchema["Type"], E, R>
}

export type AnyLiveQueryDefinition = LiveQueryDefinition<any, any, any, any, any>

export const LiveQuery = {
  define: <
    ArgsSchema extends Schema.Top,
    ResultSchema extends Schema.Top,
    Actor = unknown,
    E = never,
    R = never
  >(options: {
    readonly name: string
    readonly argsSchema: ArgsSchema
    readonly resultSchema: ResultSchema
    readonly topics: (args: ArgsSchema["Type"], ctx: LiveQueryContext<Actor>) => ReadonlyArray<string>
    readonly authorize?:
      | ((
          args: ArgsSchema["Type"],
          ctx: LiveQueryContext<Actor>
        ) => boolean | Promise<boolean> | Effect.Effect<boolean, unknown, R>)
      | undefined
    readonly run: (
      args: ArgsSchema["Type"],
      ctx: LiveQueryContext<Actor>
    ) => Effect.Effect<ResultSchema["Type"], E, R>
  }): LiveQueryDefinition<ArgsSchema, ResultSchema, Actor, E, R> => ({
    _kind: "EffuseLiveQueryDefinition",
    ...options
  })
} as const

export interface LiveQuerySnapshot<Data = unknown> {
  readonly subscriptionId: string
  readonly query: string
  readonly version: number
  readonly digest: string
  readonly data: Data
  readonly sentAtIso: string
}

export interface LiveQueryUnchangedAck {
  readonly subscriptionId: string
  readonly query: string
  readonly version: number
  readonly digest: string
  readonly sentAtIso: string
}

export interface LiveQueryRegistry {
  readonly register: (def: AnyLiveQueryDefinition) => LiveQueryRegistry
  readonly get: (name: string) => AnyLiveQueryDefinition | undefined
  readonly listNames: () => ReadonlyArray<string>
}

export function createLiveQueryRegistry(
  initial: ReadonlyArray<AnyLiveQueryDefinition> = []
): LiveQueryRegistry {
  const byName = new Map<string, AnyLiveQueryDefinition>()
  const registry: LiveQueryRegistry = {
    register: (def) => {
      const clean = def.name.trim()
      if (clean.length === 0) {
        throw new Error("LiveQuery name must be non-empty.")
      }
      byName.set(clean, def)
      return registry
    },
    get: (name) => byName.get(name),
    listNames: () => [...byName.keys()].sort((a, b) => a.localeCompare(b))
  }
  for (const def of initial) {
    registry.register(def)
  }
  return registry
}

function sanitizeTopicSegment(rawTopic: string): string {
  const trimmed = rawTopic.trim()
  if (trimmed.length === 0) return ""
  // Encode dots so each topic maps cleanly to a single `{topic}` channel segment
  return trimmed.replace(/[^A-Za-z0-9:_-]/g, "_")
}

export function liveQueryTopicChannel(topic: string): string {
  return `${LIVE_QUERY_INTERNAL_CHANNEL_PREFIX}${sanitizeTopicSegment(topic)}`
}

export function ensureLiveQueryInternalChannelRegistered(hub: BroadcastHub): void {
  if (!hub.registry.resolve(`${LIVE_QUERY_INTERNAL_CHANNEL_PREFIX}probe`)) {
    hub.registry.public(LIVE_QUERY_INTERNAL_CHANNEL_PATTERN)
  }
}

export interface LiveQueryInvalidatorApi {
  readonly invalidateTopics: (
    topics: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly invalidateTopic: (topic: string) => Effect.Effect<void>
}

export function createLiveQueryInvalidator(hub: BroadcastHub): LiveQueryInvalidatorApi {
  ensureLiveQueryInternalChannelRegistered(hub)

  const emitNow = (normalizedTopics: ReadonlyArray<string>): Effect.Effect<void> =>
    Effect.gen(function* () {
      const invalidatedAtIso = new Date().toISOString()
      for (const topic of normalizedTopics) {
        yield* Effect.ignore(
          hub.broadcast({
            channel: liveQueryTopicChannel(topic),
            event: LIVE_QUERY_INVALIDATE_EVENT,
            payload: { topic, invalidatedAtIso }
          })
        )
      }
    })

  const invalidateTopics = (
    topics: ReadonlyArray<string>
  ): Effect.Effect<ReadonlyArray<string>> =>
    Effect.gen(function* () {
      const unique = Array.from(
        new Set(topics.map((t) => t.trim()).filter((t) => t.length > 0))
      )
      if (unique.length === 0) return []

      const txBuf = yield* CurrentTransactionBuffer
      if (txBuf !== null) {
        yield* txBuf.registerAfterCommit(emitNow(unique))
        return unique
      }

      yield* emitNow(unique)
      return unique
    })

  return {
    invalidateTopics,
    invalidateTopic: (topic) => Effect.asVoid(invalidateTopics([topic]))
  }
}

export class LiveQueryInvalidator extends Context.Service<
  LiveQueryInvalidator,
  LiveQueryInvalidatorApi
>()("@openagentsinc/server-core/server/LiveQueryInvalidator") {
  static readonly layer = (hub: BroadcastHub): Layer.Layer<LiveQueryInvalidator> =>
    Layer.succeed(LiveQueryInvalidator, LiveQueryInvalidator.of(createLiveQueryInvalidator(hub)))
}

interface ActiveLiveQuerySubscription {
  readonly key: string
  readonly socketId: string
  readonly subscriptionId: string
  readonly def: AnyLiveQueryDefinition
  readonly args: unknown
  readonly ctx: LiveQueryContext<unknown>
  readonly internalSocketId: string
  readonly topicChannels: ReadonlyArray<string>
  readonly sendSnapshot: (snapshot: LiveQuerySnapshot<unknown>) => void
  readonly sendError?: ((err: LiveQueryError) => void) | undefined
  version: number
  lastDigestHex: string
  inFlight: boolean
  rerunPending: boolean
  closed: boolean
}

export function computeLiveQuerySnapshotDigest(data: unknown): string {
  const serialized = JSON.stringify(data) ?? "null"
  return crypto.createHash("sha256").update(serialized, "utf8").digest("hex")
}

export interface LiveQueryEngine {
  readonly registry: LiveQueryRegistry
  readonly invalidator: LiveQueryInvalidatorApi
  readonly subscribe: (input: {
    readonly socketId: string
    readonly subscriptionId: string
    readonly queryName: string
    readonly rawArgs: unknown
    readonly lastKnownDigest?: string | undefined
    readonly ctx: LiveQueryContext<unknown>
    readonly sendSnapshot: (snapshot: LiveQuerySnapshot<unknown>) => void
    readonly sendUnchanged?: ((ack: LiveQueryUnchangedAck) => void) | undefined
    readonly sendError?: ((err: LiveQueryError) => void) | undefined
  }) => Effect.Effect<LiveQuerySnapshot<unknown>, LiveQueryError>
  readonly unsubscribe: (socketId: string, subscriptionId: string) => void
  readonly unsubscribeAllForSocket: (socketId: string) => void
  readonly activeSubscriptionCount: () => number
}

export function createLiveQueryEngine(options: {
  readonly registry: LiveQueryRegistry
  readonly hub: BroadcastHub
  readonly runEffect?: (<A, E>(eff: Effect.Effect<A, E, any>) => Promise<A>) | undefined
}): LiveQueryEngine {
  ensureLiveQueryInternalChannelRegistered(options.hub)
  const invalidator = createLiveQueryInvalidator(options.hub)
  const activeSubs = new Map<string, ActiveLiveQuerySubscription>()
  const runEffect =
    options.runEffect ??
    (<A, E>(eff: Effect.Effect<A, E, any>) => Effect.runPromise(eff as Effect.Effect<A, E, never>))

  const subKey = (socketId: string, subscriptionId: string) => `${socketId}::${subscriptionId}`

  const executeQuery = (
    def: AnyLiveQueryDefinition,
    decodedArgs: unknown,
    ctx: LiveQueryContext<unknown>
  ): Effect.Effect<unknown, LiveQueryError> =>
    Effect.tryPromise({
      try: async () => {
        const rawResult = await runEffect(def.run(decodedArgs, ctx))
        const resultCodec = def.resultSchema as unknown as Schema.Codec<
          unknown,
          unknown,
          never,
          never
        >
        const checked = Schema.decodeUnknownResult(resultCodec)(rawResult)
        if (Result.isFailure(checked)) {
          throw new LiveQueryError({
            code: "execution_failed",
            query: def.name,
            message: `LiveQuery "${def.name}" result failed schema validation: ${String(checked.failure)}`,
            cause: checked.failure
          })
        }
        return checked.success
      },
      catch: (cause) =>
        cause instanceof LiveQueryError
          ? cause
          : new LiveQueryError({
              code: "execution_failed",
              query: def.name,
              message: `LiveQuery "${def.name}" failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              cause
            })
    })

  const refreshSubscription = (sub: ActiveLiveQuerySubscription): void => {
    if (sub.closed) return
    if (sub.inFlight) {
      sub.rerunPending = true
      return
    }
    sub.inFlight = true
    void Effect.runPromise(Effect.result(executeQuery(sub.def, sub.args, sub.ctx))).then((res) => {
      sub.inFlight = false
      if (sub.closed) return
      if (Result.isSuccess(res)) {
        const nextDigest = computeLiveQuerySnapshotDigest(res.success)
        if (nextDigest !== sub.lastDigestHex) {
          sub.lastDigestHex = nextDigest
          sub.version += 1
          sub.sendSnapshot({
            subscriptionId: sub.subscriptionId,
            query: sub.def.name,
            version: sub.version,
            digest: nextDigest,
            data: res.success,
            sentAtIso: new Date().toISOString()
          })
        }
      } else if (sub.sendError) {
        sub.sendError(res.failure)
      }
      if (sub.rerunPending && !sub.closed) {
        sub.rerunPending = false
        refreshSubscription(sub)
      }
    })
  }

  const removeSub = (sub: ActiveLiveQuerySubscription): void => {
    sub.closed = true
    activeSubs.delete(sub.key)
    for (const ch of sub.topicChannels) {
      options.hub.unsubscribeSocket(ch, sub.internalSocketId)
    }
  }

  return {
    registry: options.registry,
    invalidator,
    subscribe: (input) =>
      Effect.gen(function* () {
        const def = options.registry.get(input.queryName)
        if (!def) {
          return yield* new LiveQueryError({
            code: "query_not_registered",
            query: input.queryName,
            message: `LiveQuery "${input.queryName}" is not registered.`
          })
        }

        const argsCodec = def.argsSchema as unknown as Schema.Codec<unknown, unknown, never, never>
        const argsDecoded = Schema.decodeUnknownResult(argsCodec)(input.rawArgs ?? {})
        if (Result.isFailure(argsDecoded)) {
          return yield* new LiveQueryError({
            code: "invalid_args",
            query: def.name,
            message: `Invalid args for LiveQuery "${def.name}": ${String(argsDecoded.failure)}`,
            cause: argsDecoded.failure
          })
        }

        if (def.authorize) {
          const authAllowed = yield* Effect.tryPromise({
            try: async () => {
              const raw = def.authorize!(argsDecoded.success, input.ctx)
              if (Effect.isEffect(raw)) return await runEffect(raw)
              if (raw instanceof Promise) return await raw
              return raw
            },
            catch: (cause) =>
              new LiveQueryError({
                code: "unauthorized",
                query: def.name,
                message: `Authorization failed for LiveQuery "${def.name}".`,
                cause
              })
          })
          if (authAllowed !== true) {
            return yield* new LiveQueryError({
              code: "unauthorized",
              query: def.name,
              message: `Unauthorized subscription to LiveQuery "${def.name}".`
            })
          }
        }

        const initialData = yield* executeQuery(def, argsDecoded.success, input.ctx)
        const initialDigest = computeLiveQuerySnapshotDigest(initialData)
        const sentAtIso = new Date().toISOString()
        const snapshot: LiveQuerySnapshot<unknown> = {
          subscriptionId: input.subscriptionId,
          query: def.name,
          version: 1,
          digest: initialDigest,
          data: initialData,
          sentAtIso
        }

        const key = subKey(input.socketId, input.subscriptionId)
        const prev = activeSubs.get(key)
        if (prev) removeSub(prev)

        const topicChannels = Array.from(
          new Set(
            def
              .topics(argsDecoded.success, input.ctx)
              .map((t) => t.trim())
              .filter((t) => t.length > 0)
              .map(liveQueryTopicChannel)
          )
        )
        const internalSocketId = `lq:${key}`

        const entry: ActiveLiveQuerySubscription = {
          key,
          socketId: input.socketId,
          subscriptionId: input.subscriptionId,
          def,
          args: argsDecoded.success,
          ctx: input.ctx,
          internalSocketId,
          topicChannels,
          sendSnapshot: input.sendSnapshot,
          sendError: input.sendError,
          version: 1,
          lastDigestHex: initialDigest,
          inFlight: false,
          rerunPending: false,
          closed: false
        }
        activeSubs.set(key, entry)

        for (const ch of topicChannels) {
          yield* Effect.ignore(
            options.hub.subscribeSocket({
              channel: ch,
              socket: {
                socketId: internalSocketId,
                send: () => {
                  refreshSubscription(entry)
                }
              },
              ctx: createChannelSubscriptionContext({
                socketId: internalSocketId,
                actor: input.ctx.actor
              })
            })
          )
        }

        if (
          typeof input.lastKnownDigest === "string" &&
          input.lastKnownDigest.length > 0 &&
          input.lastKnownDigest === initialDigest &&
          input.sendUnchanged
        ) {
          input.sendUnchanged({
            subscriptionId: input.subscriptionId,
            query: def.name,
            version: 1,
            digest: initialDigest,
            sentAtIso
          })
        } else {
          input.sendSnapshot(snapshot)
        }
        return snapshot
      }),
    unsubscribe: (socketId, subscriptionId) => {
      const sub = activeSubs.get(subKey(socketId, subscriptionId))
      if (sub) removeSub(sub)
    },
    unsubscribeAllForSocket: (socketId) => {
      for (const sub of [...activeSubs.values()]) {
        if (sub.socketId === socketId) {
          removeSub(sub)
        }
      }
    },
    activeSubscriptionCount: () => activeSubs.size
  }
}
