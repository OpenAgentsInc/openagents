/**
 * Per-session OS-level multi-tenant isolation for Cloud Run Sandbox Bridge
 * (`src/sandbox/bridge-server.ts`).
 *
 * Uses Effect v4 `FileSystem.FileSystem` & `Path.Path` (`@effect/platform-node`
 * via `sandbox-runtime.ts`) and erasable TypeScript (`node --experimental-strip-types` safe).
 *
 * Defense-in-depth invariants:
 *   1. When PID 1 (`bridge-server.ts`) runs as `root` (UID 0) on Linux, every active
 *      sandbox session receives a dedicated unprivileged Linux UID/GID from a bounded
 *      pool (`OA_SANDBOX_UID_BASE`, default `20000`, size `128`, matching pre-created
 *      `oasbx000..oasbx127` users). No worker, shell, git, PTY, preview, or provider
 *      driver subprocess ever runs as UID 0, and no two active sessions share a UID.
 *   2. Parent roots (`/workspace`, `/var/oa-homes`, `/var/oa-tmp`) are `0711 root:root`
 *      so non-root workers cannot `ls` sibling session IDs, while `/var/oa-meta` is
 *      `0700 root:root` (completely hidden from all workers).
 *   3. Each session's workspace (`/workspace/<sessionId>`), `HOME` (`/var/oa-homes/<id>`),
 *      and `TMPDIR` (`/var/oa-tmp/<id>`) are strictly `0700 <uid>:<gid>`.
 *   4. Because PID 1 runs as UID 0 and every worker runs as a unique non-zero UID:
 *        - `/proc/1/environ` is unreadable (`EACCES`) to all workers.
 *        - `/proc/<other-worker-pid>/environ` is unreadable (`EACCES`) across sessions.
 *        - `kill`/`ptrace` across sessions fails with `EPERM`.
 *   5. Session owner `accountId` is persisted in `/var/oa-meta/<sessionId>.json` (`0600`)
 *      and strictly immutable: any request from a different `accountId` is rejected (403).
 *   6. Eviction kills all processes owned by the session UID (`/proc/<pid>/status`),
 *      wipes workspace + home + tmp + `/tmp` leftovers owned by that UID, and only then
 *      returns the UID slot to the pool.
 */
import { createHash } from "node:crypto"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Context, Data, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"
import { sandboxRuntime } from "./sandbox-runtime.ts"

export const DEFAULT_SANDBOX_UID_BASE = 20_000
export const DEFAULT_SANDBOX_UID_COUNT = 128

export interface SessionIsolationContext {
  readonly sessionId: string
  readonly cwd: string
  readonly homeDir: string
  readonly tmpDir: string
  readonly uid: number | undefined
  readonly gid: number | undefined
  readonly username: string | undefined
  readonly isolatedByUid: boolean
}

export interface SessionIsolationManagerOptions {
  readonly workspaceRoot: string
  readonly homesRoot?: string | undefined
  readonly tmpRoot?: string | undefined
  readonly metaRoot?: string | undefined
  readonly uidBase?: number | undefined
  readonly uidCount?: number | undefined
  readonly enableUidIsolation?: boolean | undefined
}

export interface SessionAccountCheckResult {
  readonly ok: boolean
  readonly ownerAccountId: string
}

export class SessionTenantConflictError extends Data.TaggedError("SessionTenantConflictError")<{
  readonly message: string
  readonly status: 403
  readonly code: "tenant_mismatch"
}> {
  constructor(message = "Session belongs to a different account") {
    super({ message, status: 403, code: "tenant_mismatch" })
  }
}

export class SessionIsolationError extends Data.TaggedError("SessionIsolationError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const PersistedSessionMetaSchema = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  accountId: Schema.String,
  uid: Schema.optional(Schema.Number),
  gid: Schema.optional(Schema.Number),
  createdAtMs: Schema.optional(Schema.Number)
})

const PersistedSessionMetaJsonSchema = Schema.fromJsonString(PersistedSessionMetaSchema)

const logIsolationDebug = (op: string, err: unknown): void => {
  recordNonFatalError("sandbox-isolation", err, op)
}

interface PersistedSessionMeta {
  readonly sessionId: string
  readonly accountId: string
  readonly uid?: number | undefined
  readonly gid?: number | undefined
  readonly createdAtMs: number
}

const formatSandboxUsername = (slot: number): string =>
  `oasbx${String(slot).padStart(3, "0")}`

const safeChmodEffect = (
  target: string,
  mode: number
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fsSvc = yield* FileSystem.FileSystem
    yield* fsSvc.chmod(target, mode).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          logIsolationDebug("chmod", err)
        })
      )
    )
  })

const safeChownEffect = (
  target: string,
  uid: number | undefined,
  gid: number | undefined
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (uid === undefined || gid === undefined) return
    const fsSvc = yield* FileSystem.FileSystem
    yield* fsSvc.chown(target, uid, gid).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          logIsolationDebug("chown", err)
        })
      )
    )
  })

const ensurePrivateDirEffect = (
  dirPath: string,
  uid: number | undefined,
  gid: number | undefined,
  mode = 0o700
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fsSvc = yield* FileSystem.FileSystem
    yield* fsSvc.makeDirectory(dirPath, { recursive: true, mode }).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          logIsolationDebug("mkdir", err)
        })
      )
    )
    yield* safeChownEffect(dirPath, uid, gid)
    yield* safeChmodEffect(dirPath, mode)
  })

/**
 * Kills every process on Linux whose real/effective/saved UID matches `targetUid`.
 * Never kills PID 1 or `process.pid`.
 */
export const killProcessesByUidEffect = (
  targetUid: number
): Effect.Effect<number, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (process.platform !== "linux" || !Number.isInteger(targetUid) || targetUid <= 0) {
      return 0
    }
    const fsSvc = yield* FileSystem.FileSystem
    let killed = 0
    const entries = yield* fsSvc.readDirectory("/proc").pipe(
      Effect.catch(() => Effect.succeed<ReadonlyArray<string>>([]))
    )
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue
      const pid = Number.parseInt(name, 10)
      if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue
      const status = yield* fsSvc.readFileString(`/proc/${pid}/status`).pipe(
        Effect.catch((err) => {
          logIsolationDebug(`readProc:${pid}`, err)
          return Effect.succeed<string | null>(null)
        })
      )
      if (!status) continue
      const match = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)/m.exec(status)
      if (!match) continue
      const ruid = Number.parseInt(match[1]!, 10)
      const euid = Number.parseInt(match[2]!, 10)
      const suid = Number.parseInt(match[3]!, 10)
      if (ruid === targetUid || euid === targetUid || suid === targetUid) {
        try {
          process.kill(pid, "SIGKILL")
          killed += 1
        } catch (err) {
          logIsolationDebug(`killPid:${pid}`, err)
        }
      }
    }
    return killed
  })

export const killProcessesByUid = (targetUid: number): Promise<number> =>
  sandboxRuntime.runPromise(killProcessesByUidEffect(targetUid))

/**
 * Removes any top-level `/tmp` artifacts owned by `targetUid` (belt-and-suspenders
 * cleanup in case a tool bypassed `TMPDIR` and wrote directly to `/tmp`).
 */
export const cleanSystemTmpForUidEffect = (
  targetUid: number,
  systemTmpDir = "/tmp"
): Effect.Effect<number, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    if (process.platform !== "linux" || !Number.isInteger(targetUid) || targetUid <= 0) {
      return 0
    }
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    let removed = 0
    const entries = yield* fsSvc.readDirectory(systemTmpDir).pipe(
      Effect.catch(() => Effect.succeed<ReadonlyArray<string>>([]))
    )
    for (const name of entries) {
      const full = pathSvc.join(systemTmpDir, name)
      const st = yield* fsSvc.lstat(full).pipe(
        Effect.catch((err) => {
          logIsolationDebug(`cleanTmp:${name}`, err)
          return Effect.succeed<FileSystem.File.Info | null>(null)
        })
      )
      if (st && Option.isSome(st.uid) && st.uid.value === targetUid) {
        const ok = yield* fsSvc.remove(full, { recursive: true, force: true }).pipe(
          Effect.as(true),
          Effect.catch((err) => {
            logIsolationDebug(`cleanTmp:${name}`, err)
            return Effect.succeed(false)
          })
        )
        if (ok) removed += 1
      }
    }
    return removed
  })

export const cleanSystemTmpForUid = (
  targetUid: number,
  systemTmpDir = "/tmp"
): Promise<number> =>
  sandboxRuntime.runPromise(cleanSystemTmpForUidEffect(targetUid, systemTmpDir))

export const buildSessionIsolationEnv = (
  ctx: SessionIsolationContext
): Record<string, string> => ({
  HOME: ctx.homeDir,
  TMPDIR: ctx.tmpDir,
  TEMP: ctx.tmpDir,
  TMP: ctx.tmpDir,
  XDG_DATA_HOME: path.join(ctx.homeDir, ".local", "share"),
  XDG_CONFIG_HOME: path.join(ctx.homeDir, ".config"),
  XDG_CACHE_HOME: path.join(ctx.homeDir, ".cache"),
  XDG_STATE_HOME: path.join(ctx.homeDir, ".local", "state"),
  COAX_RELEASE_CACHE: path.join(ctx.homeDir, ".cache", "coax-release"),
  PNPM_HOME: path.join(ctx.homeDir, ".local", "share", "pnpm"),
  npm_config_cache: path.join(ctx.homeDir, ".cache", "npm"),
  ...(ctx.username ? { USER: ctx.username, LOGNAME: ctx.username } : {})
})

export const chownSessionPathEffect = (
  ctx: SessionIsolationContext | undefined,
  targetPath: string,
  mode?: number | undefined
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (!ctx) return
    yield* safeChownEffect(targetPath, ctx.uid, ctx.gid)
    if (mode !== undefined) {
      yield* safeChmodEffect(targetPath, mode)
    }
  })

export const chownSessionPath = (
  ctx: SessionIsolationContext | undefined,
  targetPath: string,
  mode?: number | undefined
): Promise<void> => sandboxRuntime.runPromise(chownSessionPathEffect(ctx, targetPath, mode))

/**
 * Recursively updates ownership of bridge-created directories/files inside a session
 * workspace without ever following symlinks (`FileSystem.lstat` + bounded walk).
 */
export const chownSessionTreeEffect = (
  ctx: SessionIsolationContext | undefined,
  rootPath: string,
  maxEntries = 10_000
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    if (!ctx || ctx.uid === undefined || ctx.gid === undefined) return
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const stack: Array<string> = [rootPath]
    let visited = 0
    while (stack.length > 0 && visited < maxEntries) {
      const cur = stack.pop()!
      visited += 1
      const st = yield* fsSvc.lstat(cur).pipe(
        Effect.catch(() => Effect.succeed<FileSystem.File.Info | null>(null))
      )
      if (!st) continue
      if (st.type === "SymbolicLink") {
        yield* Effect.tryPromise({
          try: () => fsp.lchown(cur, ctx.uid!, ctx.gid!),
          catch: (cause) =>
            new SessionIsolationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause
            })
        }).pipe(
          Effect.catch((err) =>
            Effect.sync(() => {
              logIsolationDebug("lchown", err)
            })
          )
        )
        continue
      }
      yield* safeChownEffect(cur, ctx.uid, ctx.gid)
      if (st.type === "Directory") {
        const entries = yield* fsSvc.readDirectory(cur).pipe(
          Effect.catch((err) => {
            logIsolationDebug("readdir", err)
            return Effect.succeed<ReadonlyArray<string>>([])
          })
        )
        for (const entry of entries) {
          stack.push(pathSvc.join(cur, entry))
        }
      }
    }
  })

export const chownSessionTree = (
  ctx: SessionIsolationContext | undefined,
  rootPath: string,
  maxEntries = 10_000
): Promise<void> =>
  sandboxRuntime.runPromise(chownSessionTreeEffect(ctx, rootPath, maxEntries))

export class SessionIsolationManager {
  readonly workspaceRoot: string
  readonly homesRoot: string
  readonly tmpRoot: string
  readonly metaRoot: string
  readonly uidBase: number
  readonly uidCount: number
  readonly enableUidIsolation: boolean

  private readonly sessions = new Map<string, SessionIsolationContext>()
  private readonly sessionOwners = new Map<string, string>()
  private readonly uidToSession = new Map<number, string>()
  private nextSlotCursor = 0
  private initialized = false

  constructor(opts: SessionIsolationManagerOptions) {
    this.workspaceRoot = path.resolve(opts.workspaceRoot)
    const detectedRoot =
      process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0
    this.enableUidIsolation = opts.enableUidIsolation ?? detectedRoot
    // Keep non-root isolation state OUTSIDE `workspaceRoot` so passive workspace directory
    // checks never see internal control-plane metadata alongside session directories.
    const defaultVarBase = detectedRoot
      ? "/var"
      : path.join(
          os.tmpdir(),
          `oa-sandbox-iso-${createHash("sha256").update(this.workspaceRoot).digest("hex").slice(0, 12)}`
        )
    this.homesRoot = path.resolve(opts.homesRoot || path.join(defaultVarBase, "oa-homes"))
    this.tmpRoot = path.resolve(opts.tmpRoot || path.join(defaultVarBase, "oa-tmp"))
    this.metaRoot = path.resolve(opts.metaRoot || path.join(defaultVarBase, "oa-meta"))
    this.uidBase = Math.max(1000, Math.trunc(opts.uidBase ?? DEFAULT_SANDBOX_UID_BASE))
    this.uidCount = Math.max(1, Math.trunc(opts.uidCount ?? DEFAULT_SANDBOX_UID_COUNT))
  }

  initEffect(): Effect.Effect<void, never, FileSystem.FileSystem> {
    const self = this
    return Effect.gen(function* () {
      if (self.initialized) return
      const fsSvc = yield* FileSystem.FileSystem
      yield* fsSvc.makeDirectory(self.workspaceRoot, { recursive: true }).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("initWorkspaceRoot", err)))
      )
      yield* fsSvc.makeDirectory(self.homesRoot, { recursive: true }).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("initHomesRoot", err)))
      )
      yield* fsSvc.makeDirectory(self.tmpRoot, { recursive: true }).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("initTmpRoot", err)))
      )
      yield* fsSvc.makeDirectory(self.metaRoot, { recursive: true, mode: 0o700 }).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("initMetaRoot", err)))
      )
      if (self.enableUidIsolation) {
        // Traverse-only (0711) on shared parent roots prevents non-root workers from
        // listing sibling session UUIDs via `ls /workspace`, `ls /var/oa-homes`, or `ls /var/oa-tmp`.
        yield* safeChownEffect(self.workspaceRoot, 0, 0)
        yield* safeChmodEffect(self.workspaceRoot, 0o711)
        yield* safeChownEffect(self.homesRoot, 0, 0)
        yield* safeChmodEffect(self.homesRoot, 0o711)
        yield* safeChownEffect(self.tmpRoot, 0, 0)
        yield* safeChmodEffect(self.tmpRoot, 0o711)
        yield* safeChownEffect(self.metaRoot, 0, 0)
        yield* safeChmodEffect(self.metaRoot, 0o700)
      } else {
        yield* safeChmodEffect(self.metaRoot, 0o700)
      }
      self.initialized = true
    })
  }

  init(): Promise<void> {
    return sandboxRuntime.runPromise(this.initEffect())
  }

  private metaPathFor(pathSvc: Path.Path, sessionId: string): string {
    return pathSvc.join(this.metaRoot, `${sessionId}.json`)
  }

  private readPersistedMetaEffect(
    sessionId: string
  ): Effect.Effect<PersistedSessionMeta | null, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function* () {
      if (!isValidWorkspaceSessionId(sessionId)) return null
      const fsSvc = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      const raw = yield* fsSvc.readFileString(self.metaPathFor(pathSvc, sessionId)).pipe(
        Effect.catch((err) => {
          logIsolationDebug("readPersistedMeta", err)
          return Effect.succeed<string | null>(null)
        })
      )
      if (raw === null) return null
      const parsedOpt = Schema.decodeUnknownOption(PersistedSessionMetaJsonSchema)(raw)
      if (Option.isNone(parsedOpt)) return null
      const parsed = parsedOpt.value
      return {
        sessionId,
        accountId: parsed.accountId.trim(),
        uid: typeof parsed.uid === "number" && Number.isInteger(parsed.uid) ? parsed.uid : undefined,
        gid: typeof parsed.gid === "number" && Number.isInteger(parsed.gid) ? parsed.gid : undefined,
        createdAtMs: typeof parsed.createdAtMs === "number" ? parsed.createdAtMs : Date.now()
      }
    })
  }

  private writePersistedMetaEffect(
    meta: PersistedSessionMeta
  ): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function* () {
      const fsSvc = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      yield* fsSvc.makeDirectory(self.metaRoot, { recursive: true, mode: 0o700 }).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("writePersistedMeta.mkdir", err)))
      )
      const p = self.metaPathFor(pathSvc, meta.sessionId)
      yield* fsSvc.writeFileString(p, `${JSON.stringify(meta)}\n`).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("writePersistedMeta", err)))
      )
      if (self.enableUidIsolation) {
        yield* safeChownEffect(p, 0, 0)
      }
      yield* safeChmodEffect(p, 0o600)
    })
  }

  getOwnerAccountEffect(
    sessionId: string
  ): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function* () {
      if (!isValidWorkspaceSessionId(sessionId)) return ""
      const mem = self.sessionOwners.get(sessionId)
      if (mem && mem.length > 0) return mem
      const persisted = yield* self.readPersistedMetaEffect(sessionId)
      if (persisted && persisted.accountId.length > 0) {
        self.sessionOwners.set(sessionId, persisted.accountId)
        return persisted.accountId
      }
      return ""
    })
  }

  getOwnerAccount(sessionId: string): Promise<string> {
    return sandboxRuntime.runPromise(this.getOwnerAccountEffect(sessionId))
  }

  checkAccountAccessEffect(
    sessionId: string,
    candidateAccountId: string,
    opts?: { readonly requireAccountWhenBound?: boolean | undefined }
  ): Effect.Effect<SessionAccountCheckResult, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function* () {
      const owner = yield* self.getOwnerAccountEffect(sessionId)
      const candidate = candidateAccountId.trim()
      if (owner.length === 0) {
        return { ok: true, ownerAccountId: "" }
      }
      if (candidate.length === 0) {
        return {
          ok: opts?.requireAccountWhenBound !== true,
          ownerAccountId: owner
        }
      }
      return { ok: owner === candidate, ownerAccountId: owner }
    })
  }

  checkAccountAccess(
    sessionId: string,
    candidateAccountId: string,
    opts?: { readonly requireAccountWhenBound?: boolean | undefined }
  ): Promise<SessionAccountCheckResult> {
    return sandboxRuntime.runPromise(
      this.checkAccountAccessEffect(sessionId, candidateAccountId, opts)
    )
  }

  bindAccountEffect(
    sessionId: string,
    accountId: string
  ): Effect.Effect<void, SessionTenantConflictError, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function* () {
      yield* self.initEffect()
      if (!isValidWorkspaceSessionId(sessionId)) return
      const clean = accountId.trim()
      if (clean.length === 0) return
      const existing = yield* self.getOwnerAccountEffect(sessionId)
      if (existing.length > 0 && existing !== clean) {
        return yield* Effect.fail(new SessionTenantConflictError())
      }
      if (existing === clean) return
      self.sessionOwners.set(sessionId, clean)
      const ctx = self.sessions.get(sessionId)
      const prevMeta = yield* self.readPersistedMetaEffect(sessionId)
      yield* self.writePersistedMetaEffect({
        sessionId,
        accountId: clean,
        uid: ctx?.uid ?? prevMeta?.uid,
        gid: ctx?.gid ?? prevMeta?.gid,
        createdAtMs: prevMeta?.createdAtMs ?? Date.now()
      })
    })
  }

  bindAccount(sessionId: string, accountId: string): Promise<void> {
    return sandboxRuntime.runPromise(this.bindAccountEffect(sessionId, accountId))
  }

  private allocateUidForSession(sessionId: string, preferredUid?: number | undefined): number {
    if (
      preferredUid !== undefined &&
      preferredUid >= this.uidBase &&
      preferredUid < this.uidBase + this.uidCount
    ) {
      const holder = this.uidToSession.get(preferredUid)
      if (!holder || holder === sessionId) {
        this.uidToSession.set(preferredUid, sessionId)
        return preferredUid
      }
    }
    for (let i = 0; i < this.uidCount; i += 1) {
      const slot = (this.nextSlotCursor + i) % this.uidCount
      const candidate = this.uidBase + slot
      if (!this.uidToSession.has(candidate)) {
        this.nextSlotCursor = (slot + 1) % this.uidCount
        this.uidToSession.set(candidate, sessionId)
        return candidate
      }
    }
    throw new Error(
      `Sandbox UID isolation pool exhausted (${this.uidCount} concurrent sessions active)`
    )
  }

  getSession(sessionId: string): SessionIsolationContext | undefined {
    return this.sessions.get(sessionId)
  }

  ensureSessionEffect(
    sessionId: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly accountId?: string | undefined
    }
  ): Effect.Effect<
    SessionIsolationContext,
    SessionTenantConflictError | SessionIsolationError,
    FileSystem.FileSystem | Path.Path
  > {
    const self = this
    return Effect.gen(function* () {
      yield* self.initEffect()
      const pathSvc = yield* Path.Path
      if (!isValidWorkspaceSessionId(sessionId)) {
        return yield* Effect.fail(
          new SessionIsolationError({ message: `Invalid sessionId: ${sessionId}` })
        )
      }
      const candidateAccount = (opts?.accountId ?? "").trim()
      if (candidateAccount.length > 0) {
        yield* self.bindAccountEffect(sessionId, candidateAccount)
      }

      const existing = self.sessions.get(sessionId)
      if (existing) {
        yield* ensurePrivateDirEffect(existing.cwd, existing.uid, existing.gid, 0o700)
        yield* ensurePrivateDirEffect(existing.homeDir, existing.uid, existing.gid, 0o700)
        yield* ensurePrivateDirEffect(existing.tmpDir, existing.uid, existing.gid, 0o700)
        return existing
      }

      const persisted = yield* self.readPersistedMetaEffect(sessionId)
      const uid = self.enableUidIsolation
        ? yield* Effect.try({
            try: () => self.allocateUidForSession(sessionId, persisted?.uid),
            catch: (cause) =>
              new SessionIsolationError({
                message: cause instanceof Error ? cause.message : String(cause),
                cause
              })
          })
        : undefined
      const gid = uid
      const username = uid !== undefined ? formatSandboxUsername(uid - self.uidBase) : undefined

      const cwd =
        opts?.cwd && opts.cwd.trim().length > 0
          ? pathSvc.resolve(opts.cwd)
          : pathSvc.join(self.workspaceRoot, sessionId)
      const homeDir = pathSvc.join(self.homesRoot, sessionId)
      const tmpDir = pathSvc.join(self.tmpRoot, sessionId)

      yield* ensurePrivateDirEffect(cwd, uid, gid, 0o700)
      yield* ensurePrivateDirEffect(homeDir, uid, gid, 0o700)
      yield* ensurePrivateDirEffect(pathSvc.join(homeDir, ".local"), uid, gid, 0o700)
      yield* ensurePrivateDirEffect(pathSvc.join(homeDir, ".local", "share"), uid, gid, 0o700)
      yield* ensurePrivateDirEffect(pathSvc.join(homeDir, ".local", "state"), uid, gid, 0o700)
      yield* ensurePrivateDirEffect(pathSvc.join(homeDir, ".config"), uid, gid, 0o700)
      yield* ensurePrivateDirEffect(pathSvc.join(homeDir, ".cache"), uid, gid, 0o700)
      yield* ensurePrivateDirEffect(
        pathSvc.join(homeDir, ".cache", "coax-release"),
        uid,
        gid,
        0o700
      )
      yield* ensurePrivateDirEffect(
        pathSvc.join(homeDir, ".local", "share", "pnpm"),
        uid,
        gid,
        0o700
      )
      yield* ensurePrivateDirEffect(tmpDir, uid, gid, 0o700)

      const ctx: SessionIsolationContext = {
        sessionId,
        cwd,
        homeDir,
        tmpDir,
        uid,
        gid,
        username,
        isolatedByUid: uid !== undefined
      }
      self.sessions.set(sessionId, ctx)

      const ownerAccount = yield* self.getOwnerAccountEffect(sessionId)
      if (ownerAccount.length > 0 || uid !== undefined) {
        yield* self.writePersistedMetaEffect({
          sessionId,
          accountId: ownerAccount,
          uid,
          gid,
          createdAtMs: persisted?.createdAtMs ?? Date.now()
        })
      }

      return ctx
    })
  }

  ensureSession(
    sessionId: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly accountId?: string | undefined
    }
  ): Promise<SessionIsolationContext> {
    return sandboxRuntime.runPromise(this.ensureSessionEffect(sessionId, opts))
  }

  /**
   * Reaps all processes owned by a session's UID and wipes its isolated directories
   * before releasing the UID slot back to the pool.
   */
  reapSessionEffect(
    sessionId: string,
    opts?: { readonly removeWorkspace?: boolean | undefined }
  ): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function* () {
      const fsSvc = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      const ctx = self.sessions.get(sessionId)
      const persisted = yield* self.readPersistedMetaEffect(sessionId)
      const uid = ctx?.uid ?? persisted?.uid

      if (uid !== undefined) {
        yield* killProcessesByUidEffect(uid)
        yield* cleanSystemTmpForUidEffect(uid)
      }

      const homeDir = ctx?.homeDir ?? pathSvc.join(self.homesRoot, sessionId)
      const tmpDir = ctx?.tmpDir ?? pathSvc.join(self.tmpRoot, sessionId)
      const cwd = ctx?.cwd ?? pathSvc.join(self.workspaceRoot, sessionId)

      yield* fsSvc.remove(homeDir, { recursive: true, force: true }).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("rmHomeDir", err)))
      )
      yield* fsSvc.remove(tmpDir, { recursive: true, force: true }).pipe(
        Effect.catch((err) => Effect.sync(() => logIsolationDebug("rmTmpDir", err)))
      )
      if (opts?.removeWorkspace !== false) {
        yield* fsSvc.remove(cwd, { recursive: true, force: true }).pipe(
          Effect.catch((err) => Effect.sync(() => logIsolationDebug("rmWorkspace", err)))
        )
        yield* fsSvc.remove(self.metaPathFor(pathSvc, sessionId), { force: true }).pipe(
          Effect.catch((err) => Effect.sync(() => logIsolationDebug("rmMeta", err)))
        )
        self.sessionOwners.delete(sessionId)
      }

      self.sessions.delete(sessionId)
      if (uid !== undefined && self.uidToSession.get(uid) === sessionId) {
        self.uidToSession.delete(uid)
      }
    })
  }

  reapSession(
    sessionId: string,
    opts?: { readonly removeWorkspace?: boolean | undefined }
  ): Promise<void> {
    return sandboxRuntime.runPromise(this.reapSessionEffect(sessionId, opts))
  }

  reapAllSessionsEffect(opts?: {
    readonly removeWorkspace?: boolean | undefined
  }): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function* () {
      for (const sessionId of Array.from(self.sessions.keys())) {
        yield* self.reapSessionEffect(sessionId, opts)
      }
    })
  }

  reapAllSessions(opts?: { readonly removeWorkspace?: boolean | undefined }): Promise<void> {
    return sandboxRuntime.runPromise(this.reapAllSessionsEffect(opts))
  }

  healthSummary(): {
    readonly tenantIsolation: "per_session_uid" | "per_session_dir"
    readonly uidPoolSize: number
    readonly activeIsolatedSessions: number
  } {
    return {
      tenantIsolation: this.enableUidIsolation ? "per_session_uid" : "per_session_dir",
      uidPoolSize: this.enableUidIsolation ? this.uidCount : 0,
      activeIsolatedSessions: this.sessions.size
    }
  }
}

export class SessionIsolationService extends Context.Service<
  SessionIsolationService,
  SessionIsolationManager
>()("openagents/sandbox/SessionIsolationService") {
  static readonly layer = (
    opts: SessionIsolationManagerOptions
  ): Layer.Layer<SessionIsolationService, never, FileSystem.FileSystem | Path.Path> =>
    Layer.effect(
      SessionIsolationService,
      Effect.acquireRelease(
        Effect.gen(function* () {
          const mgr = new SessionIsolationManager(opts)
          yield* mgr.initEffect()
          return mgr
        }),
        (mgr) => mgr.reapAllSessionsEffect({ removeWorkspace: false })
      )
    )
}
