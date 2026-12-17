/**
 * Scoped cross-process & multi-fiber directory lock (`EffectFlock`) built on
 * Effect v4's platform-agnostic `FileSystem.FileSystem`, `Path.Path`, and `Clock`.
 *
 * Uses atomic `mkdir`, exclusive `wx` metadata/heartbeat creation, `Schema.fromJsonString`
 * decoding, jittered exponential `Schedule` retry, `Effect.acquireRelease` +
 * `Effect.forkScoped` heartbeat fibers (guaranteed to interrupt the heartbeat
 * before releasing the lock), and `Function.dual` `withLock`.
 *
 * Adapted from `anomalyco/opencode` (`packages/util/src/effect-flock.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Predicate from "effect/Predicate"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import { bytesToHex, randomBytes32, sha256Hex } from "../sha256.ts"
import * as LayerNode from "./layerNode.ts"

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class LockTimeoutError extends Schema.TaggedError<
  LockTimeoutError,
  { readonly brand: unique symbol }
>()("LockTimeoutError", {
  key: Schema.String
}) {}

export class LockCompromisedError extends Schema.TaggedError<
  LockCompromisedError,
  { readonly brand: unique symbol }
>()("LockCompromisedError", {
  detail: Schema.String
}) {}

export class ReleaseError extends Schema.TaggedError<
  ReleaseError,
  { readonly brand: unique symbol }
>()("ReleaseError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect())
}) {
  override get message(): string {
    return this.detail
  }
}

/** Internal: signals "lock is held, retry later". Never leaks to callers. */
class NotAcquired extends Schema.TaggedError<NotAcquired, { readonly brand: unique symbol }>()(
  "NotAcquired",
  {}
) {}

export type LockError = LockTimeoutError | LockCompromisedError

export interface Options {
  readonly staleMs?: number | undefined
  readonly timeoutMs?: number | undefined
}

export interface LayerOptions {
  readonly lockRoot?: string | undefined
  readonly hostname?: string | undefined
  readonly pid?: number | undefined
}

// ---------------------------------------------------------------------------
// Timing defaults & helpers
// ---------------------------------------------------------------------------

const DEFAULT_STALE_MS = 60_000
const DEFAULT_TIMEOUT_MS = 5 * 60_000
const BASE_DELAY_MS = 100
const MAX_DELAY_MS = 2_000

const retrySchedule = (timeoutMs: number) =>
  Schedule.min([
    Schedule.exponential(BASE_DELAY_MS, 1.7),
    Schedule.spaced(Math.min(MAX_DELAY_MS, Math.max(BASE_DELAY_MS, Math.floor(timeoutMs / 10))))
  ]).pipe(
    Schedule.jittered,
    Schedule.while((meta) => meta.elapsed < timeoutMs)
  )

/** Deterministic 40-hex-character key digest for `.lock` directory naming. */
export const lockHash = (key: string): string => sha256Hex(key).slice(0, 40)

// ---------------------------------------------------------------------------
// Lock metadata schema
// ---------------------------------------------------------------------------

const LockMetaSchema = Schema.Struct({
  token: Schema.String,
  pid: Schema.Number,
  hostname: Schema.String,
  createdAt: Schema.String
})

type LockMeta = typeof LockMetaSchema.Type

const LockMetaJson = Schema.fromJsonString(LockMetaSchema)
const decodeMeta = Schema.decodeUnknownEffect(LockMetaJson)
const encodeMeta = Schema.encodeEffect(LockMetaJson)

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface Interface {
  readonly acquire: (
    key: string,
    dir?: string,
    options?: Options
  ) => Effect.Effect<void, LockError, Scope.Scope>
  readonly withLock: {
    (
      key: string,
      dir?: string,
      options?: Options
    ): <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.Effect<A, E | LockError, R>
    <A, E, R>(
      body: Effect.Effect<A, E, R>,
      key: string,
      dir?: string,
      options?: Options
    ): Effect.Effect<A, E | LockError, R>
  }
}

export class Service extends Context.Service<Service, Interface>()(
  "@openagentsinc/shared/EffectFlock"
) {}

// ---------------------------------------------------------------------------
// Platform-agnostic helpers (zero `node:*` imports)
// ---------------------------------------------------------------------------

const isNotFoundReason = Predicate.isTagged("NotFound")
const isUnknownReason = Predicate.isTagged("Unknown")
const isAlreadyExistsReason = Predicate.isTagged("AlreadyExists")
const isPermissionDeniedReason = Predicate.isTagged("PermissionDenied")
const isNotAcquiredError = Predicate.isTagged("NotAcquired")

const mtimeMs = (info: FileSystem.File.Info): number =>
  Option.getOrElse(info.mtime, () => new Date(0)).getTime()

const isPathGone = (error: PlatformError.PlatformError): boolean =>
  isNotFoundReason(error.reason) || isUnknownReason(error.reason)

/** Permission denial, including macOS sandbox/privacy denials surfacing as `Unknown` with `EPERM`. */
export const isAccessDenied = (error: PlatformError.PlatformError): boolean => {
  if (isPermissionDeniedReason(error.reason)) return true
  if (!isUnknownReason(error.reason)) return false
  const cause = error.reason.cause
  return (
    cause instanceof globalThis.Error &&
    "code" in cause &&
    (cause as { readonly code?: unknown }).code === "EPERM"
  )
}

const isWindowsPlatform = (): boolean =>
  typeof globalThis.process === "object" &&
  globalThis.process !== null &&
  globalThis.process.platform === "win32"

// Windows answers EPERM for a path whose deletion hasn't finished, where POSIX says it exists or is gone.
const isDeleting = (error: PlatformError.PlatformError): boolean =>
  isWindowsPlatform() && isAccessDenied(error)

const makeToken = (): string => {
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID()
  }
  return bytesToHex(randomBytes32())
}

const resolveDefaultLockRoot = (p: Path.Path): string => {
  const proc = typeof globalThis.process === "object" ? globalThis.process : undefined
  const env = proc?.env
  const stateOverride = env?.["OPENAGENTS_STATE_DIR"]
  if (stateOverride && stateOverride.length > 0) {
    return p.join(stateOverride, "locks")
  }
  const home = env?.["HOME"] ?? env?.["USERPROFILE"]
  if (home && home.length > 0) {
    return p.join(home, ".openagents", "locks")
  }
  return p.join("/tmp", "openagents", "locks")
}

const resolveDefaultHostname = (): string => {
  const proc = typeof globalThis.process === "object" ? globalThis.process : undefined
  const envHost = proc?.env?.["HOSTNAME"] ?? proc?.env?.["COMPUTERNAME"]
  if (envHost && envHost.length > 0) return envHost
  if (typeof globalThis.location === "object" && globalThis.location?.hostname) {
    return globalThis.location.hostname
  }
  return "localhost"
}

const resolveDefaultPid = (): number => {
  const proc = typeof globalThis.process === "object" ? globalThis.process : undefined
  return typeof proc?.pid === "number" ? proc.pid : 0
}

// ---------------------------------------------------------------------------
// Layer
// ---------------------------------------------------------------------------

export const makeLayer = (
  layerOptions: LayerOptions = {}
): Layer.Layer<Service, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const p = yield* Path.Path
      const lockRoot = layerOptions.lockRoot ?? resolveDefaultLockRoot(p)
      const hostname = layerOptions.hostname ?? resolveDefaultHostname()
      const hostPid = layerOptions.pid ?? resolveDefaultPid()
      const ensuredDirs = new Set<string>()

      const safeStat = (file: string) =>
        fs.stat(file).pipe(
          Effect.catchIf(
            (e) => isPathGone(e) || isDeleting(e),
            () => Effect.void
          ),
          Effect.orDie
        )

      const forceRemove = (target: string) =>
        fs.remove(target, { recursive: true, force: true }).pipe(Effect.ignore)

      /** Atomic mkdir — returns true if created, false if already exists, dies on other errors. */
      const atomicMkdir = (dir: string) =>
        fs.makeDirectory(dir, { mode: 0o700 }).pipe(
          // Waits out the previous owner's deletion on Windows, up to ~2.5 seconds.
          Effect.retry({ while: isDeleting, schedule: Schedule.exponential(10), times: 8 }),
          Effect.as(true),
          Effect.catchIf(
            (e) => isAlreadyExistsReason(e.reason),
            () => Effect.succeed(false)
          ),
          Effect.orDie
        )

      /** Write with exclusive create — compromised error if file already exists. */
      const exclusiveWrite = (filePath: string, content: string, lockDir: string, detail: string) =>
        fs.writeFileString(filePath, content, { flag: "wx" }).pipe(
          Effect.catch(() =>
            Effect.gen(function* () {
              yield* forceRemove(lockDir)
              return yield* new LockCompromisedError({ detail })
            })
          )
        )

      const cleanStaleBreaker = Effect.fnUntraced(function* (breakerPath: string, staleMs: number) {
        const bs = yield* safeStat(breakerPath)
        const now = yield* Clock.currentTimeMillis
        if (bs && now - mtimeMs(bs) > staleMs) yield* forceRemove(breakerPath)
        return false
      })

      const ensureDir = Effect.fnUntraced(function* (dir: string) {
        if (ensuredDirs.has(dir)) return
        yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.orDie)
        ensuredDirs.add(dir)
      })

      const isStale = Effect.fnUntraced(function* (
        lockDir: string,
        heartbeatPath: string,
        metaPath: string,
        staleMs: number
      ) {
        const now = yield* Clock.currentTimeMillis

        const hb = yield* safeStat(heartbeatPath)
        if (hb) return now - mtimeMs(hb) > staleMs

        const meta = yield* safeStat(metaPath)
        if (meta) return now - mtimeMs(meta) > staleMs

        const dir = yield* safeStat(lockDir)
        if (!dir) return false

        return now - mtimeMs(dir) > staleMs
      })

      type Handle = {
        readonly token: string
        readonly metaPath: string
        readonly heartbeatPath: string
        readonly lockDir: string
      }

      const tryAcquireLockDir = (lockDir: string, key: string, staleMs: number) =>
        Effect.gen(function* () {
          const token = makeToken()
          const metaPath = p.join(lockDir, "meta.json")
          const heartbeatPath = p.join(lockDir, "heartbeat")

          // Atomic mkdir — the POSIX lock primitive
          const created = yield* atomicMkdir(lockDir)

          if (!created) {
            if (!(yield* isStale(lockDir, heartbeatPath, metaPath, staleMs))) {
              return yield* new NotAcquired()
            }

            // Stale — race for breaker ownership
            const breakerPath = `${lockDir}.breaker`

            const claimed = yield* fs.makeDirectory(breakerPath, { mode: 0o700 }).pipe(
              Effect.as(true),
              Effect.catchIf(
                (e) => isAlreadyExistsReason(e.reason),
                () => cleanStaleBreaker(breakerPath, staleMs)
              ),
              Effect.catchIf(
                (e) => isPathGone(e) || isDeleting(e),
                () => Effect.succeed(false)
              ),
              Effect.orDie
            )

            if (!claimed) return yield* new NotAcquired()

            // We own the breaker — double-check staleness, nuke, recreate
            const recreated = yield* Effect.gen(function* () {
              if (!(yield* isStale(lockDir, heartbeatPath, metaPath, staleMs))) return false
              yield* forceRemove(lockDir)
              return yield* atomicMkdir(lockDir)
            }).pipe(Effect.ensuring(forceRemove(breakerPath)))

            if (!recreated) return yield* new NotAcquired()
          }

          const nowMs = yield* Clock.currentTimeMillis

          // We own the lock dir — write heartbeat + meta with exclusive create
          yield* exclusiveWrite(heartbeatPath, "", lockDir, "heartbeat already existed")

          const metaJson = yield* encodeMeta({
            token,
            pid: hostPid,
            hostname,
            createdAt: new Date(nowMs).toISOString()
          }).pipe(Effect.orDie)
          yield* exclusiveWrite(metaPath, metaJson, lockDir, "meta.json already existed")

          return { token, metaPath, heartbeatPath, lockDir } satisfies Handle
        }).pipe(
          Effect.withSpan("EffectFlock.tryAcquire", {
            attributes: { key }
          })
        )

      const acquireHandle = (
        lockfile: string,
        key: string,
        options: { readonly staleMs: number; readonly timeoutMs: number }
      ): Effect.Effect<Handle, LockError> =>
        tryAcquireLockDir(lockfile, key, options.staleMs).pipe(
          Effect.retry({
            while: isNotAcquiredError,
            schedule: retrySchedule(options.timeoutMs)
          }),
          Effect.catchTag("NotAcquired", () => Effect.fail(new LockTimeoutError({ key }))),
          Effect.timeoutOrElse({
            duration: options.timeoutMs,
            orElse: () => Effect.fail(new LockTimeoutError({ key }))
          })
        )

      const release = (handle: Handle) =>
        Effect.gen(function* () {
          const raw = yield* fs.readFileString(handle.metaPath).pipe(
            Effect.catch((err) => {
              if (isPathGone(err))
                return Effect.die(new ReleaseError({ detail: "metadata missing" }))
              return Effect.die(err)
            })
          )

          const parsed: LockMeta = yield* decodeMeta(raw).pipe(
            Effect.mapError((cause) => new ReleaseError({ detail: "metadata invalid", cause })),
            Effect.orDie
          )

          if (parsed.token !== handle.token) {
            return yield* Effect.die(new ReleaseError({ detail: "token mismatch" }))
          }

          yield* forceRemove(handle.lockDir)
        })

      const acquire = Effect.fn("EffectFlock.acquire")(function* (
        key: string,
        dir?: string,
        options: Options = {}
      ) {
        const lockDir = dir ?? lockRoot
        const staleMs = options.staleMs ?? DEFAULT_STALE_MS
        const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
        yield* ensureDir(lockDir)

        const lockfile = p.join(lockDir, `${lockHash(key)}.lock`)

        // acquireRelease: acquire is uninterruptible, release is guaranteed
        const handle = yield* Effect.acquireRelease(
          acquireHandle(lockfile, key, { staleMs, timeoutMs }),
          (acquiredHandle) => release(acquiredHandle)
        )

        // Heartbeat fiber — scoped after acquireRelease, so LIFO scope close interrupts it before release runs
        yield* Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const stamp = new Date(nowMs)
          yield* fs.utimes(handle.heartbeatPath, stamp, stamp)
        }).pipe(
          Effect.ignore,
          Effect.repeat(Schedule.spaced(Math.max(100, Math.floor(staleMs / 3)))),
          Effect.forkScoped
        )
      })

      const withLock: Interface["withLock"] = Function.dual(
        (args) => Effect.isEffect(args[0]),
        <A, E, R>(
          body: Effect.Effect<A, E, R>,
          key: string,
          dir?: string,
          options?: Options
        ): Effect.Effect<A, E | LockError, R> =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* acquire(key, dir, options)
              return yield* body
            })
          )
      )

      return Service.of({ acquire, withLock })
    })
  )

export const layer: Layer.Layer<Service, never, FileSystem.FileSystem | Path.Path> = makeLayer()

export const fileSystemNode = LayerNode.unbound(
  FileSystem.FileSystem,
  LayerNode.appTags.values.global
)
export const pathNode = LayerNode.makeGlobalNode({
  service: Path.Path,
  layer: Path.layer,
  deps: []
})
export const node = LayerNode.makeGlobalNode({
  service: Service,
  layer,
  deps: [fileSystemNode, pathNode]
})
