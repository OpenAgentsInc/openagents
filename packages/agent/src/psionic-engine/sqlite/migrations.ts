/**
 * WAL-mode SQLite bootstrap, `0o600` file/sidecar permission hardening, per-path
 * `Semaphore` migration serialization, and `FTS5` schema setup for PsionicEngine.
 *
 * Adapted in part from `anomalyco/opencode` (`packages/core/src/database/database.ts`
 * and `packages/core/src/session/search-index.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import type * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"

export const SESSION_CATALOG_SCHEMA_VERSION = 2

export type SessionFtsLayout = "compact" | "contentful"

export interface AppliedCatalogSchemaInfo {
  readonly schemaVersion: number
  readonly ftsLayout: SessionFtsLayout
}

export interface NetworkFsProbeOptions {
  readonly platform?: NodeJS.Platform | undefined
  readonly procMountsText?: string | undefined
  readonly statfsMagic?: number | undefined
  readonly mountType?: string | undefined
}

export interface ApplySqlitePragmasOptions {
  readonly filename?: string | undefined
  readonly preferWal?: boolean | undefined
  readonly networkProbe?: NetworkFsProbeOptions | undefined
}

const NETWORK_FS_NAMES = new Set([
  "nfs",
  "nfs4",
  "cifs",
  "smb",
  "smb2",
  "smb3",
  "smbfs",
  "afs",
  "ncpfs",
  "9p",
  "lustre",
  "glusterfs",
  "ceph",
  "davfs",
  "webdav",
  "afpfs"
])

const NETWORK_FUSE_PREFIXES = [
  "fuse.sshfs",
  "fuse.rclone",
  "fuse.s3fs",
  "fuse.gcsfuse",
  "fuse.nfs",
  "fuse.smb",
  "fuse.cifs",
  "osxfuse",
  "macfuse"
]

// Linux statfs(2) f_type magic constants for network/distributed filesystems.
const LINUX_NETWORK_FS_MAGICS = new Set<number>([
  0x6969, // NFS_SUPER_MAGIC
  0x517b, // SMB_SUPER_MAGIC
  0xfe534d42, // SMB2_MAGIC_NUMBER
  0xff534d42, // CIFS_MAGIC_NUMBER
  0x65735546, // FUSE_SUPER_MAGIC
  0x01021997, // V9FS_MAGIC (9p)
  0x5346414f, // AFS_SUPER_MAGIC
  0x00c36400, // CEPH_SUPER_MAGIC
  0x0bd00bd0 // LL_SUPER_MAGIC (Lustre)
])

function isNetworkFsTypeName(rawType: string): boolean {
  const lower = rawType.trim().toLowerCase()
  if (lower.length === 0) return false
  if (NETWORK_FS_NAMES.has(lower)) return true
  return NETWORK_FUSE_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}.`))
}

function unescapeProcMountPath(escaped: string): string {
  return escaped
    .replaceAll("\\040", " ")
    .replaceAll("\\011", "\t")
    .replaceAll("\\012", "\n")
    .replaceAll("\\134", "\\")
}

function matchMountTypeFromProcMounts(resolvedPath: string, mountsText: string): string | undefined {
  let bestMountPoint = ""
  let bestFsType: string | undefined
  for (const line of mountsText.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue
    const parts = trimmed.split(/\s+/)
    if (parts.length < 3) continue
    const mountPoint = unescapeProcMountPath(parts[1]!)
    const fsType = parts[2]!
    const matches =
      mountPoint === "/"
        ? resolvedPath.startsWith("/")
        : resolvedPath === mountPoint || resolvedPath.startsWith(`${mountPoint}/`)
    if (matches && mountPoint.length >= bestMountPoint.length) {
      bestMountPoint = mountPoint
      bestFsType = fsType
    }
  }
  return bestFsType
}

function findNearestExistingDir(targetPath: string): string | undefined {
  let cur = path.dirname(targetPath)
  for (let depth = 0; depth < 64; depth += 1) {
    if (fs.existsSync(cur)) return cur
    const parent = path.dirname(cur)
    if (parent === cur) return undefined
    cur = parent
  }
  return undefined
}

let cachedDarwinLocalDevs: Set<number> | undefined
const darwinExternalDevNetworkCache = new Map<number, boolean>()

function getDarwinLocalApfsDevs(): Set<number> {
  if (cachedDarwinLocalDevs !== undefined) return cachedDarwinLocalDevs
  const devs = new Set<number>()
  for (const candidate of ["/", "/System/Volumes/Data", os.tmpdir()]) {
    try {
      devs.add(fs.statSync(candidate).dev)
    } catch {
      // Ignore unavailable mount points
    }
  }
  cachedDarwinLocalDevs = devs
  return devs
}

function probeDarwinMountIsNetwork(resolvedPath: string, dev: number): boolean {
  const cached = darwinExternalDevNetworkCache.get(dev)
  if (cached !== undefined) return cached
  let isNetwork = false
  try {
    const out = spawnSync("/sbin/mount", [], { encoding: "utf8", timeout: 1_500 })
    if (out.status === 0 && typeof out.stdout === "string") {
      let bestLen = -1
      for (const line of out.stdout.split("\n")) {
        const match = /\son\s+(.+?)\s+\(([^,)\s]+)/.exec(line)
        if (!match) continue
        const mountPoint = match[1]!
        const fsType = match[2]!
        const matches =
          mountPoint === "/"
            ? resolvedPath.startsWith("/")
            : resolvedPath === mountPoint || resolvedPath.startsWith(`${mountPoint}/`)
        if (matches && mountPoint.length >= bestLen) {
          bestLen = mountPoint.length
          isNetwork = isNetworkFsTypeName(fsType)
        }
      }
    }
  } catch {
    isNetwork = false
  }
  darwinExternalDevNetworkCache.set(dev, isNetwork)
  return isNetwork
}

/**
 * Probes whether `filename` resides on a network/distributed filesystem (NFS, SMB/CIFS,
 * FUSE sshfs/rclone/s3fs/gcsfuse, WebDAV, AFP, 9p) where SQLite `-wal`/`-shm` shared
 * memory locking is unsafe and `PRAGMA journal_mode = DELETE` must be used instead.
 */
export function isNetworkFilesystemPath(
  filename: string,
  probeOptions?: NetworkFsProbeOptions
): boolean {
  const trimmed = filename.trim()
  if (trimmed.length === 0 || trimmed === ":memory:") return false

  // Windows / SMB UNC network shares (`\\server\share\...` or `//server/share/...`, excluding `\\?\C:\`)
  if (/^(?:\\\\|\/\/)(?!\?[\\/])[^\\/]+[\\/]+[^\\/]+/.test(trimmed)) {
    return true
  }

  if (probeOptions?.mountType !== undefined) {
    return isNetworkFsTypeName(probeOptions.mountType)
  }

  const platform = probeOptions?.platform ?? process.platform
  const resolved = path.resolve(trimmed)

  if (probeOptions?.procMountsText !== undefined) {
    const matched = matchMountTypeFromProcMounts(resolved, probeOptions.procMountsText)
    if (matched !== undefined) {
      return isNetworkFsTypeName(matched)
    }
  }

  if (probeOptions?.statfsMagic !== undefined) {
    return LINUX_NETWORK_FS_MAGICS.has(probeOptions.statfsMagic >>> 0)
  }

  if (platform === "linux") {
    try {
      const mounts = fs.readFileSync("/proc/mounts", "utf8")
      const matched = matchMountTypeFromProcMounts(resolved, mounts)
      if (matched !== undefined && isNetworkFsTypeName(matched)) {
        return true
      }
    } catch {
      // Fall through to statfsSync magic check
    }
    const existingDir = findNearestExistingDir(resolved)
    if (existingDir !== undefined && typeof fs.statfsSync === "function") {
      try {
        const stfs = fs.statfsSync(existingDir)
        if (LINUX_NETWORK_FS_MAGICS.has(Number(stfs.type) >>> 0)) {
          return true
        }
      } catch {
        // Ignore statfs errors
      }
    }
    return false
  }

  if (platform === "darwin") {
    const existingDir = findNearestExistingDir(resolved)
    if (existingDir === undefined) return false
    try {
      const st = fs.statSync(existingDir)
      if (getDarwinLocalApfsDevs().has(st.dev)) {
        return false
      }
      return probeDarwinMountIsNetwork(resolved, st.dev)
    } catch {
      return false
    }
  }

  return false
}

const MigrationVersionRowSchema = Schema.Struct({
  version: Schema.Number
})

const SqliteMasterNameRowSchema = Schema.Struct({
  name: Schema.String,
  sql: Schema.NullOr(Schema.String)
})

const decodeVersionRow = Schema.decodeUnknownOption(MigrationVersionRowSchema)
const decodeMasterRow = Schema.decodeUnknownOption(SqliteMasterNameRowSchema)

const migrationLocks = new Map<string, Semaphore.Semaphore>()

export function migrationLockForPath(filename: string): Effect.Effect<Semaphore.Semaphore> {
  if (filename === ":memory:") {
    return Semaphore.make(1)
  }
  const normalized = path.resolve(filename)
  const existing = migrationLocks.get(normalized)
  if (existing !== undefined) {
    return Effect.succeed(existing)
  }
  const created = Semaphore.makeUnsafe(1)
  migrationLocks.set(normalized, created)
  return Effect.succeed(created)
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  )
}

/**
 * Synchronously pre-creates the SQLite database file with `0o600` permissions
 * before opening a connection and tightens existing `-wal` and `-shm` sidecars.
 */
export function restrictSqliteFilesToOwner(filename: string): void {
  if (filename === ":memory:" || process.platform === "win32") return
  const dir = path.dirname(filename)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  // Opening and closing an existing database can release another connection's POSIX locks,
  // so only pre-create when the file is absent.
  if (!fs.existsSync(filename)) {
    const fd = fs.openSync(filename, "a", 0o600)
    fs.closeSync(fd)
  }
  fs.chmodSync(filename, 0o600)
  for (const sidecar of [`${filename}-wal`, `${filename}-shm`]) {
    try {
      fs.chmodSync(sidecar, 0o600)
    } catch (error) {
      if (!isErrnoWithCode(error, "ENOENT")) {
        throw error
      }
    }
  }
}

const JournalModeRowSchema = Schema.Struct({
  journal_mode: Schema.String
})
const decodeJournalModeRow = Schema.decodeUnknownOption(JournalModeRowSchema)

export const applySqlitePragmas = Effect.fn("SessionCatalogMigrations.applySqlitePragmas")(
  function* (
    sql: SqlClient.SqlClient,
    options?: ApplySqlitePragmasOptions
  ): Effect.fn.Return<void, SqlError.SqlError> {
    yield* sql.unsafe("PRAGMA busy_timeout = 5000")
    yield* sql.unsafe("PRAGMA cache_size = -64000")
    yield* sql.unsafe("PRAGMA foreign_keys = ON")

    const filename = options?.filename
    const isMemory = filename === undefined || filename === ":memory:"
    const skipWal =
      options?.preferWal === false ||
      (!isMemory && isNetworkFilesystemPath(filename, options?.networkProbe))

    if (skipWal) {
      yield* sql.unsafe("PRAGMA journal_mode = DELETE")
    } else {
      const walOutcome = yield* sql`PRAGMA journal_mode = WAL`.pipe(
        Effect.map((rows) => {
          const decoded = rows.length > 0 ? decodeJournalModeRow(rows[0]) : Option.none()
          return Option.isSome(decoded) ? decoded.value.journal_mode.toLowerCase() : "wal"
        }),
        Effect.orElseSucceed(() => "fallback_delete")
      )
      if (
        walOutcome === "fallback_delete" ||
        (!isMemory && walOutcome !== "wal" && walOutcome !== "memory")
      ) {
        yield* sql.unsafe("PRAGMA journal_mode = DELETE")
      }
    }

    yield* sql.unsafe("PRAGMA synchronous = NORMAL")
  }
)

const FTS_COLUMNS = "title, tags, user_text, assistant_text, summary_text"
const FTS_TOKENIZER = "tokenize = 'porter unicode61 remove_diacritics 2', prefix = '2 3'"

function buildCreateFtsSql(tableName: string, layout: SessionFtsLayout): string {
  if (layout === "compact") {
    return `CREATE VIRTUAL TABLE IF NOT EXISTS ${tableName} USING fts5(${FTS_COLUMNS}, content = '', contentless_delete = 1, ${FTS_TOKENIZER})`
  }
  return `CREATE VIRTUAL TABLE IF NOT EXISTS ${tableName} USING fts5(${FTS_COLUMNS}, ${FTS_TOKENIZER})`
}

const probeCompactFtsSupport = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  return yield* Effect.gen(function* () {
    yield* sql.unsafe(
      `CREATE VIRTUAL TABLE _oa_fts_probe USING fts5(${FTS_COLUMNS}, content = '', contentless_delete = 1, ${FTS_TOKENIZER})`
    )
    yield* sql.unsafe("DROP TABLE _oa_fts_probe")
    return true
  }).pipe(Effect.orElseSucceed(() => false))
})

const createCatalogObjects = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  layout: SessionFtsLayout
) {
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY NOT NULL,
      file_path TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL,
      cwd TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      sort_ts_ms REAL NOT NULL,
      turns INTEGER NOT NULL DEFAULT 0,
      first_prompt TEXT NOT NULL DEFAULT '',
      session_name TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      total_tokens INTEGER NOT NULL DEFAULT 0,
      parent_session_id TEXT,
      is_subagent INTEGER NOT NULL DEFAULT 0,
      file_mtime_ms REAL NOT NULL DEFAULT 0,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      fts_indexed INTEGER NOT NULL DEFAULT 0
    )
  `)
  yield* sql.unsafe(
    "CREATE INDEX IF NOT EXISTS idx_sessions_sort ON sessions(is_subagent, sort_ts_ms DESC, file_name DESC)"
  )
  yield* sql.unsafe(
    "CREATE INDEX IF NOT EXISTS idx_sessions_cwd_sort ON sessions(is_subagent, cwd, sort_ts_ms DESC, file_name DESC)"
  )
  yield* sql.unsafe("CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_session_id)")

  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS session_fts_entries (
      rowid INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      source_key TEXT NOT NULL UNIQUE,
      turn_number INTEGER NOT NULL DEFAULT 0,
      entry_kind TEXT NOT NULL,
      preview TEXT NOT NULL DEFAULT ''
    )
  `)
  yield* sql.unsafe(
    "CREATE INDEX IF NOT EXISTS idx_session_fts_entries_session_turn ON session_fts_entries(session_id, turn_number)"
  )

  yield* sql.unsafe(buildCreateFtsSql("session_messages_fts", layout))

  yield* sql.unsafe(`
    CREATE TRIGGER IF NOT EXISTS trg_sessions_cleanup_fts
    BEFORE DELETE ON sessions
    BEGIN
      DELETE FROM session_messages_fts
       WHERE rowid IN (
         SELECT rowid FROM session_fts_entries WHERE session_id = OLD.session_id
       );
    END
  `)

  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS session_claims (
      session_id TEXT PRIMARY KEY NOT NULL,
      holder_id TEXT NOT NULL,
      pid INTEGER NOT NULL,
      claimed_at_ms INTEGER NOT NULL,
      heartbeat_at_ms INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'draining', 'released'))
    )
  `)
  yield* sql.unsafe(
    "CREATE INDEX IF NOT EXISTS idx_session_claims_status_hb ON session_claims(status, heartbeat_at_ms)"
  )
})

const createDaemonSessionHostV2Objects = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS daemon_sessions (
      session_id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      cwd TEXT NOT NULL,
      model TEXT NOT NULL,
      provider TEXT NOT NULL,
      base_url TEXT NOT NULL,
      permission_mode TEXT NOT NULL,
      reasoning_effort TEXT,
      status TEXT NOT NULL CHECK (status IN ('idle', 'running', 'waiting_approval', 'stopped', 'error')),
      turns INTEGER NOT NULL DEFAULT 0,
      respawn_count INTEGER NOT NULL DEFAULT 0,
      latest_seq INTEGER NOT NULL DEFAULT 0,
      total_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,
      transcript_path TEXT,
      driver_kind TEXT NOT NULL DEFAULT 'psionic',
      driver_meta_json TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)
  yield* sql.unsafe(
    "CREATE INDEX IF NOT EXISTS idx_daemon_sessions_cwd_updated ON daemon_sessions(cwd, updated_at DESC)"
  )

  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS daemon_session_events (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (session_id, seq)
    )
  `)

  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS daemon_pending_approvals (
      approval_id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      raw_args TEXT NOT NULL,
      reason TEXT,
      kind TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'settled', 'aborted')),
      decision_json TEXT,
      created_at TEXT NOT NULL,
      settled_at TEXT
    )
  `)
  yield* sql.unsafe(
    "CREATE INDEX IF NOT EXISTS idx_daemon_pending_approvals_session ON daemon_pending_approvals(session_id, status)"
  )

  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS daemon_command_receipts (
      session_id TEXT NOT NULL,
      client_message_id TEXT NOT NULL,
      turn_number INTEGER NOT NULL,
      start_seq INTEGER NOT NULL,
      accepted_at TEXT NOT NULL,
      PRIMARY KEY (session_id, client_message_id)
    )
  `)
})

const REQUIRED_V1_OBJECTS: ReadonlyArray<string> = [
  "sessions",
  "session_fts_entries",
  "session_messages_fts",
  "trg_sessions_cleanup_fts",
  "session_claims"
]

const REQUIRED_V2_OBJECTS: ReadonlyArray<string> = [
  "daemon_sessions",
  "daemon_session_events",
  "daemon_pending_approvals",
  "daemon_command_receipts"
]

const REQUIRED_OBJECTS: ReadonlyArray<string> = [...REQUIRED_V1_OBJECTS, ...REQUIRED_V2_OBJECTS]

export const applySessionCatalogMigrations = Effect.fn(
  "SessionCatalogMigrations.applySessionCatalogMigrations"
)(function* (
  sql: SqlClient.SqlClient,
  filename = ":memory:",
  pragmaOptions?: Omit<ApplySqlitePragmasOptions, "filename">
): Effect.fn.Return<AppliedCatalogSchemaInfo, SqlError.SqlError> {
  const semaphore = yield* migrationLockForPath(filename)
  return yield* semaphore.withPermit(
    Effect.gen(function* () {
      yield* applySqlitePragmas(sql, { ...pragmaOptions, filename })
      if (filename !== ":memory:") {
        yield* Effect.sync(() => restrictSqliteFilesToOwner(filename))
      }

      yield* sql.unsafe(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY NOT NULL,
          name TEXT NOT NULL,
          applied_at_ms INTEGER NOT NULL
        )
      `)

      const versionRows = yield* sql`SELECT version FROM schema_migrations ORDER BY version ASC`
      const appliedVersions = new Set<number>()
      let maxVersion = 0
      for (const raw of versionRows) {
        const decoded = decodeVersionRow(raw)
        if (Option.isSome(decoded)) {
          appliedVersions.add(decoded.value.version)
          if (decoded.value.version > maxVersion) {
            maxVersion = decoded.value.version
          }
        }
      }

      const masterRows = yield* sql`
        SELECT name, sql
        FROM sqlite_master
        WHERE type IN ('table', 'trigger')
          AND (name LIKE 'session%' OR name LIKE 'daemon_%' OR name = 'trg_sessions_cleanup_fts')
      `
      const presentNames = new Set<string>()
      let existingFtsSql: string | null = null
      for (const raw of masterRows) {
        const decoded = decodeMasterRow(raw)
        if (Option.isSome(decoded)) {
          presentNames.add(decoded.value.name)
          if (decoded.value.name === "session_messages_fts") {
            existingFtsSql = decoded.value.sql
          }
        }
      }

      // Leave newer schemas untouched when two versions share a catalog file.
      if (
        maxVersion > SESSION_CATALOG_SCHEMA_VERSION &&
        REQUIRED_OBJECTS.every((obj) => presentNames.has(obj))
      ) {
        const detectedLayout: SessionFtsLayout =
          existingFtsSql !== null && existingFtsSql.includes("contentless_delete")
            ? "compact"
            : "contentful"
        return {
          schemaVersion: maxVersion,
          ftsLayout: detectedLayout
        }
      }

      const needsV1 =
        !appliedVersions.has(1) || !REQUIRED_V1_OBJECTS.every((obj) => presentNames.has(obj))
      const needsV2 =
        !appliedVersions.has(2) || !REQUIRED_V2_OBJECTS.every((obj) => presentNames.has(obj))

      if (needsV1 || needsV2) {
        const layout = yield* sql.withTransaction(
          Effect.gen(function* () {
            const supportsCompact =
              existingFtsSql !== null
                ? existingFtsSql.includes("contentless_delete")
                : yield* probeCompactFtsSupport(sql)
            const chosenLayout: SessionFtsLayout = supportsCompact ? "compact" : "contentful"
            const nowMs = Date.now()
            if (needsV1) {
              yield* createCatalogObjects(sql, chosenLayout)
              if (!appliedVersions.has(1)) {
                yield* sql`
                  INSERT OR IGNORE INTO schema_migrations (version, name, applied_at_ms)
                  VALUES (1, '0001_session_catalog_v1', ${nowMs})
                `
              }
            }
            if (needsV2) {
              yield* createDaemonSessionHostV2Objects(sql)
              if (!appliedVersions.has(2)) {
                yield* sql`
                  INSERT OR IGNORE INTO schema_migrations (version, name, applied_at_ms)
                  VALUES (2, '0002_daemon_session_host_v2', ${nowMs})
                `
              }
            }
            return chosenLayout
          })
        )
        if (filename !== ":memory:") {
          yield* Effect.sync(() => restrictSqliteFilesToOwner(filename))
        }
        return {
          schemaVersion: Math.max(SESSION_CATALOG_SCHEMA_VERSION, maxVersion),
          ftsLayout: layout
        }
      }

      const layout: SessionFtsLayout =
        existingFtsSql !== null && existingFtsSql.includes("contentless_delete")
          ? "compact"
          : "contentful"

      return {
        schemaVersion: Math.max(SESSION_CATALOG_SCHEMA_VERSION, maxVersion),
        ftsLayout: layout
      }
    })
  )
})
