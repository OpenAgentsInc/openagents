import { createHash } from "node:crypto"
import { Clock, Context, Deferred, Effect, Exit, Layer } from "effect"

/**
 * Pure Effect cache store implementing MCP `2026-07-28` `CacheableResult`
 * (`ttlMs` + `cacheScope: "public" | "private"`).
 *
 * Security & correctness guarantees:
 *  - `ttlMs <= 0` or missing hints are NEVER stored.
 *  - `cacheScope: "private"` entries are strictly isolated by `principalKey`
 *    (account / session / token identity) and can NEVER bleed across principals.
 *  - `cacheScope: "public"` entries share a `(serverUrl, method, paramsHash)` slot
 *    across principals while still respecting `ttlMs` and explicit invalidations.
 *  - Single-flight deduplication coalesces concurrent cold misses per cache key.
 *  - Uses Effect `Clock` so expiry is 100% deterministic under `TestClock`.
 */

export type McpCacheScope = "public" | "private"

export interface McpCacheHint {
  readonly ttlMs: number
  readonly cacheScope: McpCacheScope
}

export interface McpCacheKey {
  readonly serverUrl: string
  readonly principalKey: string
  readonly method: string
  readonly params?: unknown
}

export interface McpCacheStats {
  readonly size: number
  readonly hits: number
  readonly misses: number
  readonly evictions: number
}

export interface McpCacheStoreApi {
  readonly get: <A>(key: McpCacheKey) => Effect.Effect<A | undefined>
  readonly set: <A>(
    key: McpCacheKey,
    value: A,
    hint: McpCacheHint | undefined
  ) => Effect.Effect<boolean>
  readonly getOrFetch: <A, E, R>(
    key: McpCacheKey,
    fetch: Effect.Effect<{ readonly value: A; readonly cacheHint: McpCacheHint | undefined }, E, R>
  ) => Effect.Effect<{ readonly value: A; readonly fromCache: boolean }, E, R>
  readonly invalidateServer: (serverUrl: string) => Effect.Effect<number>
  readonly invalidatePrincipal: (principalKey: string) => Effect.Effect<number>
  readonly invalidateMethod: (serverUrl: string, method: string) => Effect.Effect<number>
  readonly clear: () => Effect.Effect<void>
  readonly stats: () => Effect.Effect<McpCacheStats>
}

interface CacheEntry {
  readonly serverUrl: string
  readonly principalKey: string | null
  readonly method: string
  readonly scope: McpCacheScope
  readonly value: unknown
  readonly expiresAtMs: number
}

const stableStringify = (value: unknown): string => {
  if (value === null || value === undefined) return "null"
  if (typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`
}

const hashParams = (params: unknown): string =>
  createHash("sha256").update(stableStringify(params ?? null), "utf8").digest("hex").slice(0, 24)

const makeStorageKey = (
  scope: McpCacheScope,
  serverUrl: string,
  principalKey: string,
  method: string,
  paramsHash: string
): string => {
  const normServer = serverUrl.trim().replace(/\/+$/, "")
  const owner = scope === "public" ? "__public__" : principalKey
  return `${scope}\0${normServer}\0${owner}\0${method}\0${paramsHash}`
}

export class McpCacheStore extends Context.Service<McpCacheStore, McpCacheStoreApi>()(
  "openagents/mcp/CacheStore"
) {
  static readonly makeMemory = (options?: {
    readonly maxEntries?: number | undefined
    readonly maxTtlMs?: number | undefined
  }): McpCacheStoreApi => {
    const maxEntries = Math.max(16, options?.maxEntries ?? 1_024)
    const maxTtlMs = Math.max(1_000, options?.maxTtlMs ?? 60 * 60_000)

    const entries = new Map<string, CacheEntry>()
    const inFlight = new Map<string, Deferred.Deferred<unknown, unknown>>()
    let hits = 0
    let misses = 0
    let evictions = 0

    const evictIfNeeded = () => {
      while (entries.size > maxEntries) {
        const oldestKey = entries.keys().next().value
        if (oldestKey === undefined) break
        entries.delete(oldestKey)
        evictions += 1
      }
    }

    const readLive = <A>(storageKey: string, nowMs: number): A | undefined => {
      const entry = entries.get(storageKey)
      if (!entry) return undefined
      if (nowMs >= entry.expiresAtMs) {
        entries.delete(storageKey)
        return undefined
      }
      // Refresh LRU insertion order
      entries.delete(storageKey)
      entries.set(storageKey, entry)
      return entry.value as A
    }

    const lookup = <A>(key: McpCacheKey, nowMs: number): A | undefined => {
      const pHash = hashParams(key.params)
      // Always prefer principal-scoped private entry first, then public entry.
      const privateKey = makeStorageKey("private", key.serverUrl, key.principalKey, key.method, pHash)
      const privateHit = readLive<A>(privateKey, nowMs)
      if (privateHit !== undefined) return privateHit
      const publicKey = makeStorageKey("public", key.serverUrl, key.principalKey, key.method, pHash)
      return readLive<A>(publicKey, nowMs)
    }

    const writeEntry = <A>(
      key: McpCacheKey,
      value: A,
      hint: McpCacheHint | undefined,
      nowMs: number
    ): boolean => {
      if (!hint) return false
      if (!Number.isFinite(hint.ttlMs) || hint.ttlMs <= 0) return false
      const effectiveTtlMs = Math.min(Math.floor(hint.ttlMs), maxTtlMs)
      if (effectiveTtlMs <= 0) return false
      const scope: McpCacheScope = hint.cacheScope === "public" ? "public" : "private"
      const pHash = hashParams(key.params)
      const normServer = key.serverUrl.trim().replace(/\/+$/, "")
      const storageKey = makeStorageKey(scope, normServer, key.principalKey, key.method, pHash)
      entries.delete(storageKey)
      entries.set(storageKey, {
        serverUrl: normServer,
        principalKey: scope === "private" ? key.principalKey : null,
        method: key.method,
        scope,
        value,
        expiresAtMs: nowMs + effectiveTtlMs
      })
      evictIfNeeded()
      return true
    }

    return McpCacheStore.of({
      get: <A>(key: McpCacheKey) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const found = lookup<A>(key, nowMs)
          if (found !== undefined) {
            hits += 1
          } else {
            misses += 1
          }
          return found
        }),

      set: (key, value, hint) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          return writeEntry(key, value, hint, nowMs)
        }),

      getOrFetch: <A, E, R>(
        key: McpCacheKey,
        fetch: Effect.Effect<{ readonly value: A; readonly cacheHint: McpCacheHint | undefined }, E, R>
      ) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const existing = lookup<A>(key, nowMs)
          if (existing !== undefined) {
            hits += 1
            return { value: existing, fromCache: true }
          }
          misses += 1

          const pHash = hashParams(key.params)
          const flightKey = makeStorageKey("private", key.serverUrl, key.principalKey, key.method, pHash)
          const pending = inFlight.get(flightKey)
          if (pending !== undefined) {
            const value = yield* Deferred.await(pending as Deferred.Deferred<A, E>)
            return { value, fromCache: true }
          }

          const deferred = yield* Deferred.make<unknown, unknown>()
          inFlight.set(flightKey, deferred)

          const exit = yield* Effect.exit(fetch)
          inFlight.delete(flightKey)

          if (Exit.isSuccess(exit)) {
            const { value, cacheHint } = exit.value
            const writeNow = yield* Clock.currentTimeMillis
            writeEntry(key, value, cacheHint, writeNow)
            yield* Deferred.succeed(deferred, value)
            return { value, fromCache: false }
          }

          yield* Deferred.failCause(deferred, exit.cause)
          return yield* Effect.failCause(exit.cause)
        }),

      invalidateServer: (serverUrl) =>
        Effect.sync(() => {
          const norm = serverUrl.trim().replace(/\/+$/, "")
          let removed = 0
          for (const [k, entry] of entries) {
            if (entry.serverUrl === norm) {
              entries.delete(k)
              removed += 1
            }
          }
          return removed
        }),

      invalidatePrincipal: (principalKey) =>
        Effect.sync(() => {
          let removed = 0
          for (const [k, entry] of entries) {
            if (entry.principalKey === principalKey) {
              entries.delete(k)
              removed += 1
            }
          }
          return removed
        }),

      invalidateMethod: (serverUrl, method) =>
        Effect.sync(() => {
          const norm = serverUrl.trim().replace(/\/+$/, "")
          let removed = 0
          for (const [k, entry] of entries) {
            if (entry.serverUrl === norm && entry.method === method) {
              entries.delete(k)
              removed += 1
            }
          }
          return removed
        }),

      clear: () =>
        Effect.sync(() => {
          entries.clear()
        }),

      stats: () =>
        Effect.sync(() => ({
          size: entries.size,
          hits,
          misses,
          evictions
        }))
    })
  }

  static readonly layerMemory = (options?: {
    readonly maxEntries?: number | undefined
    readonly maxTtlMs?: number | undefined
  }) => Layer.succeed(McpCacheStore, McpCacheStore.makeMemory(options))
}
