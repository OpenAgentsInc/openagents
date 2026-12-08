/**
 * Effect v4 `Cache` + `Ref` + `Context.Service` implementations for GitHub
 * webhook delivery deduplication and PR fix iteration tracking (#14510).
 *
 * Respects Effect `Clock` / `TestClock` for deterministic TTL eviction tests.
 */
import { Cache, Context, Duration, Effect, Layer, Ref } from "effect"

export interface WebhookDeliveryDeduplicatorApi {
  readonly has: (deliveryId: string) => Effect.Effect<boolean>
  readonly recordIfNew: (deliveryId: string) => Effect.Effect<boolean>
  readonly clear: Effect.Effect<void>
}

export class WebhookDeliveryDeduplicatorService extends Context.Service<
  WebhookDeliveryDeduplicatorService,
  WebhookDeliveryDeduplicatorApi
>()("@openagentsinc/web/WebhookDeliveryDeduplicatorService") {}

/**
 * Builds a bounded TTL-evicting `WebhookDeliveryDeduplicatorService` backed by
 * Effect `Cache.make` (respecting `Clock` / `TestClock`) (#14510).
 */
export const makeWebhookDeliveryDeduplicatorLayer = (options?: {
  readonly capacity?: number | undefined
  readonly ttlMs?: number | undefined
}): Layer.Layer<WebhookDeliveryDeduplicatorService> =>
  Layer.effect(
    WebhookDeliveryDeduplicatorService,
    Effect.gen(function*() {
      const capacity = Math.max(1, Math.floor(options?.capacity ?? 4_096))
      const ttlMs = Math.max(1, Math.floor(options?.ttlMs ?? 24 * 60 * 60 * 1_000))
      const cache = yield* Cache.make<string, true>({
        capacity,
        timeToLive: Duration.millis(ttlMs),
        lookup: () => Effect.succeed(true as const)
      })

      const has = Effect.fn("WebhookDeliveryDeduplicator.has")(function*(deliveryId: string) {
        const key = deliveryId.trim()
        if (key.length === 0) return false
        return yield* Cache.has(cache, key)
      })

      const recordIfNew = Effect.fn("WebhookDeliveryDeduplicator.recordIfNew")(function*(
        deliveryId: string
      ) {
        const key = deliveryId.trim()
        if (key.length === 0) return false
        const alreadySeen = yield* Cache.has(cache, key)
        if (alreadySeen) return false
        yield* Cache.set(cache, key, true as const)
        return true
      })

      return {
        has,
        recordIfNew,
        clear: Cache.invalidateAll(cache)
      }
    })
  )

export interface PrFixIterationTrackerApi {
  readonly size: Effect.Effect<number>
  readonly getCount: (repoSlug: string, prNumber: number) => Effect.Effect<number>
  readonly setCount: (
    repoSlug: string,
    prNumber: number,
    nextCount: number
  ) => Effect.Effect<number>
  readonly reset: (repoSlug: string, prNumber: number) => Effect.Effect<void>
  readonly clear: Effect.Effect<void>
}

export class PrFixIterationTrackerService extends Context.Service<
  PrFixIterationTrackerService,
  PrFixIterationTrackerApi
>()("@openagentsinc/web/PrFixIterationTrackerService") {}

const makePrKey = (repoSlug: string, prNumber: number): string => {
  const n = typeof prNumber === "number" && Number.isFinite(prNumber) ? Math.floor(prNumber) : 0
  return `${repoSlug.trim().toLowerCase()}#${n}`
}

/**
 * Builds a bounded LRU `PrFixIterationTrackerService` backed by Effect `Ref` (#14510).
 */
export const makePrFixIterationTrackerLayer = (options?: {
  readonly maxEntries?: number | undefined
}): Layer.Layer<PrFixIterationTrackerService> =>
  Layer.effect(
    PrFixIterationTrackerService,
    Effect.gen(function*() {
      const maxEntries = Math.max(1, Math.floor(options?.maxEntries ?? 2_048))
      const countsRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map())

      const getCount = Effect.fn("PrFixIterationTracker.getCount")(function*(
        repoSlug: string,
        prNumber: number
      ) {
        const key = makePrKey(repoSlug, prNumber)
        return yield* Ref.modify(countsRef, (map) => {
          const val = map.get(key)
          if (val === undefined) return [0, map] as const
          const next = new Map(map)
          next.delete(key)
          next.set(key, val)
          return [val, next] as const
        })
      })

      const setCount = Effect.fn("PrFixIterationTracker.setCount")(function*(
        repoSlug: string,
        prNumber: number,
        nextCount: number
      ) {
        const key = makePrKey(repoSlug, prNumber)
        const normalized = Math.max(0, Math.floor(nextCount))
        return yield* Ref.modify(countsRef, (map) => {
          const next = new Map(map)
          next.delete(key)
          if (normalized > 0) {
            next.set(key, normalized)
            while (next.size > maxEntries) {
              const oldest = next.keys().next().value
              if (oldest === undefined) break
              next.delete(oldest)
            }
          }
          return [normalized, next] as const
        })
      })

      const reset = Effect.fn("PrFixIterationTracker.reset")(function*(
        repoSlug: string,
        prNumber: number
      ) {
        const key = makePrKey(repoSlug, prNumber)
        yield* Ref.update(countsRef, (map) => {
          if (!map.has(key)) return map
          const next = new Map(map)
          next.delete(key)
          return next
        })
      })

      return {
        size: Ref.get(countsRef).pipe(Effect.map((m) => m.size)),
        getCount,
        setCount,
        reset,
        clear: Ref.set(countsRef, new Map())
      }
    })
  )
