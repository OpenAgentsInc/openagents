/**
 * Multi-Node `BroadcastBackplane` Drivers (`@openagentsinc/effuse/server/broadcastBackplane`, `#15110`).
 *
 * Zero external npm dependencies — built directly on Effuse's pure `node:net`/`node:tls`
 * `RedisWireClient` + `RedisPubSubSubscriber` and `PgWireClient` (`LISTEN` / `pg_notify`).
 */
import { Effect, Schema } from "effect"
import {
  BroadcastError,
  type BroadcastBackplane,
  type BroadcastBackplaneEnvelope
} from "./broadcast.js"
import { PgWireClient, type PgConnectionOptions } from "./drivers/pgWire.js"
import {
  RedisPubSubSubscriber,
  RedisWireClient,
  type RedisConnectionOptions
} from "./drivers/redisWire.js"

export const DEFAULT_REDIS_BROADCAST_CHANNEL = "effuse:broadcast" as const
export const DEFAULT_PG_BROADCAST_CHANNEL = "effuse_broadcast" as const
export const PG_NOTIFY_MAX_PAYLOAD_BYTES = 8_000 as const
export const DEFAULT_PG_NOTIFY_SAFE_PAYLOAD_BYTES = 7_900 as const

export class BroadcastPayloadTooLargeError extends Schema.TaggedError<BroadcastPayloadTooLargeError>()(
  "BroadcastPayloadTooLargeError",
  {
    code: Schema.Literal("payload_too_large"),
    channel: Schema.String,
    payloadBytes: Schema.Int,
    maxPayloadBytes: Schema.Int,
    message: Schema.String
  }
) {}

export function assertPgNotifyPayloadBounded(
  serialized: string,
  channel: string,
  maxPayloadBytes: number = DEFAULT_PG_NOTIFY_SAFE_PAYLOAD_BYTES
): Effect.Effect<number, BroadcastPayloadTooLargeError> {
  const effectiveCeiling = Math.min(PG_NOTIFY_MAX_PAYLOAD_BYTES, Math.max(256, maxPayloadBytes))
  const payloadBytes = Buffer.byteLength(serialized, "utf8")
  if (payloadBytes > effectiveCeiling) {
    return Effect.fail(
      new BroadcastPayloadTooLargeError({
        code: "payload_too_large",
        channel,
        payloadBytes,
        maxPayloadBytes: effectiveCeiling,
        message: `[payload_too_large] PostgreSQL NOTIFY payload (${payloadBytes} bytes) exceeds ${effectiveCeiling}-byte maxPayloadBytes limit on channel "${channel}". Keep delta frames < 4 KiB or use Redis Pub/Sub.`
      })
    )
  }
  return Effect.succeed(payloadBytes)
}

function decodeBackplaneEnvelopeJson(raw: string): BroadcastBackplaneEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Partial<BroadcastBackplaneEnvelope> | null
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.originNodeId !== "string" ||
      !parsed.envelope ||
      typeof parsed.envelope !== "object" ||
      typeof parsed.envelope.channel !== "string" ||
      typeof parsed.envelope.event !== "string" ||
      typeof parsed.envelope.sentAtIso !== "string"
    ) {
      return null
    }
    return {
      originNodeId: parsed.originNodeId,
      envelope: {
        channel: parsed.envelope.channel,
        event: parsed.envelope.event,
        payload: parsed.envelope.payload,
        sentAtIso: parsed.envelope.sentAtIso
      },
      ...(typeof parsed.exceptSocketId === "string"
        ? { exceptSocketId: parsed.exceptSocketId }
        : {})
    }
  } catch {
    return null
  }
}

export interface RedisBroadcastBackplaneOptions {
  readonly redis: RedisConnectionOptions
  readonly channel?: string | undefined
}

/**
 * Multi-node Redis RESP2 Pub/Sub backplane using a dedicated publisher connection
 * and dedicated `RedisPubSubSubscriber` connection.
 */
export function createRedisPubSubBackplane(
  options: RedisBroadcastBackplaneOptions
): BroadcastBackplane {
  const redisChannel = options.channel?.trim() || DEFAULT_REDIS_BROADCAST_CHANNEL
  let pubClient: RedisWireClient | null = null
  let subClient: RedisPubSubSubscriber | null = null

  const ensurePubClient = (): Effect.Effect<RedisWireClient, BroadcastError> =>
    Effect.gen(function* () {
      if (pubClient !== null) return pubClient
      pubClient = yield* RedisWireClient.connect(options.redis).pipe(
        Effect.mapError(
          (err) =>
            new BroadcastError({
              code: "sink_delivery_failed",
              status: 503,
              channel: redisChannel,
              message: `Redis backplane publisher connect failed: ${err.message}`,
              cause: err
            })
        )
      )
      return pubClient
    })

  const ensureSubClient = (): Effect.Effect<RedisPubSubSubscriber, BroadcastError> =>
    Effect.gen(function* () {
      if (subClient !== null) return subClient
      subClient = yield* RedisPubSubSubscriber.connect(options.redis).pipe(
        Effect.mapError(
          (err) =>
            new BroadcastError({
              code: "sink_delivery_failed",
              status: 503,
              channel: redisChannel,
              message: `Redis backplane subscriber connect failed: ${err.message}`,
              cause: err
            })
        )
      )
      return subClient
    })

  return {
    name: `redis:${redisChannel}`,
    publish: (msg) =>
      Effect.gen(function* () {
        const client = yield* ensurePubClient()
        const serialized = JSON.stringify(msg)
        yield* client.publish(redisChannel, serialized).pipe(
          Effect.mapError(
            (err) =>
              new BroadcastError({
                code: "sink_delivery_failed",
                status: 502,
                channel: msg.envelope.channel,
                message: `Redis backplane PUBLISH failed: ${err.message}`,
                cause: err
              })
          )
        )
      }),
    subscribe: (onMessage) =>
      Effect.gen(function* () {
        const sub = yield* ensureSubClient()
        return yield* sub
          .subscribe(redisChannel, (rawMsg) => {
            const decoded = decodeBackplaneEnvelopeJson(rawMsg.message)
            if (decoded !== null) {
              onMessage(decoded)
            }
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new BroadcastError({
                  code: "sink_delivery_failed",
                  status: 503,
                  channel: redisChannel,
                  message: `Redis backplane SUBSCRIBE failed: ${err.message}`,
                  cause: err
                })
            )
          )
      }),
    close: () =>
      Effect.gen(function* () {
        const p = pubClient
        const s = subClient
        pubClient = null
        subClient = null
        if (s !== null) yield* Effect.ignore(s.close())
        if (p !== null) yield* Effect.ignore(p.close())
      })
  }
}

export interface PostgresBroadcastBackplaneOptions {
  readonly postgres: PgConnectionOptions
  readonly channel?: string | undefined
  readonly maxPayloadBytes?: number | undefined
}

/**
 * Multi-node PostgreSQL `LISTEN` / `NOTIFY` backplane built on Effuse's pure-TS
 * `PgWireClient`. Enforces PostgreSQL's 8000-byte `NOTIFY` payload limit fail-closed.
 */
export function createPostgresListenNotifyBackplane(
  options: PostgresBroadcastBackplaneOptions
): BroadcastBackplane {
  const pgChannel = options.channel?.trim() || DEFAULT_PG_BROADCAST_CHANNEL
  const maxPayloadBytes = Math.min(
    PG_NOTIFY_MAX_PAYLOAD_BYTES,
    Math.max(256, options.maxPayloadBytes ?? DEFAULT_PG_NOTIFY_SAFE_PAYLOAD_BYTES)
  )
  let pubClient: PgWireClient | null = null
  let listenClient: PgWireClient | null = null
  let listenRegistered = false

  const ensurePubClient = (): Effect.Effect<PgWireClient, BroadcastError> =>
    Effect.gen(function* () {
      if (pubClient !== null) return pubClient
      pubClient = yield* PgWireClient.connect(options.postgres).pipe(
        Effect.mapError(
          (err) =>
            new BroadcastError({
              code: "sink_delivery_failed",
              status: 503,
              channel: pgChannel,
              message: `PostgreSQL backplane publisher connect failed: ${err.message}`,
              cause: err
            })
        )
      )
      return pubClient
    })

  const ensureListenClient = (): Effect.Effect<PgWireClient, BroadcastError> =>
    Effect.gen(function* () {
      if (listenClient !== null) return listenClient
      listenClient = yield* PgWireClient.connect(options.postgres).pipe(
        Effect.mapError(
          (err) =>
            new BroadcastError({
              code: "sink_delivery_failed",
              status: 503,
              channel: pgChannel,
              message: `PostgreSQL backplane listener connect failed: ${err.message}`,
              cause: err
            })
        )
      )
      return listenClient
    })

  return {
    name: `postgres:${pgChannel}`,
    publish: (msg) =>
      Effect.gen(function* () {
        const serialized = JSON.stringify(msg)
        yield* assertPgNotifyPayloadBounded(serialized, msg.envelope.channel, maxPayloadBytes).pipe(
          Effect.mapError(
            (tooLarge) =>
              new BroadcastError({
                code: "sink_delivery_failed",
                status: 413,
                channel: msg.envelope.channel,
                message: tooLarge.message,
                cause: tooLarge
              })
          )
        )
        const client = yield* ensurePubClient()
        yield* client.notify(pgChannel, serialized).pipe(
          Effect.mapError(
            (err) =>
              new BroadcastError({
                code: "sink_delivery_failed",
                status: 502,
                channel: msg.envelope.channel,
                message: `PostgreSQL NOTIFY failed: ${err.message}`,
                cause: err
              })
          )
        )
      }),
    subscribe: (onMessage) =>
      Effect.gen(function* () {
        const client = yield* ensureListenClient()
        const removeListener = client.onNotification((n) => {
          if (n.channel !== pgChannel) return
          const decoded = decodeBackplaneEnvelopeJson(n.payload)
          if (decoded !== null) {
            onMessage(decoded)
          }
        })
        if (!listenRegistered) {
          yield* client.listen(pgChannel).pipe(
            Effect.mapError(
              (err) =>
                new BroadcastError({
                  code: "sink_delivery_failed",
                  status: 503,
                  channel: pgChannel,
                  message: `PostgreSQL LISTEN "${pgChannel}" failed: ${err.message}`,
                  cause: err
                })
            )
          )
          listenRegistered = true
        }
        return () =>
          Effect.gen(function* () {
            removeListener()
            if (listenClient !== null && listenRegistered) {
              listenRegistered = false
              yield* Effect.ignore(listenClient.unlisten(pgChannel))
            }
          })
      }),
    close: () =>
      Effect.gen(function* () {
        const p = pubClient
        const l = listenClient
        pubClient = null
        listenClient = null
        listenRegistered = false
        if (l !== null) yield* Effect.ignore(l.close())
        if (p !== null) yield* Effect.ignore(p.close())
      })
  }
}
