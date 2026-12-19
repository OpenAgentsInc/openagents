/**
 * Per-key Effect mutex for serializing concurrent file mutations by canonical path.
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/effect/keyed-mutex.ts` @ `611984b651`,
 * MIT License, Copyright (c) Anomaly).
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Semaphore from "effect/Semaphore"

const runMutexBoundary = Effect.runPromiseWith(Context.empty())

export interface KeyedMutex<in Key> {
  readonly size: Effect.Effect<number>
  readonly activeKeyCount: () => number
  readonly withLock: (key: Key) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly withLocks: (
    keys: ReadonlyArray<Key>
  ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly withLockPromise: <A>(key: Key, fn: () => Promise<A>) => Promise<A>
}

const defaultCompareKeys = <Key>(a: Key, b: Key): number => {
  const sa = String(a)
  const sb = String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

/**
 * Creates an in-memory mutex with one lock per key. Entries are removed automatically
 * when no holder or waiter remains so long-lived sessions retain zero idle map entries.
 *
 * - Same key      -> queued FIFO
 * - Different key -> run independently in parallel
 */
export const makeUnsafeKeyedMutex = <Key>(): KeyedMutex<Key> => {
  const locks = new Map<Key, { readonly semaphore: Semaphore.Semaphore; users: number }>()

  const withLock =
    (key: Key) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.suspend(() => {
        const current = locks.get(key)
        const entry = current ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 }
        if (!current) {
          locks.set(key, entry)
        }
        entry.users += 1
        return entry.semaphore.withPermit(effect).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              entry.users -= 1
              if (entry.users === 0) {
                locks.delete(key)
              }
            })
          )
        )
      })

  const withLocks =
    (keys: ReadonlyArray<Key>) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
      const uniqueSorted = [...new Set(keys)].sort(defaultCompareKeys)
      return uniqueSorted.reduceRight((acc, key) => withLock(key)(acc), effect)
    }

  const withLockPromise = async <A>(key: Key, fn: () => Promise<A>): Promise<A> => {
    const outcome = await runMutexBoundary(
      withLock(key)(
        Effect.promise(
          (): Promise<
            | { readonly ok: true; readonly value: A }
            | { readonly ok: false; readonly cause: unknown }
          > =>
            fn().then(
              (value) => ({ ok: true as const, value }),
              (cause: unknown) => ({ ok: false as const, cause })
            )
        )
      )
    )
    if (!outcome.ok) {
      throw outcome.cause
    }
    return outcome.value
  }

  return {
    size: Effect.sync(() => locks.size),
    activeKeyCount: () => locks.size,
    withLock,
    withLocks,
    withLockPromise
  }
}

/**
 * Creates an in-memory keyed mutex inside an Effect workflow.
 */
export const makeKeyedMutex = <Key>(): Effect.Effect<KeyedMutex<Key>> =>
  Effect.sync(() => makeUnsafeKeyedMutex<Key>())
