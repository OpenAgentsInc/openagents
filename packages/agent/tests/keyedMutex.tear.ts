/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `@openagentsinc/agent` `makeUnsafeKeyedMutex`.
 *
 * Drives overlapping concurrent rounds (`concurrency: 3`) of single-key `withLock`,
 * multi-key `withLocks([a, b])` in opposite orders (proving canonical sort deadlock freedom),
 * and fiber interruption while holding or waiting on a lock.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { makeUnsafeKeyedMutex, type KeyedMutex } from "../src/tools/keyedMutex.ts"

const KEYS = ["alpha", "beta", "gamma"] as const
type LockKey = (typeof KEYS)[number]

export type MutexAction =
  | { readonly op: "inc"; readonly key: LockKey }
  | { readonly op: "swap"; readonly a: LockKey; readonly b: LockKey }
  | { readonly op: "interruptWaiter"; readonly key: LockKey }

export interface MutexReply {
  readonly op: MutexAction["op"]
  readonly completed: boolean
}

export interface MutexSnapshot {
  readonly activeKeyCount: number
  readonly maxOverlap: number
  readonly counters: Readonly<Record<LockKey, number>>
  readonly expectedCounters: Readonly<Record<LockKey, number>>
}

interface MutexRef {
  seq: number
}

class KeyedMutexHarness {
  readonly sched: EffectHostScheduler
  private readonly skipLock: boolean
  private readonly mutex: KeyedMutex<LockKey>
  private readonly inCritical: Record<LockKey, number> = { alpha: 0, beta: 0, gamma: 0 }
  private readonly counters: Record<LockKey, number> = { alpha: 0, beta: 0, gamma: 0 }
  private readonly expectedCounters: Record<LockKey, number> = { alpha: 0, beta: 0, gamma: 0 }
  private maxOverlap = 0

  constructor(seed: bigint, skipLock: boolean) {
    this.skipLock = skipLock
    this.mutex = makeUnsafeKeyedMutex<LockKey>()
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  private enter(key: LockKey): void {
    this.inCritical[key] += 1
    if (this.inCritical[key] > this.maxOverlap) {
      this.maxOverlap = this.inCritical[key]
    }
  }

  private leave(key: LockKey): void {
    this.inCritical[key] -= 1
  }

  async act(action: MutexAction): Promise<MutexReply> {
    const self = this
    switch (action.op) {
      case "inc": {
        const body = Effect.gen(function* () {
          self.enter(action.key)
          try {
            const before = self.counters[action.key]
            yield* Effect.yieldNow
            self.counters[action.key] = before + 1
            self.expectedCounters[action.key] += 1
          } finally {
            self.leave(action.key)
          }
          return { op: "inc" as const, completed: true }
        })
        const wrapped = self.skipLock ? body : self.mutex.withLock(action.key)(body)
        return self.sched.run(labelTask(`mutex:inc:${action.key}`, wrapped))
      }

      case "swap": {
        const keys: readonly LockKey[] = action.a === action.b ? [action.a] : [action.a, action.b]
        const body = Effect.gen(function* () {
          for (const k of keys) self.enter(k)
          try {
            const snapshot = keys.map((k) => self.counters[k])
            yield* Effect.yieldNow
            for (let i = 0; i < keys.length; i++) {
              const k = keys[i]!
              self.counters[k] = snapshot[i]! + 1
              self.expectedCounters[k] += 1
            }
          } finally {
            for (const k of keys) self.leave(k)
          }
          return { op: "swap" as const, completed: true }
        })
        const wrapped = self.skipLock ? body : self.mutex.withLocks(keys)(body)
        return self.sched.run(labelTask(`mutex:swap:${action.a}:${action.b}`, wrapped))
      }

      case "interruptWaiter": {
        return self.sched.run(
          labelTask(
            `mutex:interrupt:${action.key}`,
            Effect.gen(function* () {
              const holder = yield* Effect.forkChild(
                self.mutex.withLock(action.key)(
                  Effect.gen(function* () {
                    self.enter(action.key)
                    try {
                      yield* Effect.sleep("5 millis")
                    } finally {
                      self.leave(action.key)
                    }
                  })
                )
              )
              yield* Effect.yieldNow
              const waiter = yield* Effect.forkChild(
                self.mutex.withLock(action.key)(
                  Effect.sync(() => {
                    self.counters[action.key] += 1
                    self.expectedCounters[action.key] += 1
                  })
                )
              )
              yield* Effect.yieldNow
              yield* Fiber.interrupt(waiter)
              yield* Fiber.await(waiter)
              const holderExit = yield* Fiber.await(holder)
              return { op: "interruptWaiter" as const, completed: Exit.isSuccess(holderExit) }
            })
          )
        )
      }
    }
  }

  observe(): MutexSnapshot {
    return {
      activeKeyCount: this.mutex.activeKeyCount(),
      maxOverlap: this.maxOverlap,
      counters: { ...this.counters },
      expectedCounters: { ...this.expectedCounters }
    }
  }
}

const mutexHost = host<KeyedMutexHarness, MutexAction, MutexReply, MutexSnapshot>({
  open: (ctx) => new KeyedMutexHarness(ctx.seed, ctx.bug === "skip-key-lock"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<MutexAction, MutexRef, { mutex: typeof mutexHost }>({
  id: "agent-keyed-mutex",
  description:
    "Concurrent KeyedMutex per-key mutual exclusion, multi-key deadlock freedom, and waiter interruption cleanup",
  bug: "skip-key-lock",
  maxSteps: 12,
  concurrency: 3,
  hosts: { mutex: mutexHost },

  state: () => ({ seq: 1 }),

  choices(): Choice<MutexAction>[] {
    return [
      choice({ op: "inc", key: "alpha" }, 4),
      choice({ op: "inc", key: "beta" }, 3),
      choice({ op: "inc", key: "gamma" }, 2),
      choice({ op: "swap", a: "alpha", b: "beta" }, 3),
      choice({ op: "swap", a: "beta", b: "alpha" }, 3),
      choice({ op: "swap", a: "gamma", b: "alpha" }, 2),
      choice({ op: "interruptWaiter", key: "alpha" }, 2)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.mutex.send(action)
  },

  check(w) {
    const snap = w.snapshots.mutex
    assert(
      snap.maxOverlap <= 1,
      "strict-per-key-mutual-exclusion",
      `observed ${snap.maxOverlap} concurrent holders on the same key`
    )
    expect(snap.activeKeyCount, "zero-leaked-lock-entries").toEqual(0)
    expect(snap.counters, "zero-lost-updates").toEqual(snap.expectedCounters)
  }
})
