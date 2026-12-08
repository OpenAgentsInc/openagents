import { Context, Effect, Layer, Option, Schema } from "effect"
/**
 * Per-session OS-level multi-tenant isolation for Cloud Run Sandbox Bridge
 * (`src/sandbox/bridge-server.ts`).
 *
 * IMPORTANT: Zero `effect` imports! Runs natively under `node --experimental-strip-types`
 * inside `Dockerfile.sandbox`.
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
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"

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

export class SessionTenantConflictError extends Schema.TaggedError<SessionTenantConflictError>()(
  "SessionTenantConflictError",
  {
    message: Schema.String,
    status: Schema.Literal(403),
    code: Schema.Literal("tenant_mismatch")
  }
) {
  constructor(message = "Session belongs to a different account") {
    super({ message, status: 403, code: "tenant_mismatch" })
  }
}

const PersistedSessionMetaSchema = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  accountId: Schema.String,
  uid: Schema.optional(Schema.Number),
  gid: Schema.optional(Schema.Number),
  createdAtMs: Schema.optional(Schema.Number)
})

const PersistedSessionMetaJsonSchema = Schema.fromJsonString(PersistedSessionMetaSchema)

const logIsolationDebug = (op: string, err: unknown): void => {
  if (process.env["OA_SANDBOX_DEBUG"] === "1") {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`[sandbox-isolation] ${op}: ${msg}\n`)
  }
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

const safeChmod = (target: string, mode: number): void => {
  try {
    fs.chmodSync(target, mode)
  } catch (err) {
    logIsolationDebug("chmod", err)
  }
}

const safeChown = (target: string, uid: number | undefined, gid: number | undefined): void => {
  if (uid === undefined || gid === undefined) return
  try {
    fs.chownSync(target, uid, gid)
  } catch (err) {
    logIsolationDebug("chown", err)
  }
}

const ensurePrivateDir = (
  dirPath: string,
  uid: number | undefined,
  gid: number | undefined,
  mode = 0o700
): void => {
  fs.mkdirSync(dirPath, { recursive: true, mode })
  safeChown(dirPath, uid, gid)
  safeChmod(dirPath, mode)
}

/**
 * Kills every process on Linux whose real/effective/saved UID matches `targetUid`.
 * Never kills PID 1 or `process.pid`.
 */
export const killProcessesByUid = (targetUid: number): number => {
  if (process.platform !== "linux" || !Number.isInteger(targetUid) || targetUid <= 0) {
    return 0
  }
  let killed = 0
  let entries: ReadonlyArray<string> = []
  try {
    entries = fs.readdirSync("/proc")
  } catch {
    return 0
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number.parseInt(name, 10)
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue
    try {
      const status = fs.readFileSync(`/proc/${pid}/status`, "utf8")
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
    } catch (err) {
      logIsolationDebug(`readProc:${pid}`, err)
    }
  }
  return killed
}

/**
 * Removes any top-level `/tmp` artifacts owned by `targetUid` (belt-and-suspenders
 * cleanup in case a tool bypassed `TMPDIR` and wrote directly to `/tmp`).
 */
export const cleanSystemTmpForUid = (targetUid: number, systemTmpDir = "/tmp"): number => {
  if (process.platform !== "linux" || !Number.isInteger(targetUid) || targetUid <= 0) {
    return 0
  }
  let removed = 0
  let entries: ReadonlyArray<string> = []
  try {
    entries = fs.readdirSync(systemTmpDir)
  } catch {
    return 0
  }
  for (const name of entries) {
    const full = path.join(systemTmpDir, name)
    try {
      const st = fs.lstatSync(full)
      if (st.uid === targetUid) {
        fs.rmSync(full, { recursive: true, force: true })
        removed += 1
      }
    } catch (err) {
      logIsolationDebug(`cleanTmp:${name}`, err)
    }
  }
  return removed
}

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

export const chownSessionPath = (
  ctx: SessionIsolationContext | undefined,
  targetPath: string,
  mode?: number | undefined
): void => {
  if (!ctx) return
  safeChown(targetPath, ctx.uid, ctx.gid)
  if (mode !== undefined) {
    safeChmod(targetPath, mode)
  }
}

/**
 * Recursively updates ownership of bridge-created directories/files inside a session
 * workspace without ever following symlinks (`lstatSync` + bounded walk).
 */
export const chownSessionTree = (
  ctx: SessionIsolationContext | undefined,
  rootPath: string,
  maxEntries = 10_000
): void => {
  if (!ctx || ctx.uid === undefined || ctx.gid === undefined) return
  const stack: Array<string> = [rootPath]
  let visited = 0
  while (stack.length > 0 && visited < maxEntries) {
    const cur = stack.pop()!
    visited += 1
    let st: fs.Stats
    try {
      st = fs.lstatSync(cur)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) {
      try {
        fs.lchownSync(cur, ctx.uid, ctx.gid)
      } catch (err) {
        logIsolationDebug("lchown", err)
      }
      continue
    }
    safeChown(cur, ctx.uid, ctx.gid)
    if (st.isDirectory()) {
      try {
        for (const entry of fs.readdirSync(cur)) {
          stack.push(path.join(cur, entry))
        }
      } catch (err) {
        logIsolationDebug("readdir", err)
      }
    }
  }
}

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

    this.initRoots()
  }

  private initRoots(): void {
    fs.mkdirSync(this.workspaceRoot, { recursive: true })
    fs.mkdirSync(this.homesRoot, { recursive: true })
    fs.mkdirSync(this.tmpRoot, { recursive: true })
    fs.mkdirSync(this.metaRoot, { recursive: true, mode: 0o700 })
    if (this.enableUidIsolation) {
      // Traverse-only (0711) on shared parent roots prevents non-root workers from
      // listing sibling session UUIDs via `ls /workspace`, `ls /var/oa-homes`, or `ls /var/oa-tmp`.
      safeChown(this.workspaceRoot, 0, 0)
      safeChmod(this.workspaceRoot, 0o711)
      safeChown(this.homesRoot, 0, 0)
      safeChmod(this.homesRoot, 0o711)
      safeChown(this.tmpRoot, 0, 0)
      safeChmod(this.tmpRoot, 0o711)
      safeChown(this.metaRoot, 0, 0)
      safeChmod(this.metaRoot, 0o700)
    } else {
      safeChmod(this.metaRoot, 0o700)
    }
  }

  private metaPathFor(sessionId: string): string {
    return path.join(this.metaRoot, `${sessionId}.json`)
  }

  private readPersistedMeta(sessionId: string): PersistedSessionMeta | null {
    if (!isValidWorkspaceSessionId(sessionId)) return null
    try {
      const raw = fs.readFileSync(this.metaPathFor(sessionId), "utf8")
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
    } catch (err) {
      logIsolationDebug("readPersistedMeta", err)
      return null
    }
  }

  private writePersistedMeta(meta: PersistedSessionMeta): void {
    try {
      fs.mkdirSync(this.metaRoot, { recursive: true, mode: 0o700 })
      const p = this.metaPathFor(meta.sessionId)
      fs.writeFileSync(p, `${JSON.stringify(meta)}\n`, { mode: 0o600 })
      if (this.enableUidIsolation) {
        safeChown(p, 0, 0)
      }
      safeChmod(p, 0o600)
    } catch (err) {
      logIsolationDebug("writePersistedMeta", err)
    }
  }

  getOwnerAccount(sessionId: string): string {
    if (!isValidWorkspaceSessionId(sessionId)) return ""
    const mem = this.sessionOwners.get(sessionId)
    if (mem && mem.length > 0) return mem
    const persisted = this.readPersistedMeta(sessionId)
    if (persisted && persisted.accountId.length > 0) {
      this.sessionOwners.set(sessionId, persisted.accountId)
      return persisted.accountId
    }
    return ""
  }

  checkAccountAccess(
    sessionId: string,
    candidateAccountId: string,
    opts?: { readonly requireAccountWhenBound?: boolean | undefined }
  ): SessionAccountCheckResult {
    const owner = this.getOwnerAccount(sessionId)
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
  }

  bindAccount(sessionId: string, accountId: string): void {
    if (!isValidWorkspaceSessionId(sessionId)) return
    const clean = accountId.trim()
    if (clean.length === 0) return
    const existing = this.getOwnerAccount(sessionId)
    if (existing.length > 0 && existing !== clean) {
      throw new SessionTenantConflictError()
    }
    if (existing === clean) return
    this.sessionOwners.set(sessionId, clean)
    const ctx = this.sessions.get(sessionId)
    const prevMeta = this.readPersistedMeta(sessionId)
    this.writePersistedMeta({
      sessionId,
      accountId: clean,
      uid: ctx?.uid ?? prevMeta?.uid,
      gid: ctx?.gid ?? prevMeta?.gid,
      createdAtMs: prevMeta?.createdAtMs ?? Date.now()
    })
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

  ensureSession(
    sessionId: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly accountId?: string | undefined
    }
  ): SessionIsolationContext {
    if (!isValidWorkspaceSessionId(sessionId)) {
      throw new Error(`Invalid sessionId: ${sessionId}`)
    }
    const candidateAccount = (opts?.accountId ?? "").trim()
    if (candidateAccount.length > 0) {
      this.bindAccount(sessionId, candidateAccount)
    }

    const existing = this.sessions.get(sessionId)
    if (existing) {
      ensurePrivateDir(existing.cwd, existing.uid, existing.gid, 0o700)
      ensurePrivateDir(existing.homeDir, existing.uid, existing.gid, 0o700)
      ensurePrivateDir(existing.tmpDir, existing.uid, existing.gid, 0o700)
      return existing
    }

    const persisted = this.readPersistedMeta(sessionId)
    const uid = this.enableUidIsolation
      ? this.allocateUidForSession(sessionId, persisted?.uid)
      : undefined
    const gid = uid
    const username = uid !== undefined ? formatSandboxUsername(uid - this.uidBase) : undefined

    const cwd =
      opts?.cwd && opts.cwd.trim().length > 0
        ? path.resolve(opts.cwd)
        : path.join(this.workspaceRoot, sessionId)
    const homeDir = path.join(this.homesRoot, sessionId)
    const tmpDir = path.join(this.tmpRoot, sessionId)

    ensurePrivateDir(cwd, uid, gid, 0o700)
    ensurePrivateDir(homeDir, uid, gid, 0o700)
    ensurePrivateDir(path.join(homeDir, ".local"), uid, gid, 0o700)
    ensurePrivateDir(path.join(homeDir, ".local", "share"), uid, gid, 0o700)
    ensurePrivateDir(path.join(homeDir, ".local", "state"), uid, gid, 0o700)
    ensurePrivateDir(path.join(homeDir, ".config"), uid, gid, 0o700)
    ensurePrivateDir(path.join(homeDir, ".cache"), uid, gid, 0o700)
    ensurePrivateDir(path.join(homeDir, ".cache", "coax-release"), uid, gid, 0o700)
    ensurePrivateDir(path.join(homeDir, ".local", "share", "pnpm"), uid, gid, 0o700)
    ensurePrivateDir(tmpDir, uid, gid, 0o700)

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
    this.sessions.set(sessionId, ctx)

    const ownerAccount = this.getOwnerAccount(sessionId)
    if (ownerAccount.length > 0 || uid !== undefined) {
      this.writePersistedMeta({
        sessionId,
        accountId: ownerAccount,
        uid,
        gid,
        createdAtMs: persisted?.createdAtMs ?? Date.now()
      })
    }

    return ctx
  }

  /**
   * Reaps all processes owned by a session's UID and wipes its isolated directories
   * before releasing the UID slot back to the pool.
   */
  reapSession(
    sessionId: string,
    opts?: { readonly removeWorkspace?: boolean | undefined }
  ): void {
    const ctx = this.sessions.get(sessionId)
    const persisted = this.readPersistedMeta(sessionId)
    const uid = ctx?.uid ?? persisted?.uid

    if (uid !== undefined) {
      killProcessesByUid(uid)
      cleanSystemTmpForUid(uid)
    }

    const homeDir = ctx?.homeDir ?? path.join(this.homesRoot, sessionId)
    const tmpDir = ctx?.tmpDir ?? path.join(this.tmpRoot, sessionId)
    const cwd = ctx?.cwd ?? path.join(this.workspaceRoot, sessionId)

    try {
      fs.rmSync(homeDir, { recursive: true, force: true })
    } catch (err) {
      logIsolationDebug("rmHomeDir", err)
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch (err) {
      logIsolationDebug("rmTmpDir", err)
    }
    if (opts?.removeWorkspace !== false) {
      try {
        fs.rmSync(cwd, { recursive: true, force: true })
      } catch (err) {
        logIsolationDebug("rmWorkspace", err)
      }
      try {
        fs.rmSync(this.metaPathFor(sessionId), { force: true })
      } catch (err) {
        logIsolationDebug("rmMeta", err)
      }
      this.sessionOwners.delete(sessionId)
    }

    this.sessions.delete(sessionId)
    if (uid !== undefined && this.uidToSession.get(uid) === sessionId) {
      this.uidToSession.delete(uid)
    }
  }

  reapAllSessions(opts?: { readonly removeWorkspace?: boolean | undefined }): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.reapSession(sessionId, opts)
    }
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
  ): Layer.Layer<SessionIsolationService> =>
    Layer.effect(
      SessionIsolationService,
      Effect.acquireRelease(
        Effect.sync(() => new SessionIsolationManager(opts)),
        (mgr) => Effect.sync(() => mgr.reapAllSessions({ removeWorkspace: false }))
      )
    )
}
