/**
 * WAL-mode SQLite bootstrap, `0o600` file/sidecar permission hardening, per-path
 * `Semaphore` migration serialization, and `FTS5` schema setup for PsionicEngine.
 *
 * Adapted in part from `anomalyco/opencode` (`packages/core/src/database/database.ts`
 * and `packages/core/src/session/search-index.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import type * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"

export const SESSION_CATALOG_SCHEMA_VERSION = 1

export type SessionFtsLayout = "compact" | "contentful"

export interface AppliedCatalogSchemaInfo {
  readonly schemaVersion: number
  readonly ftsLayout: SessionFtsLayout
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

export const applySqlitePragmas = Effect.fn("SessionCatalogMigrations.applySqlitePragmas")(
  function* (sql: SqlClient.SqlClient): Effect.fn.Return<void, SqlError.SqlError> {
    yield* sql.unsafe("PRAGMA journal_mode = WAL")
    yield* sql.unsafe("PRAGMA synchronous = NORMAL")
    yield* sql.unsafe("PRAGMA busy_timeout = 5000")
    yield* sql.unsafe("PRAGMA cache_size = -64000")
    yield* sql.unsafe("PRAGMA foreign_keys = ON")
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

const REQUIRED_OBJECTS: ReadonlyArray<string> = [
  "sessions",
  "session_fts_entries",
  "session_messages_fts",
  "trg_sessions_cleanup_fts",
  "session_claims"
]

export const applySessionCatalogMigrations = Effect.fn(
  "SessionCatalogMigrations.applySessionCatalogMigrations"
)(function* (
  sql: SqlClient.SqlClient,
  filename = ":memory:"
): Effect.fn.Return<AppliedCatalogSchemaInfo, SqlError.SqlError> {
  const semaphore = yield* migrationLockForPath(filename)
  return yield* semaphore.withPermit(
    Effect.gen(function* () {
      yield* applySqlitePragmas(sql)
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
          AND (name LIKE 'session%' OR name = 'trg_sessions_cleanup_fts')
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

      const missingAnyObject = !REQUIRED_OBJECTS.every((obj) => presentNames.has(obj))
      if (!appliedVersions.has(1) || missingAnyObject) {
        const layout = yield* sql.withTransaction(
          Effect.gen(function* () {
            const supportsCompact =
              existingFtsSql !== null
                ? existingFtsSql.includes("contentless_delete")
                : yield* probeCompactFtsSupport(sql)
            const chosenLayout: SessionFtsLayout = supportsCompact ? "compact" : "contentful"
            yield* createCatalogObjects(sql, chosenLayout)
            if (!appliedVersions.has(1)) {
              const nowMs = Date.now()
              yield* sql`
                INSERT OR IGNORE INTO schema_migrations (version, name, applied_at_ms)
                VALUES (1, '0001_session_catalog_v1', ${nowMs})
              `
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
