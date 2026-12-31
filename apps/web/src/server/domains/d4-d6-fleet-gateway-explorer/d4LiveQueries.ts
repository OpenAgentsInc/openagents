/**
 * Domain D4 Zero-Hop Realtime Coordinator & `D4_LIVE_QUERIES`
 * (`desktop:watchExec`, `desktop:listHosts`, `desktop:pendingExecs` — `#15133`).
 *
 * Replaces legacy loopback WebSocket hops with direct
 * `BroadcastHub` / `BroadcastBackplane` topic invalidation (`afterCommit` via
 * `CurrentTransactionBuffer`) so an exec dispatched on Replica A wakes immediately
 * (`< 25 ms`, `0` polling) when Replica B commits completion.
 */
import { randomUUID } from "node:crypto"
import {
  type AnyLiveQueryDefinition,
  type BroadcastHub,
  createBroadcastHub,
  createChannelRegistry,
  createChannelSubscriptionContext,
  createLiveQueryInvalidator,
  type DbApi,
  ensureLiveQueryInternalChannelRegistered,
  LiveQuery,
  type LiveQueryContext,
  type LiveQueryInvalidatorApi,
  liveQueryTopicChannel
} from "@openagentsinc/server-core/server"
import { Clock, Duration, Effect, Option, Schema } from "effect"
import type { BlobRegistryApi } from "../../db/index.ts"
import {
  decodeRowFromSql,
  desktopExecsTable,
  desktopGrantsTable,
  desktopHostsTable
} from "../../db/index.ts"
import { NIP_REACH_PRESENCE_TTL_MS } from "@openagentsinc/shared/desktop-host.ts"

export const desktopExecTopic = (accountId: string, execId: string): string =>
  `desktop:exec:${accountId.trim()}:${execId.trim()}`

export const desktopExecOpTopic = (accountId: string, requestId: string): string =>
  `desktop:exec_op:${accountId.trim()}:${requestId.trim()}`

export const desktopControlTopic = (accountId: string, commandId: string): string =>
  `desktop:control:${accountId.trim()}:${commandId.trim()}`

export const desktopHostPendingTopic = (accountId: string, hostId: string): string =>
  `desktop:pending:${accountId.trim()}:${hostId.trim()}`

export const desktopHostsAccountTopic = (accountId: string): string =>
  `desktop:hosts:${accountId.trim()}`

export interface DesktopRealtimeCoordinator {
  readonly hub: BroadcastHub
  readonly invalidator: LiveQueryInvalidatorApi
  readonly ensureBackplaneStarted: Effect.Effect<void>
  readonly invalidateTopics: (topics: ReadonlyArray<string>) => Effect.Effect<void>
  readonly waitForTopicWakeup: <T>(
    topic: string,
    timeoutMs: number,
    checkReady: Effect.Effect<T | null>
  ) => Effect.Effect<Option.Option<T>>
  readonly waitForTopicSignal: (topic: string, timeoutMs: number) => Effect.Effect<void>
}

export const createDesktopRealtimeCoordinator = (options?: {
  readonly broadcastHub?: BroadcastHub | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
}): DesktopRealtimeCoordinator => {
  const hub =
    options?.broadcastHub ??
    createBroadcastHub({
      registry: createChannelRegistry()
    })
  ensureLiveQueryInternalChannelRegistered(hub)
  const invalidator = options?.liveQueryInvalidator ?? createLiveQueryInvalidator(hub)
  let backplaneInitialized = false

  const ensureBackplaneStarted: Effect.Effect<void> = Effect.suspend(() => {
    if (backplaneInitialized) return Effect.void
    backplaneInitialized = true
    return Effect.ignore(hub.startBackplane())
  })

  const invalidateTopics = (topics: ReadonlyArray<string>): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* ensureBackplaneStarted
      yield* Effect.asVoid(invalidator.invalidateTopics(topics))
    })

  const waitForTopicWakeup = <T>(
    topic: string,
    timeoutMs: number,
    checkReady: Effect.Effect<T | null>
  ): Effect.Effect<Option.Option<T>> =>
    Effect.gen(function* () {
      yield* ensureBackplaneStarted
      const channel = liveQueryTopicChannel(topic)
      const socketId = `d4-waiter-${randomUUID()}`
      const wakeListeners: Array<() => void> = []
      let pendingSignal = false

      yield* Effect.ignore(
        hub.subscribeSocket({
          channel,
          socket: {
            socketId,
            send: () => {
              if (wakeListeners.length > 0) {
                const current = wakeListeners.splice(0, wakeListeners.length)
                for (const fn of current) {
                  fn()
                }
              } else {
                pendingSignal = true
              }
            }
          },
          ctx: createChannelSubscriptionContext({ socketId })
        })
      )

      return yield* Effect.ensuring(
        Effect.gen(function* () {
          const startedMs = yield* Clock.currentTimeMillis
          const deadlineMs = startedMs + Math.max(1, Math.trunc(timeoutMs))

          while (true) {
            pendingSignal = false
            const ready = yield* checkReady
            if (ready !== null) {
              return Option.some(ready)
            }
            const nowMs = yield* Clock.currentTimeMillis
            const remainingMs = deadlineMs - nowMs
            if (remainingMs <= 0) {
              return Option.none<T>()
            }
            if (!pendingSignal) {
              yield* Effect.callback<void>((resume) => {
                if (pendingSignal) {
                  pendingSignal = false
                  resume(Effect.void)
                  return Effect.void
                }
                const onWake = () => {
                  resume(Effect.void)
                }
                wakeListeners.push(onWake)
                return Effect.sync(() => {
                  const idx = wakeListeners.indexOf(onWake)
                  if (idx >= 0) {
                    wakeListeners.splice(idx, 1)
                  }
                })
              }).pipe(
                Effect.timeoutOption(Duration.millis(Math.max(1, remainingMs))),
                Effect.asVoid
              )
            }
          }
        }),
        Effect.sync(() => {
          hub.unsubscribeSocket(channel, socketId)
        })
      )
    })

  const waitForTopicSignal = (topic: string, timeoutMs: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* ensureBackplaneStarted
      const channel = liveQueryTopicChannel(topic)
      const socketId = `d4-sig-${randomUUID()}`
      let signalled = false
      let wakeFn: (() => void) | null = null

      yield* Effect.ignore(
        hub.subscribeSocket({
          channel,
          socket: {
            socketId,
            send: () => {
              if (wakeFn !== null) {
                const fn = wakeFn
                wakeFn = null
                fn()
              } else {
                signalled = true
              }
            }
          },
          ctx: createChannelSubscriptionContext({ socketId })
        })
      )

      yield* Effect.ensuring(
        Effect.callback<void>((resume) => {
          if (signalled) {
            signalled = false
            resume(Effect.void)
            return Effect.void
          }
          wakeFn = () => {
            resume(Effect.void)
          }
          return Effect.sync(() => {
            wakeFn = null
          })
        }).pipe(
          Effect.timeoutOption(Duration.millis(Math.max(1, Math.trunc(timeoutMs)))),
          Effect.asVoid
        ),
        Effect.sync(() => {
          hub.unsubscribeSocket(channel, socketId)
        })
      )
    })

  return {
    hub,
    invalidator,
    ensureBackplaneStarted,
    invalidateTopics,
    waitForTopicWakeup,
    waitForTopicSignal
  }
}

const extractActorAccountId = (ctx: LiveQueryContext<unknown>): string | null => {
  const actor = ctx.actor
  if (typeof actor === "string" && actor.trim().length > 0) {
    return actor.trim()
  }
  if (typeof actor === "object" && actor !== null) {
    const rec = actor as Record<string, unknown>
    const candidate = rec["accountId"] ?? rec["sub"] ?? rec["id"]
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim()
    }
  }
  return null
}

const WatchExecArgsSchema = Schema.Struct({
  accountId: Schema.String,
  execId: Schema.String
})

const WatchExecResultSchema = Schema.NullOr(
  Schema.Struct({
    execId: Schema.String,
    accountId: Schema.String,
    hostId: Schema.String,
    grantId: Schema.String,
    epoch: Schema.Number,
    status: Schema.String,
    command: Schema.String,
    cwd: Schema.String,
    timeoutMs: Schema.Number,
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    stdout: Schema.String,
    stdoutStorageId: Schema.NullOr(Schema.String),
    stderr: Schema.String,
    truncated: Schema.Boolean,
    durationMs: Schema.NullOr(Schema.Number),
    refusalCode: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    createdMs: Schema.Number,
    completedMs: Schema.NullOr(Schema.Number)
  })
)

const ListHostsArgsSchema = Schema.Struct({
  accountId: Schema.String
})

const ListHostsResultSchema = Schema.Array(
  Schema.Struct({
    hostId: Schema.String,
    accountId: Schema.String,
    label: Schema.String,
    hostname: Schema.String,
    platform: Schema.String,
    arch: Schema.String,
    generation: Schema.Number,
    epoch: Schema.Number,
    online: Schema.Boolean,
    lastSeenMs: Schema.Number,
    activeGrantCount: Schema.Number
  })
)

const PendingExecsArgsSchema = Schema.Struct({
  accountId: Schema.String,
  hostId: Schema.String
})

const PendingExecsResultSchema = Schema.Array(
  Schema.Struct({
    execId: Schema.String,
    hostId: Schema.String,
    grantId: Schema.String,
    epoch: Schema.Number,
    command: Schema.String,
    cwd: Schema.String,
    timeoutMs: Schema.Number,
    createdMs: Schema.Number
  })
)

/**
 * Builds the 3 typed Domain-D4 `LiveQuery` definitions (`desktop:watchExec`,
 * `desktop:listHosts`, `desktop:pendingExecs`) bound to `db` and `blobRegistry`.
 */
export const createD4LiveQueries = (deps: {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | null | undefined
}): ReadonlyArray<AnyLiveQueryDefinition> => {
  const q = deps.db.quoteIdent

  const watchExec = LiveQuery.define({
    name: "desktop:watchExec",
    argsSchema: WatchExecArgsSchema,
    resultSchema: WatchExecResultSchema,
    topics: (args) => [desktopExecTopic(args.accountId, args.execId)],
    authorize: (args, ctx) => extractActorAccountId(ctx) === args.accountId.trim(),
    run: (args) =>
      Effect.gen(function* () {
        const rows = yield* deps.db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_execs")} WHERE ${q("exec_id")} = ? AND ${q("account_id")} = ? LIMIT 1`,
            [args.execId.trim(), args.accountId.trim()]
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const raw = rows[0]
        if (!raw) return null
        const doc = decodeRowFromSql<Record<string, unknown>>(desktopExecsTable, raw)
        const storageId =
          typeof doc["stdoutStorageId"] === "string" && doc["stdoutStorageId"].length > 0
            ? doc["stdoutStorageId"]
            : null
        let stdout = String(doc["stdout"] ?? "")
        if (storageId !== null && stdout.length === 0 && deps.blobRegistry) {
          const loaded = yield* deps.blobRegistry.getBlobBytes(storageId).pipe(
            Effect.map((res) => Buffer.from(res.bytes).toString("utf8")),
            Effect.orElseSucceed(() => "")
          )
          stdout = loaded
        }
        return {
          execId: String(doc["execId"]),
          accountId: String(doc["accountId"]),
          hostId: String(doc["hostId"]),
          grantId: String(doc["grantId"]),
          epoch: Number(doc["epoch"]),
          status: String(doc["status"]),
          command: String(doc["command"]),
          cwd: String(doc["cwd"]),
          timeoutMs: Number(doc["timeoutMs"]),
          exitCode:
            doc["exitCode"] === null || doc["exitCode"] === undefined
              ? null
              : Number(doc["exitCode"]),
          signal:
            doc["signal"] === null || doc["signal"] === undefined ? null : String(doc["signal"]),
          stdout,
          stdoutStorageId: storageId,
          stderr: String(doc["stderr"] ?? ""),
          truncated: Boolean(doc["truncated"]),
          durationMs:
            doc["durationMs"] === null || doc["durationMs"] === undefined
              ? null
              : Number(doc["durationMs"]),
          refusalCode:
            doc["refusalCode"] === null || doc["refusalCode"] === undefined
              ? null
              : String(doc["refusalCode"]),
          error: doc["error"] === null || doc["error"] === undefined ? null : String(doc["error"]),
          createdMs: Number(doc["createdMs"]),
          completedMs:
            doc["completedMs"] === null || doc["completedMs"] === undefined
              ? null
              : Number(doc["completedMs"])
        }
      })
  })

  const listHosts = LiveQuery.define({
    name: "desktop:listHosts",
    argsSchema: ListHostsArgsSchema,
    resultSchema: ListHostsResultSchema,
    topics: (args) => [desktopHostsAccountTopic(args.accountId)],
    authorize: (args, ctx) => extractActorAccountId(ctx) === args.accountId.trim(),
    run: (args) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        const acct = args.accountId.trim()
        const [hostRows, grantRows] = yield* Effect.all([
          deps.db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_hosts")} WHERE ${q("account_id")} = ? ORDER BY ${q("last_seen_ms")} DESC`,
              [acct]
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
          deps.db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_grants")} WHERE ${q("account_id")} = ?`,
              [acct]
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        ])
        const grants = grantRows.map((r) =>
          decodeRowFromSql<Record<string, unknown>>(desktopGrantsTable, r)
        )
        return hostRows.map((r) => {
          const h = decodeRowFromSql<Record<string, unknown>>(desktopHostsTable, r)
          const hostId = String(h["hostId"])
          const epoch = Number(h["epoch"])
          const lastSeenMs = Number(h["lastSeenMs"])
          const activeGrantCount = grants.filter(
            (g) =>
              g["hostId"] === hostId &&
              Number(g["epoch"]) === epoch &&
              g["revokedMs"] === undefined &&
              Number(g["expiresMs"]) > nowMs
          ).length
          return {
            hostId,
            accountId: acct,
            label: String(h["label"]),
            hostname: String(h["hostname"]),
            platform: String(h["platform"]),
            arch: String(h["arch"]),
            generation: Number(h["generation"]),
            epoch,
            online: nowMs - lastSeenMs <= NIP_REACH_PRESENCE_TTL_MS,
            lastSeenMs,
            activeGrantCount
          }
        })
      })
  })

  const pendingExecs = LiveQuery.define({
    name: "desktop:pendingExecs",
    argsSchema: PendingExecsArgsSchema,
    resultSchema: PendingExecsResultSchema,
    topics: (args) => [desktopHostPendingTopic(args.accountId, args.hostId)],
    authorize: (args, ctx) => extractActorAccountId(ctx) === args.accountId.trim(),
    run: (args) =>
      Effect.gen(function* () {
        const rows = yield* deps.db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_execs")} WHERE ${q("account_id")} = ? AND ${q("host_id")} = ? AND ${q("status")} = ? ORDER BY ${q("created_ms")} ASC`,
            [args.accountId.trim(), args.hostId.trim(), "pending"]
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        return rows.map((r) => {
          const d = decodeRowFromSql<Record<string, unknown>>(desktopExecsTable, r)
          return {
            execId: String(d["execId"]),
            hostId: String(d["hostId"]),
            grantId: String(d["grantId"]),
            epoch: Number(d["epoch"]),
            command: String(d["command"]),
            cwd: String(d["cwd"]),
            timeoutMs: Number(d["timeoutMs"]),
            createdMs: Number(d["createdMs"])
          }
        })
      })
  })

  return [watchExec, listHosts, pendingExecs]
}

export const D4_LIVE_QUERY_NAMES = [
  "desktop:watchExec",
  "desktop:listHosts",
  "desktop:pendingExecs"
] as const
