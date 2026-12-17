import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as ByteSize from "effect/ByteSize"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Latch from "effect/Latch"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as PlatformError from "effect/PlatformError"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { describe, expect, it } from "vitest"
import { EffectFlock, LayerNode } from "../src/index.ts"

interface FsEntryFile {
  readonly kind: "file"
  data: Uint8Array
  mtimeMs: number
  mode: number
}

interface FsEntryDir {
  readonly kind: "dir"
  mtimeMs: number
  mode: number
}

type FsEntry = FsEntryFile | FsEntryDir

/**
 * Deterministic POSIX-faithful in-memory `FileSystem.FileSystem` whose timestamps
 * read directly from Effect's `Clock.currentTimeMillis` (so `TestClock.adjust`
 * advances `stat.mtime`, `utimes`, `Schedule`, and `timeout` in lockstep with
 * zero real sleeps or disk I/O).
 */
const makeClockSyncedPosixFs = (options?: {
  readonly onMakeDir?:
    | ((dirPath: string) => Effect.Effect<void, PlatformError.PlatformError>)
    | undefined
}) => {
  const entries = new Map<string, FsEntry>([["/", { kind: "dir", mtimeMs: 0, mode: 0o755 }]])
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const norm = (raw: string): string => {
    const clean = raw.replace(/\\/g, "/")
    const parts = clean.split("/")
    const stack: Array<string> = []
    for (const part of parts) {
      if (!part || part === ".") continue
      if (part === "..") stack.pop()
      else stack.push(part)
    }
    return `/${stack.join("/")}`
  }

  const parentOf = (normalized: string): string => {
    if (normalized === "/") return "/"
    const idx = normalized.lastIndexOf("/")
    return idx <= 0 ? "/" : normalized.slice(0, idx)
  }

  const sysErr = (
    tag: PlatformError.SystemErrorTag,
    method: string,
    pathOrDescriptor: string,
    description: string
  ): PlatformError.PlatformError =>
    PlatformError.systemError({
      _tag: tag,
      module: "FileSystem",
      method,
      pathOrDescriptor,
      description
    })

  const toInfo = (entry: FsEntry): FileSystem.File.Info => ({
    type: entry.kind === "dir" ? "Directory" : "File",
    mtime: Option.some(new Date(entry.mtimeMs)),
    atime: Option.some(new Date(entry.mtimeMs)),
    birthtime: Option.some(new Date(entry.mtimeMs)),
    dev: 0n,
    ino: Option.none(),
    mode: entry.mode,
    nlink: Option.some(1n),
    uid: Option.none(),
    gid: Option.none(),
    rdev: Option.none(),
    size: ByteSize.bytes(entry.kind === "file" ? entry.data.byteLength : 0),
    blksize: Option.none(),
    blocks: Option.none()
  })

  const checkParentWritable = (
    method: string,
    target: string
  ): Effect.Effect<string, PlatformError.PlatformError> =>
    Effect.suspend(() => {
      const parent = parentOf(target)
      const parentEntry = entries.get(parent)
      if (!parentEntry || parentEntry.kind !== "dir") {
        return Effect.fail(sysErr("NotFound", method, target, `ENOENT: ${target}`))
      }
      if ((parentEntry.mode & 0o200) === 0) {
        return Effect.fail(sysErr("PermissionDenied", method, target, `EACCES: ${target}`))
      }
      return Effect.succeed(parent)
    })

  const fileSystem = FileSystem.makeNoop({
    exists: (p) => Effect.sync(() => entries.has(norm(p))),
    stat: (p) =>
      Effect.suspend(() => {
        const entry = entries.get(norm(p))
        if (!entry) return Effect.fail(sysErr("NotFound", "stat", p, `ENOENT: ${p}`))
        return Effect.succeed(toInfo(entry))
      }),
    makeDirectory: (p, mkdirOpts) =>
      Effect.gen(function* () {
        const np = norm(p)
        const now = yield* Clock.currentTimeMillis
        const mode = mkdirOpts?.mode ?? 0o755
        if (mkdirOpts?.recursive) {
          const segments = np.split("/").filter(Boolean)
          let cur = ""
          for (const seg of segments) {
            const parent = cur || "/"
            const parentEntry = entries.get(parent)
            if (parentEntry && (parentEntry.mode & 0o200) === 0 && !entries.has(`${cur}/${seg}`)) {
              return yield* sysErr("PermissionDenied", "makeDirectory", p, `EACCES: ${p}`)
            }
            cur = `${cur}/${seg}`
            const existing = entries.get(cur)
            if (!existing) {
              entries.set(cur, { kind: "dir", mtimeMs: now, mode })
            } else if (existing.kind !== "dir") {
              return yield* sysErr("AlreadyExists", "makeDirectory", p, `EEXIST: ${p}`)
            }
          }
          return
        }

        yield* checkParentWritable("makeDirectory", np)
        if (entries.has(np)) {
          return yield* sysErr("AlreadyExists", "makeDirectory", p, `EEXIST: ${p}`)
        }
        entries.set(np, { kind: "dir", mtimeMs: now, mode })
        if (options?.onMakeDir) {
          yield* options.onMakeDir(np)
        }
      }),
    writeFileString: (p, data, writeOpts) =>
      Effect.gen(function* () {
        const np = norm(p)
        yield* checkParentWritable("writeFileString", np)
        const existing = entries.get(np)
        if (existing?.kind === "dir") {
          return yield* sysErr("BadResource", "writeFileString", p, `EISDIR: ${p}`)
        }
        if (
          existing &&
          (writeOpts?.flag === "wx" || writeOpts?.flag === "wx+" || writeOpts?.flag === "ax")
        ) {
          return yield* sysErr("AlreadyExists", "writeFileString", p, `EEXIST: ${p}`)
        }
        const now = yield* Clock.currentTimeMillis
        entries.set(np, {
          kind: "file",
          data: encoder.encode(data),
          mtimeMs: now,
          mode: writeOpts?.mode ?? 0o644
        })
      }),
    readFileString: (p) =>
      Effect.suspend(() => {
        const entry = entries.get(norm(p))
        if (!entry || entry.kind !== "file") {
          return Effect.fail(sysErr("NotFound", "readFileString", p, `ENOENT: ${p}`))
        }
        return Effect.succeed(decoder.decode(entry.data))
      }),
    utimes: (p, _atime, mtime) =>
      Effect.suspend(() => {
        const entry = entries.get(norm(p))
        if (!entry) return Effect.fail(sysErr("NotFound", "utimes", p, `ENOENT: ${p}`))
        entry.mtimeMs = typeof mtime === "number" ? mtime : mtime.getTime()
        return Effect.void
      }),
    chmod: (p, mode) =>
      Effect.suspend(() => {
        const entry = entries.get(norm(p))
        if (!entry) return Effect.fail(sysErr("NotFound", "chmod", p, `ENOENT: ${p}`))
        entry.mode = mode
        return Effect.void
      }),
    remove: (p, rmOpts) =>
      Effect.suspend(() => {
        const np = norm(p)
        const entry = entries.get(np)
        if (!entry) {
          return rmOpts?.force
            ? Effect.void
            : Effect.fail(sysErr("NotFound", "remove", p, `ENOENT: ${p}`))
        }
        if (entry.kind === "dir" && rmOpts?.recursive) {
          const prefix = np === "/" ? "/" : `${np}/`
          for (const key of [...entries.keys()]) {
            if (key === np || key.startsWith(prefix)) entries.delete(key)
          }
          return Effect.void
        }
        entries.delete(np)
        return Effect.void
      })
  })

  const fsLayer = Layer.succeed(FileSystem.FileSystem, fileSystem)
  const flockLayer = LayerNode.compile(EffectFlock.node, {
    replacements: [EffectFlock.fileSystemNode.replace(fsLayer)]
  })

  return {
    entries,
    fileSystem,
    layer: Layer.mergeAll(fsLayer, Path.layer, flockLayer, TestClock.layer()),
    lockDirFor: (dir: string, key: string): string =>
      `${norm(dir)}/${EffectFlock.lockHash(key)}.lock`,
    hasPath: (p: string): boolean => entries.has(norm(p)),
    readString: (p: string): string | undefined => {
      const e = entries.get(norm(p))
      return e?.kind === "file" ? decoder.decode(e.data) : undefined
    },
    writeRawFile: (p: string, content: string, mtimeMs = 0): void => {
      entries.set(norm(p), { kind: "file", data: encoder.encode(content), mtimeMs, mode: 0o644 })
    },
    makeRawDir: (p: string, mtimeMs = 0, mode = 0o700): void => {
      entries.set(norm(p), { kind: "dir", mtimeMs, mode })
    }
  }
}

describe("EffectFlock deterministic scoped lock coordination (#14798)", () => {
  it("acquires and releases locks via scoped acquire and dual withLock", async () => {
    const mem = makeClockSyncedPosixFs()
    const dir = "/locks"
    const key = "eflock:basic"
    const lockDir = mem.lockDirFor(dir, key)

    await Effect.runPromise(
      Effect.gen(function* () {
        const flock = yield* EffectFlock.Service

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* flock.acquire(key, dir)
            expect(mem.hasPath(lockDir)).toBe(true)
            expect(mem.hasPath(`${lockDir}/meta.json`)).toBe(true)
            expect(mem.hasPath(`${lockDir}/heartbeat`)).toBe(true)
          })
        )
        expect(mem.hasPath(lockDir)).toBe(false)

        let ranPipe = false
        yield* Effect.sync(() => {
          ranPipe = true
        }).pipe(flock.withLock(key, dir))
        expect(ranPipe).toBe(true)
        expect(mem.hasPath(lockDir)).toBe(false)

        const value = yield* flock.withLock(Effect.succeed(42), key, dir)
        expect(value).toBe(42)
        expect(mem.hasPath(lockDir)).toBe(false)
      }).pipe(Effect.provide(mem.layer))
    )
  })

  it("fails with LockTimeoutError under TestClock when a lock remains held past timeoutMs", async () => {
    const mem = makeClockSyncedPosixFs()
    const dir = "/locks"
    const key = "eflock:timeout"

    await Effect.runPromise(
      Effect.gen(function* () {
        const flock = yield* EffectFlock.Service
        yield* TestClock.setTime(10_000)

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* flock.acquire(key, dir, { staleMs: 60_000 })

            const contenderFiber = yield* Effect.scoped(
              flock.acquire(key, dir, { staleMs: 60_000, timeoutMs: 500 })
            ).pipe(Effect.flip, Effect.forkChild)

            yield* Effect.yieldNow
            yield* TestClock.adjust("1 second")

            const err = yield* Fiber.join(contenderFiber)
            expect(err).toBeInstanceOf(EffectFlock.LockTimeoutError)
            if (err instanceof EffectFlock.LockTimeoutError) {
              expect(err.key).toBe(key)
            }
          })
        )
      }).pipe(Effect.provide(mem.layer))
    )
  })

  it("serializes concurrent contenders strictly (maxActive === 1) and advances heartbeat under TestClock", async () => {
    const mem = makeClockSyncedPosixFs()
    const dir = "/locks"
    const key = "eflock:contenders"
    const lockDir = mem.lockDirFor(dir, key)

    await Effect.runPromise(
      Effect.gen(function* () {
        const flock = yield* EffectFlock.Service
        yield* TestClock.setTime(1_000)

        // 1. Verify heartbeat fiber refreshes mtime so long-running holders are never treated as stale.
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* flock.acquire(key, dir, { staleMs: 900 })
            yield* Effect.yieldNow
            yield* TestClock.adjust("400 millis")
            yield* TestClock.adjust("400 millis")
            yield* TestClock.adjust("400 millis")

            const hbEntry = mem.entries.get(`${lockDir}/heartbeat`)
            expect(hbEntry?.mtimeMs).toBeGreaterThanOrEqual(1_800)

            // Contender after 1,200ms (> 900ms staleMs) must still see active heartbeat and time out.
            const contender = yield* Effect.scoped(
              flock.acquire(key, dir, { staleMs: 900, timeoutMs: 250 })
            ).pipe(Effect.flip, Effect.forkChild)
            yield* Effect.yieldNow
            yield* TestClock.adjust("300 millis")
            const err = yield* Fiber.join(contender)
            expect(err).toBeInstanceOf(EffectFlock.LockTimeoutError)
          })
        )

        // 2. Verify 4 concurrent contenders serialize with zero overlap.
        const activeRef = yield* Ref.make(0)
        const maxActiveRef = yield* Ref.make(0)
        const completedOrder: Array<number> = []

        const runContender = (id: number) =>
          flock.withLock(
            Effect.gen(function* () {
              const current = yield* Ref.updateAndGet(activeRef, (n) => n + 1)
              yield* Ref.update(maxActiveRef, (prev) => Math.max(prev, current))
              yield* Effect.sleep("150 millis")
              completedOrder.push(id)
              yield* Ref.update(activeRef, (n) => n - 1)
            }),
            key,
            dir,
            { staleMs: 60_000, timeoutMs: 30_000 }
          )

        const fibers = yield* Effect.all(
          [1, 2, 3, 4].map((id) => runContender(id).pipe(Effect.forkChild))
        )

        for (let step = 0; step < 30; step += 1) {
          yield* Effect.yieldNow
          yield* TestClock.adjust("200 millis")
        }

        yield* Fiber.joinAll(fibers)
        expect(yield* Ref.get(maxActiveRef)).toBe(1)
        expect(completedOrder).toHaveLength(4)
        expect(mem.hasPath(lockDir)).toBe(false)
      }).pipe(Effect.provide(mem.layer))
    )
  })

  it("recovers from stale crashed locks and stale .breaker directories under TestClock", async () => {
    const mem = makeClockSyncedPosixFs()
    const dir = "/locks"
    const key = "eflock:stale-recovery"
    const lockDir = mem.lockDirFor(dir, key)
    const breakerDir = `${lockDir}.breaker`

    mem.makeRawDir(dir, 1_000, 0o755)
    mem.makeRawDir(lockDir, 1_000, 0o700)
    mem.writeRawFile(`${lockDir}/heartbeat`, "", 1_000)
    mem.makeRawDir(breakerDir, 1_000, 0o700)

    await Effect.runPromise(
      Effect.gen(function* () {
        const flock = yield* EffectFlock.Service
        // Advance virtual clock past staleMs (60_000ms): first attempt cleans stale breaker, retry breaks lock!
        yield* TestClock.setTime(100_000)

        const fiber = yield* flock
          .withLock(Effect.succeed("recovered"), key, dir, { staleMs: 60_000, timeoutMs: 5_000 })
          .pipe(Effect.forkChild)

        for (let i = 0; i < 10; i += 1) {
          yield* Effect.yieldNow
          yield* TestClock.adjust("250 millis")
        }

        expect(yield* Fiber.join(fiber)).toBe("recovered")
        expect(mem.hasPath(breakerDir)).toBe(false)
        expect(mem.hasPath(lockDir)).toBe(false)
      }).pipe(Effect.provide(mem.layer))
    )
  })

  it("detects wx compromise on acquisition and metadata/token tampering on release", async () => {
    // 1. Compromised heartbeat planted right after atomic mkdir
    let plantCompromise = true
    const memCompromised = makeClockSyncedPosixFs({
      onMakeDir: (createdDir) =>
        Effect.sync(() => {
          if (plantCompromise && createdDir.endsWith(".lock")) {
            plantCompromise = false
            memCompromised.writeRawFile(`${createdDir}/heartbeat`, "intruder", 0)
          }
        })
    })

    const compromisedErr = await Effect.runPromise(
      Effect.gen(function* () {
        const flock = yield* EffectFlock.Service
        return yield* flock.withLock(Effect.void, "eflock:wx-race", "/locks").pipe(Effect.flip)
      }).pipe(Effect.provide(memCompromised.layer))
    )
    expect(compromisedErr).toBeInstanceOf(EffectFlock.LockCompromisedError)

    // 2. Token tampered while lock is held -> release defects with ReleaseError("token mismatch") and preserves foreign lockDir
    const memTamper = makeClockSyncedPosixFs()
    const tamperKey = "eflock:tamper"
    const tamperLockDir = memTamper.lockDirFor("/locks", tamperKey)

    const tamperExit = await Effect.runPromise(
      Effect.gen(function* () {
        const flock = yield* EffectFlock.Service
        return yield* flock
          .withLock(
            Effect.sync(() => {
              const raw = memTamper.readString(`${tamperLockDir}/meta.json`) ?? "{}"
              const tampered = raw.replace(
                /"token"\s*:\s*"[^"]*"/,
                '"token":"stolen-by-other-owner"'
              )
              memTamper.writeRawFile(`${tamperLockDir}/meta.json`, tampered, 0)
            }),
            tamperKey,
            "/locks"
          )
          .pipe(Effect.exit)
      }).pipe(Effect.provide(memTamper.layer))
    )

    expect(Exit.isFailure(tamperExit)).toBe(true)
    if (Exit.isFailure(tamperExit)) {
      expect(Cause.pretty(tamperExit.cause)).toContain("token mismatch")
    }
    expect(memTamper.hasPath(tamperLockDir)).toBe(true)
  })

  it("releases lock and stops heartbeat fiber cleanly on Fiber.interrupt", async () => {
    const mem = makeClockSyncedPosixFs()
    const dir = "/locks"
    const key = "eflock:interrupt"
    const lockDir = mem.lockDirFor(dir, key)

    await Effect.runPromise(
      Effect.gen(function* () {
        const flock = yield* EffectFlock.Service
        const acquiredLatch = yield* Latch.make()
        const neverDone = yield* Deferred.make<void>()

        const holderFiber = yield* flock
          .withLock(
            Effect.gen(function* () {
              yield* Latch.open(acquiredLatch)
              yield* Deferred.await(neverDone)
            }),
            key,
            dir,
            { staleMs: 300 }
          )
          .pipe(Effect.forkChild)

        yield* Latch.await(acquiredLatch)
        expect(mem.hasPath(lockDir)).toBe(true)

        yield* Fiber.interrupt(holderFiber)
        expect(mem.hasPath(lockDir)).toBe(false)

        // Advance TestClock past multiple heartbeat intervals to prove the heartbeat fiber was interrupted before release.
        yield* TestClock.adjust("2 seconds")
        expect(mem.hasPath(lockDir)).toBe(false)

        // Subsequent contender acquires immediately without retry delay.
        const next = yield* flock.withLock(Effect.succeed("clean-after-interrupt"), key, dir, {
          timeoutMs: 50
        })
        expect(next).toBe("clean-after-interrupt")
      }).pipe(Effect.provide(mem.layer))
    )
  })

  propTest(
    "EffectFlock preserves mutual exclusion and zero leaked lock dirs across randomized contender schedules",
    property(
      gen.array(
        gen.record({
          holdMs: gen.int({ min: 10, max: 120 }),
          keySlot: gen.int({ min: 0, max: 1 })
        }),
        { minLength: 2, maxLength: 6 }
      ),
      async (specs) => {
        const mem = makeClockSyncedPosixFs()
        const dir = "/pbt-locks"

        await Effect.runPromise(
          Effect.gen(function* () {
            const flock = yield* EffectFlock.Service
            yield* TestClock.setTime(5_000)

            const activeBySlot = [0, 0]
            let violation = false

            const fibers = yield* Effect.all(
              specs.map((spec) =>
                flock
                  .withLock(
                    Effect.gen(function* () {
                      activeBySlot[spec.keySlot] = (activeBySlot[spec.keySlot] ?? 0) + 1
                      if ((activeBySlot[spec.keySlot] ?? 0) > 1) {
                        violation = true
                      }
                      yield* Effect.sleep(`${spec.holdMs} millis`)
                      activeBySlot[spec.keySlot] = (activeBySlot[spec.keySlot] ?? 0) - 1
                    }),
                    `slot-${spec.keySlot}`,
                    dir,
                    { staleMs: 60_000, timeoutMs: 60_000 }
                  )
                  .pipe(Effect.forkChild)
              )
            )

            for (let tick = 0; tick < 45; tick += 1) {
              yield* Effect.yieldNow
              yield* TestClock.adjust("200 millis")
            }

            yield* Fiber.joinAll(fibers)
            expect(violation).toBe(false)
            expect(mem.hasPath(mem.lockDirFor(dir, "slot-0"))).toBe(false)
            expect(mem.hasPath(mem.lockDirFor(dir, "slot-1"))).toBe(false)
          }).pipe(Effect.provide(mem.layer))
        )
      }
    )
  )
})
