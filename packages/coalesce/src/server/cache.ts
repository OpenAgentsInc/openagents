/**
 * Schema-Validated Cache (`remember`, Stampede-Safe `flexible` SWR, O(1) `tags` Epoch Flush)
 * and Owner-Token Fenced Distributed Mutex Locks (`#15085`, `docs/cache.md`).
 */
import * as crypto from "node:crypto"
import { Clock, Context, Deferred, Duration, Effect, Exit, Layer, Option, Schema } from "effect"
import { Telemetry } from "./telemetry.js"

export class CacheLockTimeoutError extends Schema.TaggedError<CacheLockTimeoutError>()(
  "CacheLockTimeoutError",
  {
    lockName: Schema.String,
    message: Schema.String
  }
) {}

export interface FlexibleTtlOptions {
  readonly freshTtl: Duration.Input
  readonly staleTtl: Duration.Input
}

export interface LockAcquireOptions {
  readonly lease: Duration.Input
  readonly waitUpTo?: Duration.Input | undefined
  readonly pollInterval?: Duration.Input | undefined
}

export interface CacheLockLease {
  readonly name: string
  readonly ownerToken: string
  readonly release: Effect.Effect<boolean>
}

export interface TaggedCacheScope {
  readonly get: <S extends Schema.ConstraintDecoder<unknown>>(
    key: string,
    schema: S
  ) => Effect.Effect<Option.Option<S["Type"]>>
  readonly put: (key: string, value: unknown, ttl: Duration.Input) => Effect.Effect<void>
  readonly forget: (key: string) => Effect.Effect<void>
  readonly flush: () => Effect.Effect<void>
  readonly remember: <S extends Schema.ConstraintDecoder<unknown>, E, R>(
    key: string,
    schema: S,
    ttl: Duration.Input,
    compute: () => Effect.Effect<S["Type"], E, R>
  ) => Effect.Effect<S["Type"], E, R>
  readonly flexible: <S extends Schema.ConstraintDecoder<unknown>, E, R>(
    key: string,
    schema: S,
    options: FlexibleTtlOptions,
    compute: () => Effect.Effect<S["Type"], E, R>
  ) => Effect.Effect<S["Type"], E, R>
}

export interface CacheApi extends TaggedCacheScope {
  readonly storeName: "memory" | "database" | "redis"
  readonly tags: (tagNames: ReadonlyArray<string>) => TaggedCacheScope
  readonly acquireLock: (
    name: string,
    lease: Duration.Input
  ) => Effect.Effect<Option.Option<CacheLockLease>>
  readonly withLock: <A, E, R>(
    name: string,
    options: LockAcquireOptions,
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | CacheLockTimeoutError, R>
}

interface StoredCacheEntry {
  readonly value: unknown
  readonly storedAtMs: number
  readonly freshUntilMs: number
  readonly expiresAtMs: number
}

interface StoredLockEntry {
  readonly ownerToken: string
  readonly expiresAtMs: number
}

export interface CacheBackendAdapter {
  readonly storeName: "memory" | "database" | "redis"
  readonly readRaw: (storageKey: string, nowMs: number) => Effect.Effect<StoredCacheEntry | undefined>
  readonly writeRaw: (storageKey: string, entry: StoredCacheEntry) => Effect.Effect<void>
  readonly deleteRaw: (storageKey: string) => Effect.Effect<void>
  readonly clearAll: () => Effect.Effect<void>
}

function durationToMillisPositive(input: Duration.Input): number {
  return Math.max(1, Duration.toMillis(Duration.fromInputUnsafe(input)))
}

export class Cache extends Context.Service<Cache, CacheApi>()(
  "@openagentsinc/coalesce/server/Cache"
) {
  static readonly memoryLayer = (options?: {
    readonly storeName?: "memory" | "database" | "redis" | undefined
    readonly backend?: CacheBackendAdapter | undefined
  }): Layer.Layer<Cache> => {
    const entriesMap = new Map<string, StoredCacheEntry>()
    const tagEpochsMap = new Map<string, number>()
    const inFlightMap = new Map<string, Deferred.Deferred<Option.Option<unknown>>>()
    const locksMap = new Map<string, StoredLockEntry>()
    const storeName = options?.backend?.storeName ?? options?.storeName ?? "memory"

    const emitCacheTelemetry = (action: string, logicalKey: string) =>
      Effect.gen(function* () {
        const telOpt = yield* Effect.serviceOption(Telemetry)
        if (Option.isSome(telOpt)) {
          // Strictly export ONLY `store`, `action`, and scrubbed `key` — NEVER cached values!
          yield* telOpt.value.emit({
            event: "cache.operation",
            store: storeName,
            action,
            key: logicalKey
          })
        }
      })

    const readBackend = (
      storageKey: string,
      nowMs: number
    ): Effect.Effect<StoredCacheEntry | undefined> => {
      if (options?.backend) {
        return options.backend.readRaw(storageKey, nowMs)
      }
      return Effect.sync(() => {
        const found = entriesMap.get(storageKey)
        if (!found) return undefined
        if (nowMs >= found.expiresAtMs) {
          entriesMap.delete(storageKey)
          return undefined
        }
        return found
      })
    }

    const writeBackend = (storageKey: string, entry: StoredCacheEntry): Effect.Effect<void> => {
      if (options?.backend) {
        return options.backend.writeRaw(storageKey, entry)
      }
      return Effect.sync(() => {
        entriesMap.set(storageKey, entry)
      })
    }

    const deleteBackend = (storageKey: string): Effect.Effect<void> => {
      if (options?.backend) {
        return options.backend.deleteRaw(storageKey)
      }
      return Effect.sync(() => {
        entriesMap.delete(storageKey)
      })
    }

    const resolveScopedKey = (
      tagNames: ReadonlyArray<string>,
      rawKey: string
    ): Effect.Effect<string> =>
      Effect.sync(() => {
        if (tagNames.length === 0) return rawKey
        const sortedTags = [...tagNames].sort((a, b) => a.localeCompare(b))
        const prefix = sortedTags.map((t) => `${t}@${tagEpochsMap.get(t) ?? 0}`).join("|")
        return `tags[${prefix}]::${rawKey}`
      })

    const runSingleFlight = <A, E, R>(
      flightKey: string,
      compute: () => Effect.Effect<A, E, R>
    ): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        const existing = inFlightMap.get(flightKey)
        if (existing !== undefined) {
          const sharedOpt = yield* Deferred.await(existing)
          if (Option.isSome(sharedOpt)) {
            return sharedOpt.value as A
          }
          return yield* compute()
        }
        const gate = yield* Deferred.make<Option.Option<unknown>>()
        inFlightMap.set(flightKey, gate)
        const exit = yield* Effect.exit(compute())
        inFlightMap.delete(flightKey)
        if (Exit.isSuccess(exit)) {
          yield* Deferred.succeed(gate, Option.some(exit.value))
          return exit.value
        }
        yield* Deferred.succeed(gate, Option.none())
        return yield* Effect.failCause(exit.cause)
      })

    const createScope = (tagNames: ReadonlyArray<string>): TaggedCacheScope => {
      const getImpl: TaggedCacheScope["get"] = Effect.fn("Cache.get")(function* <
        S extends Schema.ConstraintDecoder<unknown>
      >(key: string, schema: S) {
        const nowMs = yield* Clock.currentTimeMillis
        const storageKey = yield* resolveScopedKey(tagNames, key)
        const entry = yield* readBackend(storageKey, nowMs)
        if (!entry) {
          yield* emitCacheTelemetry("miss", key)
          return Option.none()
        }
        const decoded = Schema.decodeUnknownOption(schema)(entry.value)
        if (Option.isNone(decoded)) {
          // Schema evolution mismatch -> treat as clean cache miss and purge stale entry!
          yield* deleteBackend(storageKey)
          yield* emitCacheTelemetry("schema_miss", key)
          return Option.none()
        }
        yield* emitCacheTelemetry("hit", key)
        return decoded
      })

      const putImpl: TaggedCacheScope["put"] = Effect.fn("Cache.put")(function* (
        key,
        value,
        ttl
      ) {
        const nowMs = yield* Clock.currentTimeMillis
        const ttlMs = durationToMillisPositive(ttl)
        const storageKey = yield* resolveScopedKey(tagNames, key)
        yield* writeBackend(storageKey, {
          value,
          storedAtMs: nowMs,
          freshUntilMs: nowMs + ttlMs,
          expiresAtMs: nowMs + ttlMs
        })
        yield* emitCacheTelemetry("put", key)
      })

      const forgetImpl: TaggedCacheScope["forget"] = Effect.fn("Cache.forget")(function* (key) {
        const storageKey = yield* resolveScopedKey(tagNames, key)
        yield* deleteBackend(storageKey)
        yield* emitCacheTelemetry("forget", key)
      })

      const flushImpl: TaggedCacheScope["flush"] = Effect.fn("Cache.flush")(function* () {
        if (tagNames.length === 0) {
          if (options?.backend) {
            yield* options.backend.clearAll()
          } else {
            entriesMap.clear()
          }
          yield* emitCacheTelemetry("flush_all", "global")
          return
        }
        for (const t of tagNames) {
          tagEpochsMap.set(t, (tagEpochsMap.get(t) ?? 0) + 1)
        }
        yield* emitCacheTelemetry("flush_tags", tagNames[0] ?? "tags")
      })

      const rememberImpl: TaggedCacheScope["remember"] = <
        S extends Schema.ConstraintDecoder<unknown>,
        E,
        R
      >(
        key: string,
        schema: S,
        ttl: Duration.Input,
        compute: () => Effect.Effect<S["Type"], E, R>
      ): Effect.Effect<S["Type"], E, R> =>
        Effect.gen(function* () {
          const cached = yield* getImpl(key, schema)
          if (Option.isSome(cached)) {
            return cached.value
          }
          const storageKey = yield* resolveScopedKey(tagNames, key)
          return yield* runSingleFlight(storageKey, () =>
            Effect.gen(function* () {
              const recheck = yield* getImpl(key, schema)
              if (Option.isSome(recheck)) {
                return recheck.value
              }
              const fresh = yield* compute()
              yield* putImpl(key, fresh, ttl)
              return fresh
            })
          )
        })

      const flexibleImpl: TaggedCacheScope["flexible"] = <
        S extends Schema.ConstraintDecoder<unknown>,
        E,
        R
      >(
        key: string,
        schema: S,
        flexOpts: FlexibleTtlOptions,
        compute: () => Effect.Effect<S["Type"], E, R>
      ): Effect.Effect<S["Type"], E, R> =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const freshMs = durationToMillisPositive(flexOpts.freshTtl)
          const staleMs = Math.max(freshMs, durationToMillisPositive(flexOpts.staleTtl))
          const storageKey = yield* resolveScopedKey(tagNames, key)
          const entry = yield* readBackend(storageKey, nowMs)

          const refreshAndStore = () =>
            runSingleFlight(`swr:${storageKey}`, () =>
              Effect.gen(function* () {
                const computed = yield* compute()
                const writeAt = yield* Clock.currentTimeMillis
                yield* writeBackend(storageKey, {
                  value: computed,
                  storedAtMs: writeAt,
                  freshUntilMs: writeAt + freshMs,
                  expiresAtMs: writeAt + staleMs
                })
                yield* emitCacheTelemetry("put", key)
                return computed
              })
            )

          if (entry !== undefined) {
            const decoded = Schema.decodeUnknownOption(schema)(entry.value)
            if (Option.isSome(decoded)) {
              if (nowMs < entry.freshUntilMs) {
                yield* emitCacheTelemetry("hit", key)
                return decoded.value
              }
              // Stale-while-revalidate window: return cached value immediately, refresh in background!
              yield* emitCacheTelemetry("stale_hit", key)
              yield* Effect.forkDetach(Effect.ignore(refreshAndStore()))
              return decoded.value
            }
            yield* deleteBackend(storageKey)
          }

          yield* emitCacheTelemetry("miss", key)
          return yield* refreshAndStore()
        })

      return {
        get: getImpl,
        put: putImpl,
        forget: forgetImpl,
        flush: flushImpl,
        remember: rememberImpl,
        flexible: flexibleImpl
      }
    }

    const rootScope = createScope([])

    const acquireLock: CacheApi["acquireLock"] = Effect.fn("Cache.acquireLock")(function* (
      name,
      lease
    ) {
      const nowMs = yield* Clock.currentTimeMillis
      const leaseMs = durationToMillisPositive(lease)
      const ownerToken = crypto.randomUUID()
      const current = locksMap.get(name)
      if (current && current.expiresAtMs > nowMs) {
        return Option.none()
      }
      locksMap.set(name, {
        ownerToken,
        expiresAtMs: nowMs + leaseMs
      })
      yield* emitCacheTelemetry("lock_acquire", name)
      const release = Effect.sync(() => {
        const active = locksMap.get(name)
        // Owner-token fenced release: an expired holder NEVER unlocks a newer owner's lease!
        if (!active || active.ownerToken !== ownerToken) {
          return false
        }
        locksMap.delete(name)
        return true
      })
      return Option.some({
        name,
        ownerToken,
        release
      })
    })

    const withLock: CacheApi["withLock"] = <A, E, R>(
      name: string,
      lockOpts: LockAcquireOptions,
      effect: Effect.Effect<A, E, R>
    ): Effect.Effect<A, E | CacheLockTimeoutError, R> =>
      Effect.gen(function* () {
        const startMs = yield* Clock.currentTimeMillis
        const waitMs =
          lockOpts.waitUpTo !== undefined
            ? Math.max(0, Duration.toMillis(Duration.fromInputUnsafe(lockOpts.waitUpTo)))
            : 0
        const pollMs =
          lockOpts.pollInterval !== undefined
            ? Math.max(5, Duration.toMillis(Duration.fromInputUnsafe(lockOpts.pollInterval)))
            : 20

        let leaseOpt = yield* acquireLock(name, lockOpts.lease)
        while (Option.isNone(leaseOpt)) {
          const nowMs = yield* Clock.currentTimeMillis
          if (nowMs - startMs >= waitMs) {
            return yield* new CacheLockTimeoutError({
              lockName: name,
              message: `Timed out waiting for cache lock "${name}".`
            })
          }
          const remaining = Math.max(1, waitMs - (nowMs - startMs))
          yield* Effect.sleep(Duration.millis(Math.min(pollMs, remaining)))
          leaseOpt = yield* acquireLock(name, lockOpts.lease)
        }

        const lease = leaseOpt.value
        return yield* Effect.ensuring(effect, Effect.ignore(lease.release))
      })

    return Layer.succeed(
      Cache,
      Cache.of({
        ...rootScope,
        storeName,
        tags: (tagNames) => createScope(tagNames),
        acquireLock,
        withLock
      })
    )
  }

  static readonly layer = Cache.memoryLayer
}
