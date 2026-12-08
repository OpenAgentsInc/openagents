// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Quota-Enforced Persistent Agent File Stores (`#14256`).
 *
 * Mounts two filesystem-backed agent stores with zero extra tool-schema tokens:
 *   - Session Store:  `~/.openagents/stores/sessions/<sessionId>/files`
 *   - Personal Store: `~/.openagents/stores/personal/<userScope>/files`
 *
 * Enforces a hard `100 MiB` live-bytes quota per store via SQLite triggers in
 * `.sync/index.sqlite`, optimistic `base_etag` concurrency for cross-device personal
 * store sync, fail-closed `detectSecretInMemoryText` cloud-sync gating, and pin-lease
 * aware LRU eviction of old unpinned session caches.
 */
import crypto from "node:crypto"
import os from "node:os"
import path from "node:path"
import { Effect, FileSystem, Option, Path, PlatformError, Schema } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  readJsonFileEffect,
  writeJsonAtomicEffect
} from "@openagentsinc/shared/node/effect-filesystem.ts"
import { DatabaseSync } from "node:sqlite"
import { readAgentEnvString } from "./agentEnvConfig.ts"
import { sanitizeArtifactSegment } from "./sessionArtifacts.ts"
import { syncPersistenceRuntime } from "./syncPersistenceLayer.ts"
import { detectSecretInMemoryText } from "./verifiedMemory.ts"

export const DEFAULT_AGENT_STORE_QUOTA_BYTES = 100 * 1024 * 1024 // 100 MiB
export const DEFAULT_STORE_PIN_TTL_MS = 6 * 60 * 60 * 1000 // 6 hours

export const resolveOpenAgentsStoresRoot = (overrideDir?: string): string => {
  const explicit = overrideDir?.trim() || readAgentEnvString("OA_STORES_DIR")
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit)
  }
  return path.join(os.homedir(), ".openagents", "stores")
}

export const resolveSessionStoreRoot = (sessionId: string, storesRoot?: string): string =>
  path.join(
    resolveOpenAgentsStoresRoot(storesRoot),
    "sessions",
    sanitizeArtifactSegment(sessionId, "session")
  )

export const resolveSessionStoreFilesDir = (sessionId: string, storesRoot?: string): string =>
  path.join(resolveSessionStoreRoot(sessionId, storesRoot), "files")

export const resolvePersonalStoreRoot = (userScope = "default", storesRoot?: string): string =>
  path.join(
    resolveOpenAgentsStoresRoot(storesRoot),
    "personal",
    sanitizeArtifactSegment(userScope, "default")
  )

export const resolvePersonalStoreFilesDir = (userScope = "default", storesRoot?: string): string =>
  path.join(resolvePersonalStoreRoot(userScope, storesRoot), "files")

const normalizeStoreRelPath = (rawRelPath: string): string => {
  const clean = rawRelPath.replace(/\\/g, "/").replace(/^\/+/, "").trim()
  if (!clean || clean.includes("\0")) {
    throw new Error(`Invalid store relative path: ${JSON.stringify(rawRelPath)}`)
  }
  const segments = clean.split("/")
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg === ".sync") {
      throw new Error(`Store relative path escapes or targets reserved segment: ${rawRelPath}`)
    }
  }
  return segments.join("/")
}

export const computeStoreFileEtag = (sha256Hex: string, sizeBytes: number): string =>
  `"sha256:${sha256Hex.slice(0, 32)}:${sizeBytes}"`

export interface StoreFileRecord {
  readonly relPath: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly etag: string
  readonly baseEtag: string | null
  readonly syncBlockedSecret: string | null
  readonly updatedAt: number
}

export type StoreWriteResult =
  | {
      readonly ok: true
      readonly relPath: string
      readonly absPath: string
      readonly sizeBytes: number
      readonly liveBytes: number
      readonly etag: string
      readonly syncBlockedSecret: string | null
    }
  | {
      readonly ok: false
      readonly reason: "quota_exceeded" | "etag_conflict" | "invalid_path"
      readonly message: string
      readonly currentEtag?: string | undefined
      readonly liveBytes?: number | undefined
      readonly quotaBytes?: number | undefined
    }

export interface CloudSyncCandidate {
  readonly relPath: string
  readonly absPath: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly etag: string
  readonly baseEtag: string | null
}

export interface CloudSyncPreparationResult {
  readonly uploadable: ReadonlyArray<CloudSyncCandidate>
  readonly blockedSecrets: ReadonlyArray<{
    readonly relPath: string
    readonly secretKind: string
  }>
}

export class PersistentAgentFileStore {
  readonly storeRoot: string
  readonly filesDir: string
  readonly syncDir: string
  readonly indexDbPath: string
  readonly quotaBytes: number
  private readonly db: DatabaseSync
  private closed = false

  constructor(opts: {
    readonly storeRoot: string
    readonly quotaBytes?: number | undefined
  }) {
    this.storeRoot = path.resolve(opts.storeRoot)
    this.filesDir = path.join(this.storeRoot, "files")
    this.syncDir = path.join(this.storeRoot, ".sync")
    this.indexDbPath = path.join(this.syncDir, "index.sqlite")
    this.quotaBytes = Math.max(1024, opts.quotaBytes ?? DEFAULT_AGENT_STORE_QUOTA_BYTES)

    syncPersistenceRuntime.runSync(
      Effect.gen({ self: this }, function* () {
        const fileSys = yield* FileSystem.FileSystem
        yield* fileSys.makeDirectory(this.filesDir, { recursive: true, mode: 0o700 })
        yield* fileSys.makeDirectory(this.syncDir, { recursive: true, mode: 0o700 })
      })
    )

    this.db = new DatabaseSync(this.indexDbPath)
    this.initSchema()
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS store_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        live_bytes INTEGER NOT NULL DEFAULT 0,
        quota_bytes INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS store_files (
        rel_path TEXT PRIMARY KEY,
        size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
        sha256 TEXT NOT NULL,
        etag TEXT NOT NULL,
        base_etag TEXT,
        sync_blocked_secret TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pin_leases (
        holder_id TEXT PRIMARY KEY,
        acquired_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TRIGGER IF NOT EXISTS trg_store_files_quota_insert
      BEFORE INSERT ON store_files
      BEGIN
        SELECT CASE
          WHEN (SELECT live_bytes FROM store_meta WHERE id = 1) + NEW.size_bytes >
               (SELECT quota_bytes FROM store_meta WHERE id = 1)
          THEN RAISE(ABORT, 'STORE_QUOTA_EXCEEDED: write exceeds persistent store quota')
        END;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_store_files_after_insert
      AFTER INSERT ON store_files
      BEGIN
        UPDATE store_meta
           SET live_bytes = live_bytes + NEW.size_bytes,
               updated_at = NEW.updated_at
         WHERE id = 1;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_store_files_quota_update
      BEFORE UPDATE ON store_files
      BEGIN
        SELECT CASE
          WHEN (SELECT live_bytes FROM store_meta WHERE id = 1) - OLD.size_bytes + NEW.size_bytes >
               (SELECT quota_bytes FROM store_meta WHERE id = 1)
          THEN RAISE(ABORT, 'STORE_QUOTA_EXCEEDED: update exceeds persistent store quota')
        END;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_store_files_after_update
      AFTER UPDATE ON store_files
      BEGIN
        UPDATE store_meta
           SET live_bytes = MAX(0, live_bytes - OLD.size_bytes + NEW.size_bytes),
               updated_at = NEW.updated_at
         WHERE id = 1;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_store_files_after_delete
      AFTER DELETE ON store_files
      BEGIN
        UPDATE store_meta
           SET live_bytes = MAX(0, live_bytes - OLD.size_bytes),
               updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
         WHERE id = 1;
      END;
    `)

    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO store_meta (id, live_bytes, quota_bytes, updated_at)
         VALUES (1, 0, ?, ?)
         ON CONFLICT(id) DO UPDATE SET quota_bytes = excluded.quota_bytes`
      )
      .run(this.quotaBytes, now)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  getLiveBytes(): number {
    const row = this.db.prepare("SELECT live_bytes FROM store_meta WHERE id = 1").get() as
      | { live_bytes: number }
      | undefined
    return row ? Number(row.live_bytes) : 0
  }

  getFileRecord(rawRelPath: string): StoreFileRecord | null {
    const relPath = normalizeStoreRelPath(rawRelPath)
    const row = this.db
      .prepare(
        `SELECT rel_path, size_bytes, sha256, etag, base_etag, sync_blocked_secret, updated_at
           FROM store_files
          WHERE rel_path = ?`
      )
      .get(relPath) as
      | {
          rel_path: string
          size_bytes: number
          sha256: string
          etag: string
          base_etag: string | null
          sync_blocked_secret: string | null
          updated_at: number
        }
      | undefined
    if (!row) return null
    return {
      relPath: row.rel_path,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256,
      etag: row.etag,
      baseEtag: row.base_etag,
      syncBlockedSecret: row.sync_blocked_secret,
      updatedAt: Number(row.updated_at)
    }
  }

  /**
   * Checks whether writing `incomingBytes` to `rawRelPath` fits within the SQLite-tracked quota.
   */
  checkQuotaForWrite(
    rawRelPath: string,
    incomingBytes: number
  ): { readonly allowed: boolean; readonly projectedBytes: number; readonly quotaBytes: number } {
    const relPath = normalizeStoreRelPath(rawRelPath)
    const existing = this.getFileRecord(relPath)
    const prevBytes = existing ? existing.sizeBytes : 0
    const projectedBytes = Math.max(0, this.getLiveBytes() - prevBytes + incomingBytes)
    return {
      allowed: projectedBytes <= this.quotaBytes,
      projectedBytes,
      quotaBytes: this.quotaBytes
    }
  }

  /**
   * Atomically writes a UTF-8 file to `files/<relPath>`, enforcing optimistic `baseEtag`
   * concurrency, SQLite trigger `100 MiB` quota enforcement, and fail-closed secret tagging.
   */
  writeFile(input: {
    readonly relPath: string
    readonly content: string
    readonly baseEtag?: string | null | undefined
  }): StoreWriteResult {
    let relPath: string
    try {
      relPath = normalizeStoreRelPath(input.relPath)
    } catch (err) {
      return {
        ok: false,
        reason: "invalid_path",
        message: err instanceof Error ? err.message : String(err)
      }
    }

    const existing = this.getFileRecord(relPath)
    if (input.baseEtag !== undefined) {
      const currentEtag = existing?.etag ?? null
      if (currentEtag !== input.baseEtag) {
        return {
          ok: false,
          reason: "etag_conflict",
          currentEtag: currentEtag ?? undefined,
          message: `Concurrent edit conflict on personal store file '${relPath}': expected base_etag=${String(input.baseEtag)}, found current etag=${String(currentEtag)}. Re-read '${relPath}' and merge changes before writing.`
        }
      }
    }

    const buf = Buffer.from(input.content, "utf8")
    const sizeBytes = buf.byteLength
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex")
    const etag = computeStoreFileEtag(sha256, sizeBytes)
    const secretHit = detectSecretInMemoryText(input.content)
    const now = Date.now()
    const absPath = path.join(this.filesDir, relPath)

    // Record in SQLite FIRST so the BEFORE INSERT/UPDATE quota trigger aborts cleanly
    // before touching the target file on disk.
    try {
      this.db.exec("BEGIN IMMEDIATE")
      this.db
        .prepare(
          `INSERT INTO store_files (rel_path, size_bytes, sha256, etag, base_etag, sync_blocked_secret, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(rel_path) DO UPDATE SET
             size_bytes = excluded.size_bytes,
             sha256 = excluded.sha256,
             etag = excluded.etag,
             base_etag = excluded.base_etag,
             sync_blocked_secret = excluded.sync_blocked_secret,
             updated_at = excluded.updated_at`
        )
        .run(
          relPath,
          sizeBytes,
          sha256,
          etag,
          existing?.etag ?? input.baseEtag ?? null,
          secretHit,
          now
        )
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch (rollbackErr) {
        recordNonFatalError("agentStores", rollbackErr, "write-rollback")
      }
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes("STORE_QUOTA_EXCEEDED")) {
        return {
          ok: false,
          reason: "quota_exceeded",
          liveBytes: this.getLiveBytes(),
          quotaBytes: this.quotaBytes,
          message: `Refused: write to '${relPath}' (${sizeBytes.toLocaleString("en-US")} bytes) exceeds store quota (${this.quotaBytes.toLocaleString("en-US")} bytes). Delete obsolete store files first.`
        }
      }
      throw err
    }

    syncPersistenceRuntime.runSync(
      Effect.gen(function* () {
        const fileSys = yield* FileSystem.FileSystem
        const p = yield* Path.Path
        yield* fileSys.makeDirectory(p.dirname(absPath), { recursive: true, mode: 0o700 })
        const tmpPath = `${absPath}.tmp.${process.pid}.${now}`
        yield* fileSys.writeFile(tmpPath, buf, { mode: 0o600 })
        yield* fileSys.rename(tmpPath, absPath)
      })
    )

    return {
      ok: true,
      relPath,
      absPath,
      sizeBytes,
      liveBytes: this.getLiveBytes(),
      etag,
      syncBlockedSecret: secretHit
    }
  }

  /**
   * Reconciles a direct disk `write`/`edit` tool mutation under `files/` into `.sync/index.sqlite`.
   * If the SQLite trigger rejects the new size for exceeding `quota_bytes`, reverts/removes the
   * overflowing mutation so disk and SQLite stay in lockstep.
   */
  reconcileDiskMutation(absTargetPath: string): StoreWriteResult {
    const relRaw = path.relative(this.filesDir, path.resolve(absTargetPath)).replace(/\\/g, "/")
    let relPath: string
    try {
      relPath = normalizeStoreRelPath(relRaw)
    } catch (err) {
      return {
        ok: false,
        reason: "invalid_path",
        message: err instanceof Error ? err.message : String(err)
      }
    }

    const absPath = path.join(this.filesDir, relPath)
    const existsOnDisk = syncPersistenceRuntime.runSync(
      Effect.flatMap(FileSystem.FileSystem, (fileSys) =>
        fileSys.exists(absPath).pipe(Effect.orElseSucceed(() => false))
      )
    )
    if (!existsOnDisk) {
      this.deleteFile(relPath)
      return {
        ok: true,
        relPath,
        absPath,
        sizeBytes: 0,
        liveBytes: this.getLiveBytes(),
        etag: computeStoreFileEtag("", 0),
        syncBlockedSecret: null
      }
    }

    const bytes = syncPersistenceRuntime.runSync(
      Effect.flatMap(FileSystem.FileSystem, (fileSys) => fileSys.readFile(absPath))
    )
    const buf = Buffer.from(bytes)
    const sizeBytes = buf.byteLength
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex")
    const etag = computeStoreFileEtag(sha256, sizeBytes)
    const textSample = buf.toString("utf8")
    const secretHit = detectSecretInMemoryText(textSample)
    const existing = this.getFileRecord(relPath)
    const now = Date.now()

    try {
      this.db.exec("BEGIN IMMEDIATE")
      this.db
        .prepare(
          `INSERT INTO store_files (rel_path, size_bytes, sha256, etag, base_etag, sync_blocked_secret, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(rel_path) DO UPDATE SET
             size_bytes = excluded.size_bytes,
             sha256 = excluded.sha256,
             etag = excluded.etag,
             base_etag = excluded.base_etag,
             sync_blocked_secret = excluded.sync_blocked_secret,
             updated_at = excluded.updated_at`
        )
        .run(relPath, sizeBytes, sha256, etag, existing?.etag ?? null, secretHit, now)
      this.db.exec("COMMIT")
      return {
        ok: true,
        relPath,
        absPath,
        sizeBytes,
        liveBytes: this.getLiveBytes(),
        etag,
        syncBlockedSecret: secretHit
      }
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch (rollbackErr) {
        recordNonFatalError("agentStores", rollbackErr, "reconcile-rollback")
      }
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes("STORE_QUOTA_EXCEEDED")) {
        if (!existing) {
          syncPersistenceRuntime.runSync(
            Effect.flatMap(FileSystem.FileSystem, (fileSys) =>
              fileSys.remove(absPath, { force: true })
            ).pipe(
              Effect.catch((rmErr) => {
                recordNonFatalError("agentStores", rmErr, "reconcile-quota-remove")
                return Effect.void
              })
            )
          )
        }
        return {
          ok: false,
          reason: "quota_exceeded",
          liveBytes: this.getLiveBytes(),
          quotaBytes: this.quotaBytes,
          message: `Refused: store file '${relPath}' (${sizeBytes.toLocaleString("en-US")} bytes) exceeds 100 MiB store quota.`
        }
      }
      throw err
    }
  }

  deleteFile(rawRelPath: string): boolean {
    const relPath = normalizeStoreRelPath(rawRelPath)
    const absPath = path.join(this.filesDir, relPath)
    const res = this.db.prepare("DELETE FROM store_files WHERE rel_path = ?").run(relPath)
    syncPersistenceRuntime.runSync(
      Effect.flatMap(FileSystem.FileSystem, (fileSys) =>
        fileSys.remove(absPath, { force: true })
      ).pipe(
        Effect.catch((rmErr) => {
          recordNonFatalError("agentStores", rmErr, "delete-file-remove")
          return Effect.void
        })
      )
    )
    return Number(res.changes) > 0
  }

  /**
   * Prepares files eligible for off-device Convex/cloud sync, fail-closed blocking any file
   * flagged by `detectSecretInMemoryText` (re-scanning live disk contents as defense-in-depth).
   */
  prepareCloudSyncBatch(): CloudSyncPreparationResult {
    const rows = this.db
      .prepare(
        `SELECT rel_path, size_bytes, sha256, etag, base_etag, sync_blocked_secret
           FROM store_files
          ORDER BY rel_path ASC`
      )
      .all() as Array<{
      rel_path: string
      size_bytes: number
      sha256: string
      etag: string
      base_etag: string | null
      sync_blocked_secret: string | null
    }>

    const uploadable: Array<CloudSyncCandidate> = []
    const blockedSecrets: Array<{ readonly relPath: string; readonly secretKind: string }> = []

    for (const row of rows) {
      const absPath = path.join(this.filesDir, row.rel_path)
      let liveSecret = row.sync_blocked_secret
      if (!liveSecret) {
        const fileCheck = syncPersistenceRuntime.runSync(
          Effect.gen(function* () {
            const fileSys = yield* FileSystem.FileSystem
            const exists = yield* fileSys.exists(absPath).pipe(Effect.orElseSucceed(() => false))
            if (!exists) return { exists: false as const, text: null as string | null }
            const text = yield* fileSys.readFileString(absPath, "utf8").pipe(
              Effect.map((s) => ({ exists: true as const, text: s as string | null })),
              Effect.catch((readErr) => {
                recordNonFatalError("agentStores", readErr, "prepare-cloud-sync-read")
                return Effect.succeed({ exists: true as const, text: null as string | null })
              })
            )
            return text
          })
        )
        if (fileCheck.exists) {
          liveSecret =
            fileCheck.text !== null
              ? detectSecretInMemoryText(fileCheck.text)
              : "unreadable_file"
        }
      }
      if (liveSecret) {
        blockedSecrets.push({ relPath: row.rel_path, secretKind: liveSecret })
        continue
      }
      uploadable.push({
        relPath: row.rel_path,
        absPath,
        sizeBytes: Number(row.size_bytes),
        sha256: row.sha256,
        etag: row.etag,
        baseEtag: row.base_etag
      })
    }

    return { uploadable, blockedSecrets }
  }

  acquirePin(holderId: string, ttlMs = DEFAULT_STORE_PIN_TTL_MS): void {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO pin_leases (holder_id, acquired_at, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(holder_id) DO UPDATE SET acquired_at = excluded.acquired_at, expires_at = excluded.expires_at`
      )
      .run(holderId, now, now + Math.max(1_000, ttlMs))
  }

  releasePin(holderId: string): void {
    this.db.prepare("DELETE FROM pin_leases WHERE holder_id = ?").run(holderId)
  }

  hasActivePin(nowMs = Date.now()): boolean {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM pin_leases WHERE expires_at > ?")
      .get(nowMs) as { cnt: number } | undefined
    return Number(row?.cnt ?? 0) > 0
  }
}

/**
 * Effectful `FileSystem` + `Path` LRU eviction of unpinned session stores (#14580).
 */
export const evictUnpinnedSessionStoresEffect = (opts: {
  readonly storesRoot?: string | undefined
  readonly maxUnpinnedStores: number
  readonly nowMs?: number | undefined
}): Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const root = resolveOpenAgentsStoresRoot(opts.storesRoot)
    const sessionsDir = p.join(root, "sessions")
    if (!(yield* fileSys.exists(sessionsDir).pipe(Effect.orElseSucceed(() => false)))) {
      return []
    }
    const now = opts.nowMs ?? Date.now()

    const candidates: Array<{ readonly sessionDir: string; readonly mtimeMs: number }> = []
    const entries = yield* fileSys.readDirectory(sessionsDir)
    for (const name of entries) {
      const sessionDir = p.join(sessionsDir, name)
      const dirInfo = yield* fileSys.stat(sessionDir).pipe(Effect.orElseSucceed(() => null))
      if (!dirInfo || dirInfo.type !== "Directory") continue
      const dbPath = p.join(sessionDir, ".sync", "index.sqlite")
      let pinned = false
      let updatedAt = 0
      if (yield* fileSys.exists(dbPath).pipe(Effect.orElseSucceed(() => false))) {
        const store = new PersistentAgentFileStore({ storeRoot: sessionDir })
        try {
          pinned = store.hasActivePin(now)
          const dbInfo = yield* fileSys.stat(dbPath)
          updatedAt = Option.isSome(dbInfo.mtime) ? dbInfo.mtime.value.getTime() : 0
        } finally {
          store.close()
        }
      } else {
        updatedAt = Option.isSome(dirInfo.mtime) ? dirInfo.mtime.value.getTime() : 0
      }
      if (!pinned) {
        candidates.push({ sessionDir, mtimeMs: updatedAt })
      }
    }

    candidates.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const evicted: Array<string> = []
    while (candidates.length > Math.max(0, opts.maxUnpinnedStores)) {
      const oldest = candidates.shift()!
      yield* fileSys.remove(oldest.sessionDir, { recursive: true, force: true })
      evicted.push(oldest.sessionDir)
    }
    return evicted
  })

/**
 * LRU-evicts unpinned session stores under `<storesRoot>/sessions/` while keeping all
 * actively pinned sessions untouched.
 */
export const evictUnpinnedSessionStores = (opts: {
  readonly storesRoot?: string | undefined
  readonly maxUnpinnedStores: number
  readonly nowMs?: number | undefined
}): ReadonlyArray<string> =>
  syncPersistenceRuntime.runSync(evictUnpinnedSessionStoresEffect(opts))

export const AgentStoreManifestSchema = Schema.Struct({
  storeRoot: Schema.String,
  quotaBytes: Schema.Number,
  updatedAtMs: Schema.Number
})

/** Writes an agent store manifest atomically via Effect `FileSystem` + `Path` (#14524). */
export const writeAgentStoreManifestEffect = (
  storeRoot: string,
  manifest: typeof AgentStoreManifestSchema.Type
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const p = yield* Path.Path
    yield* writeJsonAtomicEffect(p.join(storeRoot, "manifest.json"), manifest)
  })

/** Reads an agent store manifest via Effect `FileSystem` + `Path` (#14524). */
export const readAgentStoreManifestEffect = (
  storeRoot: string
): Effect.Effect<
  Option.Option<typeof AgentStoreManifestSchema.Type>,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const p = yield* Path.Path
    return yield* readJsonFileEffect(p.join(storeRoot, "manifest.json"), AgentStoreManifestSchema)
  })
