/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `@openagentsinc/shared` `EffectFlock.Service`.
 *
 * Drives the real `EffectFlock` directory-lock implementation over a deterministic
 * clock-synced POSIX in-memory `FileSystem` across concurrent rounds (`concurrency: 3`)
 * of same-key and multi-key lock acquisitions plus interrupted waiters.
 */
import * as ByteSize from "effect/ByteSize"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as PlatformError from "effect/PlatformError"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import * as EffectFlock from "../src/effect/flock.ts"

const LOCK_KEYS = ["k1", "k2"] as const
type FlockKey = (typeof LOCK_KEYS)[number]

export type FlockAction =
  | { readonly op: "withLock"; readonly key: FlockKey }
  | { readonly op: "interruptWaiter"; readonly key: FlockKey }

export interface FlockReply {
  readonly op: FlockAction["op"]
  readonly key: FlockKey
  readonly ok: boolean
}

export interface FlockSnapshot {
  readonly maxOverlap: number
  readonly residualLockDirs: number
  readonly counters: Readonly<Record<FlockKey, number>>
  readonly expectedCounters: Readonly<Record<FlockKey, number>>
}

interface FlockRef {
  seq: number
}

interface MemEntry {
  readonly kind: "dir" | "file"
  data?: Uint8Array
  mtimeMs: number
}

function makeDeterministicPosixFs(allowDuplicateMkdir: boolean) {
  const entries = new Map<string, MemEntry>([["/", { kind: "dir", mtimeMs: 0 }]])
  const enc = new TextEncoder()
  const dec = new TextDecoder()

  const norm = (raw: string): string => {
    const parts = raw.replace(/\\/g, "/").split("/")
    const stack: string[] = []
    for (const p of parts) {
      if (!p || p === ".") continue
      if (p === "..") stack.pop()
      else stack.push(p)
    }
    return `/${stack.join("/")}`
  }

  const parentOf = (p: string): string => {
    if (p === "/") return "/"
    const idx = p.lastIndexOf("/")
    return idx <= 0 ? "/" : p.slice(0, idx)
  }

  const sysErr = (
    tag: PlatformError.SystemErrorTag,
    method: string,
    pathOrDescriptor: string,
    description: string
  ) =>
    PlatformError.systemError({
      _tag: tag,
      module: "FileSystem",
      method,
      pathOrDescriptor,
      description
    })

  const makeInfo = (e: MemEntry): FileSystem.File.Info => ({
    type: e.kind === "dir" ? "Directory" : "File",
    mtime: Option.some(new Date(e.mtimeMs)),
    atime: Option.some(new Date(e.mtimeMs)),
    birthtime: Option.some(new Date(e.mtimeMs)),
    dev: 0n,
    ino: Option.none(),
    mode: e.kind === "dir" ? 0o755 : 0o644,
    nlink: Option.some(1n),
    uid: Option.none(),
    gid: Option.none(),
    rdev: Option.none(),
    size: ByteSize.bytes(e.data?.byteLength ?? 0),
    blksize: Option.none(),
    blocks: Option.none()
  })

  const fsLayer = FileSystem.layerNoop({
    makeDirectory: (raw, opts) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const p = norm(raw)
        const existing = entries.get(p)
        if (existing) {
          if (opts?.recursive || allowDuplicateMkdir) {
            return
          }
          return yield* Effect.fail(sysErr("AlreadyExists", "makeDirectory", p, "EEXIST"))
        }
        if (opts?.recursive) {
          const segs = p.split("/").filter(Boolean)
          let cur = ""
          for (const s of segs) {
            cur = `${cur}/${s}`
            if (!entries.has(cur)) entries.set(cur, { kind: "dir", mtimeMs: now })
          }
          return
        }
        if (!entries.has(parentOf(p))) {
          return yield* Effect.fail(sysErr("NotFound", "makeDirectory", p, "ENOENT"))
        }
        entries.set(p, { kind: "dir", mtimeMs: now })
      }),
    exists: (raw) => Effect.sync(() => entries.has(norm(raw))),
    stat: (raw) =>
      Effect.suspend(() => {
        const p = norm(raw)
        const e = entries.get(p)
        if (!e) return Effect.fail(sysErr("NotFound", "stat", p, "ENOENT"))
        return Effect.succeed(makeInfo(e))
      }),
    writeFile: (raw, data, opts) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const p = norm(raw)
        if (opts?.flag === "wx" && entries.has(p) && !allowDuplicateMkdir) {
          return yield* Effect.fail(sysErr("AlreadyExists", "writeFile", p, "EEXIST"))
        }
        if (!entries.has(parentOf(p))) {
          return yield* Effect.fail(sysErr("NotFound", "writeFile", p, "ENOENT"))
        }
        entries.set(p, { kind: "file", data: new Uint8Array(data), mtimeMs: now })
      }),
    writeFileString: (raw, data, opts) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const p = norm(raw)
        if (opts?.flag === "wx" && entries.has(p) && !allowDuplicateMkdir) {
          return yield* Effect.fail(sysErr("AlreadyExists", "writeFileString", p, "EEXIST"))
        }
        if (!entries.has(parentOf(p))) {
          return yield* Effect.fail(sysErr("NotFound", "writeFileString", p, "ENOENT"))
        }
        entries.set(p, { kind: "file", data: enc.encode(data), mtimeMs: now })
      }),
    readFileString: (raw) =>
      Effect.suspend(() => {
        const p = norm(raw)
        const e = entries.get(p)
        if (!e || e.kind !== "file") {
          return Effect.fail(sysErr("NotFound", "readFileString", p, "ENOENT"))
        }
        return Effect.succeed(dec.decode(e.data ?? new Uint8Array()))
      }),
    utimes: (raw, _atime, mtime) =>
      Effect.suspend(() => {
        const p = norm(raw)
        const e = entries.get(p)
        if (!e) return Effect.fail(sysErr("NotFound", "utimes", p, "ENOENT"))
        e.mtimeMs = typeof mtime === "number" ? mtime : mtime.getTime()
        return Effect.void
      }),
    remove: (raw, opts) =>
      Effect.suspend(() => {
        const p = norm(raw)
        if (!entries.has(p)) {
          if (opts?.force) return Effect.void
          return Effect.fail(sysErr("NotFound", "remove", p, "ENOENT"))
        }
        if (opts?.recursive) {
          const prefix = `${p}/`
          for (const key of [...entries.keys()]) {
            if (key === p || key.startsWith(prefix)) entries.delete(key)
          }
        } else {
          entries.delete(p)
        }
        return Effect.void
      })
  })

  const countLockDirs = (): number => {
    let n = 0
    for (const [k, v] of entries.entries()) {
      if (v.kind === "dir" && k.endsWith(".lock")) n += 1
    }
    return n
  }

  return { fsLayer, countLockDirs }
}

class EffectFlockHarness {
  readonly sched: EffectHostScheduler
  private readonly allowDuplicateMkdir: boolean
  private scope!: Scope.Closeable
  private flock!: EffectFlock.Interface
  private countLockDirs!: () => number
  private readonly inCritical: Record<FlockKey, number> = { k1: 0, k2: 0 }
  private readonly counters: Record<FlockKey, number> = { k1: 0, k2: 0 }
  private readonly expectedCounters: Record<FlockKey, number> = { k1: 0, k2: 0 }
  private maxOverlap = 0

  constructor(seed: bigint, allowDuplicateMkdir: boolean) {
    this.allowDuplicateMkdir = allowDuplicateMkdir
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
        const { fsLayer, countLockDirs } = makeDeterministicPosixFs(self.allowDuplicateMkdir)
        self.countLockDirs = countLockDirs
        const flockLayer = EffectFlock.makeLayer({
          lockRoot: "/locks",
          hostname: "tear-host",
          pid: 4242
        }).pipe(Layer.provide(Layer.merge(fsLayer, Path.layer)))
        const ctx = yield* Layer.buildWithScope(flockLayer, self.scope)
        self.flock = Context.get(ctx, EffectFlock.Service)
      })
    )
  }

  async act(action: FlockAction): Promise<FlockReply> {
    const self = this
    if (action.op === "withLock") {
      return self.sched.run(
        labelTask(
          `flock:withLock:${action.key}`,
          Effect.gen(function* () {
            const exit = yield* Effect.exit(
              self.flock.withLock(action.key, undefined, { staleMs: 30_000, timeoutMs: 30_000 })(
                Effect.gen(function* () {
                  self.inCritical[action.key] += 1
                  if (self.inCritical[action.key] > self.maxOverlap) {
                    self.maxOverlap = self.inCritical[action.key]
                  }
                  try {
                    const prev = self.counters[action.key]
                    yield* Effect.sleep("20 millis")
                    self.counters[action.key] = prev + 1
                    self.expectedCounters[action.key] += 1
                  } finally {
                    self.inCritical[action.key] -= 1
                  }
                })
              )
            )
            return { op: "withLock" as const, key: action.key, ok: Exit.isSuccess(exit) }
          })
        )
      )
    }

    return self.sched.run(
      labelTask(
        `flock:interruptWaiter:${action.key}`,
        Effect.gen(function* () {
          const holder = yield* Effect.forkChild(
            self.flock.withLock(action.key, undefined, { staleMs: 30_000, timeoutMs: 30_000 })(
              Effect.gen(function* () {
                self.inCritical[action.key] += 1
                if (self.inCritical[action.key] > self.maxOverlap) {
                  self.maxOverlap = self.inCritical[action.key]
                }
                try {
                  yield* Effect.sleep("40 millis")
                } finally {
                  self.inCritical[action.key] -= 1
                }
              })
            )
          )
          yield* Effect.sleep("5 millis")
          const waiter = yield* Effect.forkChild(
            self.flock.withLock(action.key, undefined, { staleMs: 30_000, timeoutMs: 30_000 })(
              Effect.sync(() => {
                self.counters[action.key] += 1
                self.expectedCounters[action.key] += 1
              })
            )
          )
          yield* Effect.sleep("5 millis")
          yield* Fiber.interrupt(waiter)
          yield* Fiber.await(waiter)
          const holderExit = yield* Fiber.await(holder)
          return {
            op: "interruptWaiter" as const,
            key: action.key,
            ok: Exit.isSuccess(holderExit)
          }
        })
      )
    )
  }

  observe(): FlockSnapshot {
    return {
      maxOverlap: this.maxOverlap,
      residualLockDirs: this.countLockDirs(),
      counters: { ...this.counters },
      expectedCounters: { ...this.expectedCounters }
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const flockHost = host<EffectFlockHarness, FlockAction, FlockReply, FlockSnapshot>({
  open: async (ctx) => {
    const h = new EffectFlockHarness(ctx.seed, ctx.bug === "allow-double-acquire")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<FlockAction, FlockRef, { flock: typeof flockHost }>({
  id: "shared-effect-flock",
  description:
    "Concurrent EffectFlock directory-lock mutual exclusion, lost-update prevention, and interrupted waiter cleanup",
  bug: "allow-double-acquire",
  maxSteps: 10,
  concurrency: 3,
  hosts: { flock: flockHost },

  state: () => ({ seq: 1 }),

  choices(): Choice<FlockAction>[] {
    return [
      choice({ op: "withLock", key: "k1" }, 5),
      choice({ op: "withLock", key: "k2" }, 3),
      choice({ op: "interruptWaiter", key: "k1" }, 2)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.flock.send(action)
  },

  check(w) {
    const snap = w.snapshots.flock
    assert(
      snap.maxOverlap <= 1,
      "flock-strict-mutual-exclusion",
      `observed ${snap.maxOverlap} simultaneous holders on the same lock key`
    )
    expect(snap.residualLockDirs, "zero-residual-lock-dirs").toEqual(0)
    expect(snap.counters, "flock-zero-lost-updates").toEqual(snap.expectedCounters)
  }
})
