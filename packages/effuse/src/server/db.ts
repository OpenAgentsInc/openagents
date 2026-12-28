/**
 * Unified Effect v4 `Db` Service & Connection Pool (`@openagentsinc/effuse/server/db`).
 *
 * Drivers:
 *   - `sqlite` (`node:sqlite` `DatabaseSync` — enforces `BEGIN IMMEDIATE` on writable transactions)
 *   - `postgres` (`PgWireClient` — SCRAM-SHA-256 + Extended Query + `pgvector`)
 *   - `mysql` (`MySqlWireClient` — `caching_sha2_password` RSA OAEP + `ANSI_QUOTES`)
 *
 * Core Invariants:
 *   - `IDLE_PING_THRESHOLD_MS = 1_000`: idle connections older than threshold execute a lightweight ping on checkout.
 *   - `1x` automatic lost-connection retry on top-level statements, **strictly skipped** inside active
 *     transactions (`inTransaction === true`) and open streaming cursors (`openCursorCount > 0`).
 *   - Short-lived IAM `passwordProvider` invoked on every fresh socket dial.
 *   - Read/write replica routing (`readUrls` vs `writeUrl`), sticky writer after mutations, and unconditional
 *     writer pinning for `fresh`, `refresh`, row locks, and `belongsToMany` pivot writes.
 *   - `db.observeTransaction(observer)` delivering `"committed" | "rolled_back" | "unknown"`.
 */
import * as fs from "node:fs"
import * as path from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { Clock, Context, Duration, Effect, Exit, Layer, Option, Schema, Scope, Semaphore } from "effect"
import { CurrentTransactionBuffer, type TransactionCommitBuffer } from "./events.js"
import { MySqlWireClient, MySqlWireError } from "./drivers/mysqlWire.js"
import { PgWireClient, PgWireError } from "./drivers/pgWire.js"

export const IDLE_PING_THRESHOLD_MS = 1_000 as const
export const DEFAULT_POOL_ACQUIRE_TIMEOUT_MS = 15_000 as const

export type SqlDialect = "sqlite" | "postgres" | "mysql"

export type DbIsolationLevel = "read_committed" | "repeatable_read" | "serializable"

export type DbTransactionOutcome = "committed" | "rolled_back" | "unknown"

export type TransactionObserver = (
  outcome: DbTransactionOutcome
) => Effect.Effect<void> | void

export interface DbTransactionOptions {
  readonly readOnly?: boolean | undefined
  readonly isolationLevel?: DbIsolationLevel | undefined
  readonly maxConflictRetries?: number | undefined
  readonly retryInitialDelayMs?: number | undefined
  readonly retryMaxDelayMs?: number | undefined
}

export class DbError extends Schema.TaggedError<DbError>()(
  "DbError",
  {
    code: Schema.Literals([
      "connect_failed",
      "query_error",
      "connection_lost",
      "transaction_error",
      "invalid_config",
      "pool_exhausted"
    ]),
    dialect: Schema.Literals(["sqlite", "postgres", "mysql"]),
    sqlState: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface DbConfig {
  readonly dialect?: SqlDialect | undefined
  readonly writeUrl: string
  readonly readUrls?: ReadonlyArray<string> | undefined
  readonly stickyWriterMs?: number | undefined
  readonly idlePingThresholdMs?: number | undefined
  readonly maxConnections?: number | undefined
  readonly acquireTimeoutMs?: number | undefined
  readonly walMode?: boolean | undefined
  readonly busyTimeoutMs?: number | undefined
  readonly passwordProvider?:
    | (() => Effect.Effect<string, DbError> | Promise<string> | string)
    | undefined
}

export interface DbQueryOptions {
  readonly role?: "write" | "read" | undefined
}

export interface DbExecResult {
  readonly rowCount: number
  readonly insertId?: number | undefined
}

export interface DbRoutingStats {
  readonly writerQueries: number
  readonly readerQueries: number
  readonly idlePings: number
  readonly lostConnectionRetries: number
  readonly conflictRetries: number
  readonly passwordProviderCalls: number
  readonly sqliteBeginImmediateCount: number
}

export interface DbCursor<Row = Record<string, unknown>> {
  readonly nextBatch: (batchSize?: number | undefined) => Effect.Effect<ReadonlyArray<Row>, DbError>
  readonly close: () => Effect.Effect<void>
}

export interface DbApi {
  readonly dialect: SqlDialect
  readonly query: <Row = Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<unknown> | undefined,
    options?: DbQueryOptions | undefined
  ) => Effect.Effect<ReadonlyArray<Row>, DbError>
  readonly exec: (
    sql: string,
    params?: ReadonlyArray<unknown> | undefined,
    options?: DbQueryOptions | undefined
  ) => Effect.Effect<DbExecResult, DbError>
  readonly transaction: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    options?: DbTransactionOptions | undefined
  ) => Effect.Effect<A, E | DbError, R>
  readonly observeTransaction: (observer: TransactionObserver) => Effect.Effect<void>
  readonly withWriter: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly withCursor: <Row = Record<string, unknown>, A = unknown, E = never, R = never>(
    sql: string,
    params: ReadonlyArray<unknown>,
    use: (cursor: DbCursor<Row>) => Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | DbError, R>
  readonly quoteIdent: (identifier: string) => string
  readonly markStickyWriter: () => Effect.Effect<void>
  readonly stats: () => DbRoutingStats
  readonly inspectPool: () => {
    readonly activeWriters: number
    readonly activeReaders: number
    readonly idleWriters: number
    readonly idleReaders: number
    readonly maxConnections: number
    readonly writerBackendPids: ReadonlyArray<number>
  }
  readonly failNextCommitWithUnknownOnceForTest: () => void
  readonly severNextQueryOnceForTest: () => void
}

export class Db extends Context.Service<Db, DbApi>()(
  "@openagentsinc/effuse/server/Db"
) {}

interface RawCursorHandle<Row = Record<string, unknown>> {
  readonly nextBatch: (batchSize: number) => ReadonlyArray<Row>
  readonly close: () => void
}

interface RawDriverConnection {
  readonly dialect: SqlDialect
  readonly role: "write" | "read"
  lastUsedAtMs: number
  healthy: boolean
  readonly backendPid: number
  releasePermit?: (() => Effect.Effect<void>) | undefined
  query: <Row = Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>
  ) => Effect.Effect<ReadonlyArray<Row>, DbError>
  exec: (sql: string, params: ReadonlyArray<unknown>) => Effect.Effect<DbExecResult, DbError>
  iterate?:
    | (<Row = Record<string, unknown>>(
        sql: string,
        params: ReadonlyArray<unknown>
      ) => Effect.Effect<RawCursorHandle<Row>, DbError>)
    | undefined
  ping: () => Effect.Effect<void, DbError>
  close: () => Effect.Effect<void>
}

interface ActiveTxContext {
  readonly conn: RawDriverConnection
  readonly depth: number
  readonly observers: Array<TransactionObserver>
  openCursors: number
}

const CurrentTxContextRef = Context.Reference<ActiveTxContext | null>(
  "@openagentsinc/effuse/server/Db/CurrentTxContext",
  { defaultValue: () => null }
)

const ForceWriterScopeRef = Context.Reference<boolean>(
  "@openagentsinc/effuse/server/Db/ForceWriterScope",
  { defaultValue: () => false }
)

const OpenCursorDepthRef = Context.Reference<number>(
  "@openagentsinc/effuse/server/Db/OpenCursorDepth",
  { defaultValue: () => 0 }
)

export function inferDialectFromUrl(url: string): SqlDialect {
  const trimmed = url.trim().toLowerCase()
  if (trimmed.startsWith("postgres://") || trimmed.startsWith("postgresql://")) {
    return "postgres"
  }
  if (trimmed.startsWith("mysql://") || trimmed.startsWith("mysqls://") || trimmed.startsWith("mariadb://")) {
    return "mysql"
  }
  return "sqlite"
}

export function normalizeSqlPlaceholders(
  sql: string,
  params: ReadonlyArray<unknown>,
  dialect: SqlDialect
): { readonly sql: string; readonly params: ReadonlyArray<unknown> } {
  if (params.length === 0) {
    return { sql, params }
  }

  let out = ""
  const outParams: Array<unknown> = []
  let positionalIdx = 0
  let usedDollar = false
  let usedQuestion = false
  let i = 0

  while (i < sql.length) {
    const ch = sql[i]!

    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch
      out += ch
      i += 1
      while (i < sql.length) {
        const c = sql[i]!
        out += c
        i += 1
        if (c === "\\" && quote === "'" && dialect === "mysql" && i < sql.length) {
          out += sql[i]!
          i += 1
          continue
        }
        if (c === quote) {
          if (i < sql.length && sql[i] === quote) {
            out += sql[i]!
            i += 1
            continue
          }
          break
        }
      }
      continue
    }

    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i)
      if (nl === -1) {
        out += sql.slice(i)
        break
      }
      out += sql.slice(i, nl + 1)
      i = nl + 1
      continue
    }

    if (ch === "/" && sql[i + 1] === "*") {
      const close = sql.indexOf("*/", i + 2)
      if (close === -1) {
        out += sql.slice(i)
        break
      }
      out += sql.slice(i, close + 2)
      i = close + 2
      continue
    }

    if (ch === "?") {
      usedQuestion = true
      const val = params[positionalIdx]
      positionalIdx += 1
      if (dialect === "postgres") {
        outParams.push(val)
        out += `$${outParams.length}`
      } else {
        outParams.push(val)
        out += "?"
      }
      i += 1
      continue
    }

    if (ch === "$" && i + 1 < sql.length && sql[i + 1]! >= "1" && sql[i + 1]! <= "9") {
      let j = i + 1
      while (j < sql.length && sql[j]! >= "0" && sql[j]! <= "9") {
        j += 1
      }
      const num1Based = Number(sql.slice(i + 1, j))
      usedDollar = true
      if (dialect === "postgres") {
        out += `$${num1Based}`
      } else {
        outParams.push(params[num1Based - 1])
        out += "?"
      }
      i = j
      continue
    }

    out += ch
    i += 1
  }

  if (dialect === "postgres" && usedDollar && !usedQuestion) {
    return { sql: out, params }
  }
  if (!usedDollar && !usedQuestion) {
    return { sql, params }
  }
  return { sql: out, params: outParams }
}

function coerceSqliteParam(val: unknown): SQLInputValue {
  if (val === null || val === undefined) return null
  if (typeof val === "boolean") return val ? 1 : 0
  if (typeof val === "number" || typeof val === "bigint" || typeof val === "string") {
    return val
  }
  if (val instanceof Date) {
    return val.toISOString()
  }
  if (val instanceof Float32Array) {
    return JSON.stringify(Array.from(val))
  }
  if (val instanceof Uint8Array) {
    return val
  }
  return JSON.stringify(val)
}

function parseSqliteFilePath(url: string): string {
  const trimmed = url.trim()
  if (
    trimmed === ":memory:" ||
    trimmed === "sqlite::memory:" ||
    trimmed === "sqlite://:memory:"
  ) {
    return ":memory:"
  }
  if (trimmed.startsWith("sqlite://")) {
    return trimmed.slice("sqlite://".length)
  }
  if (trimmed.startsWith("sqlite:")) {
    return trimmed.slice("sqlite:".length)
  }
  return trimmed
}

function isReadOnlySelectSql(sql: string): boolean {
  const trimmed = sql.trimStart()
  if (!/^(?:SELECT|WITH)\b/i.test(trimmed)) {
    return false
  }
  if (/\b(?:INSERT|UPDATE|DELETE|MERGE|REPLACE|CREATE|ALTER|DROP|TRUNCATE)\b/i.test(trimmed)) {
    return false
  }
  if (/\bFOR\s+(?:UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b/i.test(trimmed)) {
    return false
  }
  return true
}

function isMutatingSql(sql: string): boolean {
  return /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|UPSERT|CREATE|ALTER|DROP|TRUNCATE)\b/i.test(sql)
}

function resolvePassword(
  provider: DbConfig["passwordProvider"],
  dialect: SqlDialect,
  onCall: () => void
): Effect.Effect<string | undefined, DbError> {
  if (!provider) return Effect.succeed(undefined)
  return Effect.gen(function* () {
    onCall()
    const out = provider()
    if (Effect.isEffect(out)) {
      return yield* out
    }
    if (out instanceof Promise) {
      return yield* Effect.tryPromise({
        try: () => out,
        catch: (cause) =>
          new DbError({
            code: "connect_failed",
            dialect,
            message: `IAM passwordProvider failed: ${String(cause)}`,
            cause
          })
      })
    }
    return out
  })
}

function createSqliteDriverConnection(
  url: string,
  role: "write" | "read",
  config: DbConfig,
  nowMs: number
): Effect.Effect<RawDriverConnection, DbError> {
  return Effect.try({
    try: () => {
      const filePath = parseSqliteFilePath(url)
      if (filePath !== ":memory:") {
        fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true })
      }
      const sqlite = new DatabaseSync(filePath)
      sqlite.exec("PRAGMA foreign_keys = ON;")
      const busyMs = config.busyTimeoutMs ?? 5_000
      sqlite.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyMs))};`)
      if (filePath !== ":memory:" && config.walMode !== false) {
        sqlite.exec("PRAGMA journal_mode = WAL;")
      }

      const conn: RawDriverConnection = {
        dialect: "sqlite",
        role,
        lastUsedAtMs: nowMs,
        healthy: true,
        backendPid: 0,
        query: <Row = Record<string, unknown>>(sql: string, params: ReadonlyArray<unknown>) =>
          Effect.try({
            try: () => {
              const norm = normalizeSqlPlaceholders(sql, params, "sqlite")
              const stmt = sqlite.prepare(norm.sql)
              const bound = norm.params.map(coerceSqliteParam)
              return stmt.all(...bound) as unknown as ReadonlyArray<Row>
            },
            catch: (cause) =>
              new DbError({
                code: "query_error",
                dialect: "sqlite",
                message: `SQLite query failed: ${cause instanceof Error ? cause.message : String(cause)}`,
                cause
              })
          }),
        exec: (sql: string, params: ReadonlyArray<unknown>) =>
          Effect.try({
            try: () => {
              if (params.length === 0 && sql.includes(";") && sql.trim().indexOf(";") < sql.trim().length - 1) {
                sqlite.exec(sql)
                return { rowCount: 0 }
              }
              const norm = normalizeSqlPlaceholders(sql, params, "sqlite")
              const stmt = sqlite.prepare(norm.sql)
              const bound = norm.params.map(coerceSqliteParam)
              const res = stmt.run(...bound)
              return {
                rowCount: Number(res.changes ?? 0),
                ...(res.lastInsertRowid !== undefined
                  ? { insertId: Number(res.lastInsertRowid) }
                  : {})
              }
            },
            catch: (cause) =>
              new DbError({
                code: "query_error",
                dialect: "sqlite",
                message: `SQLite exec failed: ${cause instanceof Error ? cause.message : String(cause)}`,
                cause
              })
          }),
        iterate: <Row = Record<string, unknown>>(sql: string, params: ReadonlyArray<unknown>) =>
          Effect.try({
            try: () => {
              const norm = normalizeSqlPlaceholders(sql, params, "sqlite")
              const stmt = sqlite.prepare(norm.sql)
              const bound = norm.params.map(coerceSqliteParam)
              const iter = stmt.iterate(...bound) as Iterator<Row> & { return?: () => unknown }
              let done = false
              return {
                nextBatch: (batchSize: number) => {
                  if (done) return []
                  const limit = Math.max(1, Math.trunc(batchSize))
                  const chunk: Array<Row> = []
                  for (let i = 0; i < limit; i++) {
                    const step = iter.next()
                    if (step.done) {
                      done = true
                      break
                    }
                    chunk.push({ ...(step.value as Record<string, unknown>) } as Row)
                  }
                  return chunk
                },
                close: () => {
                  if (!done) {
                    done = true
                    try {
                      iter.return?.()
                    } catch {
                      // ignore statement reset error on close
                    }
                  }
                }
              } satisfies RawCursorHandle<Row>
            },
            catch: (cause) =>
              new DbError({
                code: "query_error",
                dialect: "sqlite",
                message: `SQLite cursor iterate failed: ${cause instanceof Error ? cause.message : String(cause)}`,
                cause
              })
          }),
        ping: () =>
          Effect.try({
            try: () => {
              if (!conn.healthy) {
                throw new Error("SQLite connection marked unhealthy")
              }
              sqlite.prepare("SELECT 1 AS ok").get()
            },
            catch: (cause) =>
              new DbError({
                code: "connection_lost",
                dialect: "sqlite",
                message: `SQLite ping failed: ${String(cause)}`,
                cause
              })
          }),
        close: () =>
          Effect.sync(() => {
            conn.healthy = false
            try {
              sqlite.close()
            } catch {
              // ignore already closed
            }
          })
      }
      return conn
    },
    catch: (cause) =>
      new DbError({
        code: "connect_failed",
        dialect: "sqlite",
        message: `Failed opening SQLite database (${url}): ${String(cause)}`,
        cause
      })
  })
}

function mapPgError(err: PgWireError): DbError {
  return new DbError({
    code:
      err.code === "connection_lost" || err.code === "timeout"
        ? "connection_lost"
        : err.code === "connect_failed" || err.code === "auth_failed"
          ? "connect_failed"
          : "query_error",
    dialect: "postgres",
    ...(err.sqlState !== undefined ? { sqlState: err.sqlState } : {}),
    message: err.message,
    cause: err
  })
}

function mapMySqlError(err: MySqlWireError): DbError {
  return new DbError({
    code:
      err.code === "connection_lost" || err.code === "timeout"
        ? "connection_lost"
        : err.code === "connect_failed" || err.code === "auth_failed"
          ? "connect_failed"
          : "query_error",
    dialect: "mysql",
    ...(err.sqlState !== undefined ? { sqlState: err.sqlState } : {}),
    message: err.message,
    cause: err
  })
}

function createPgDriverConnection(
  url: string,
  role: "write" | "read",
  passwordOverride: string | undefined,
  nowMs: number
): Effect.Effect<RawDriverConnection, DbError> {
  return Effect.gen(function* () {
    const client = yield* PgWireClient.connect({
      url,
      ...(passwordOverride !== undefined ? { password: passwordOverride } : {})
    }).pipe(Effect.mapError(mapPgError))

    const conn: RawDriverConnection = {
      dialect: "postgres",
      role,
      lastUsedAtMs: nowMs,
      healthy: true,
      backendPid: client.backendPid,
      query: <Row = Record<string, unknown>>(sql: string, params: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          const norm = normalizeSqlPlaceholders(sql, params, "postgres")
          const res = yield* client.query<Row>(norm.sql, norm.params).pipe(
            Effect.mapError((e) => {
              const mapped = mapPgError(e)
              if (mapped.code === "connection_lost") conn.healthy = false
              return mapped
            })
          )
          return res.rows
        }),
      exec: (sql: string, params: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          const norm = normalizeSqlPlaceholders(sql, params, "postgres")
          const res = yield* client.query(norm.sql, norm.params).pipe(
            Effect.mapError((e) => {
              const mapped = mapPgError(e)
              if (mapped.code === "connection_lost") conn.healthy = false
              return mapped
            })
          )
          return { rowCount: res.rowCount }
        }),
      ping: () =>
        client.ping().pipe(
          Effect.mapError((e) => {
            conn.healthy = false
            return mapPgError(e)
          })
        ),
      close: () => {
        conn.healthy = false
        return client.close()
      }
    }
    return conn
  })
}

function createMySqlDriverConnection(
  url: string,
  role: "write" | "read",
  passwordOverride: string | undefined,
  nowMs: number
): Effect.Effect<RawDriverConnection, DbError> {
  return Effect.gen(function* () {
    const client = yield* MySqlWireClient.connect({
      url,
      ...(passwordOverride !== undefined ? { password: passwordOverride } : {})
    }).pipe(Effect.mapError(mapMySqlError))

    const conn: RawDriverConnection = {
      dialect: "mysql",
      role,
      lastUsedAtMs: nowMs,
      healthy: true,
      backendPid: client.threadId,
      query: <Row = Record<string, unknown>>(sql: string, params: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          const norm = normalizeSqlPlaceholders(sql, params, "mysql")
          const res = yield* client.query<Row>(norm.sql, norm.params).pipe(
            Effect.mapError((e) => {
              const mapped = mapMySqlError(e)
              if (mapped.code === "connection_lost") conn.healthy = false
              return mapped
            })
          )
          return res.rows
        }),
      exec: (sql: string, params: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          const norm = normalizeSqlPlaceholders(sql, params, "mysql")
          const res = yield* client.query(norm.sql, norm.params).pipe(
            Effect.mapError((e) => {
              const mapped = mapMySqlError(e)
              if (mapped.code === "connection_lost") conn.healthy = false
              return mapped
            })
          )
          return {
            rowCount: res.affectedRows,
            ...(res.insertId > 0 ? { insertId: res.insertId } : {})
          }
        }),
      ping: () =>
        client.ping().pipe(
          Effect.mapError((e) => {
            conn.healthy = false
            return mapMySqlError(e)
          })
        ),
      close: () => {
        conn.healthy = false
        return client.close()
      }
    }
    return conn
  })
}

export function quoteIdentifierForDialect(dialect: SqlDialect, identifier: string): string {
  if (dialect === "mysql") {
    return `\`${identifier.replace(/`/g, "``")}\``
  }
  return `"${identifier.replace(/"/g, '""')}"`
}

const RETRYABLE_CONFLICT_SQLSTATES = new Set(["40001", "40P01"])

function isRetryableConflictError(err: unknown): boolean {
  return (
    err instanceof DbError &&
    err.sqlState !== undefined &&
    RETRYABLE_CONFLICT_SQLSTATES.has(err.sqlState)
  )
}

function buildBeginTransactionSql(
  dialect: SqlDialect,
  options: DbTransactionOptions | undefined
): { readonly preSql?: string | undefined; readonly beginSql: string } {
  if (dialect === "sqlite") {
    return {
      beginSql: options?.readOnly ? "BEGIN DEFERRED" : "BEGIN IMMEDIATE"
    }
  }

  const isoClause =
    options?.isolationLevel === "serializable"
      ? "ISOLATION LEVEL SERIALIZABLE"
      : options?.isolationLevel === "repeatable_read"
        ? "ISOLATION LEVEL REPEATABLE READ"
        : options?.isolationLevel === "read_committed"
          ? "ISOLATION LEVEL READ COMMITTED"
          : ""

  if (dialect === "postgres") {
    const parts = ["BEGIN"]
    if (isoClause.length > 0) parts.push(isoClause)
    if (options?.readOnly) parts.push("READ ONLY")
    return { beginSql: parts.join(" ") }
  }

  return {
    ...(isoClause.length > 0 ? { preSql: `SET TRANSACTION ${isoClause}` } : {}),
    beginSql: options?.readOnly ? "START TRANSACTION READ ONLY" : "BEGIN"
  }
}

export function makeDbService(
  config: DbConfig
): Effect.Effect<{ readonly api: DbApi; readonly closeAll: Effect.Effect<void> }> {
  return Effect.sync(() => {
    const dialect: SqlDialect = config.dialect ?? inferDialectFromUrl(config.writeUrl)
    const idlePingThresholdMs = config.idlePingThresholdMs ?? IDLE_PING_THRESHOLD_MS
    const stickyWriterMs = config.stickyWriterMs ?? 5_000
    const maxPool = Math.max(1, Math.trunc(config.maxConnections ?? 10))
    const acquireTimeoutMs = Math.max(
      1,
      Math.trunc(config.acquireTimeoutMs ?? DEFAULT_POOL_ACQUIRE_TIMEOUT_MS)
    )
    const readUrls = config.readUrls ?? []
    const isSqliteMemory =
      dialect === "sqlite" && parseSqliteFilePath(config.writeUrl) === ":memory:"

    const writerSemaphore = Semaphore.makeUnsafe(maxPool)
    const readerSemaphore = Semaphore.makeUnsafe(maxPool)
    const sqliteMemoryTxSemaphore = Semaphore.makeUnsafe(1)

    const idleWriters: Array<RawDriverConnection> = []
    const idleReaders: Array<RawDriverConnection> = []
    const allKnownConnections = new Set<RawDriverConnection>()
    let activeWriterCount = 0
    let activeReaderCount = 0
    let readerRoundRobinIdx = 0
    let lastWriteAtMs: number | null = null
    let savepointSeq = 0
    let cursorSeq = 0

    let writerQueries = 0
    let readerQueries = 0
    let idlePings = 0
    let lostConnectionRetries = 0
    let conflictRetries = 0
    let passwordProviderCalls = 0
    let sqliteBeginImmediateCount = 0
    let failNextCommitUnknownOnce = false
    let severNextQueryOnce = false

    let sharedSqliteMemoryConn: RawDriverConnection | null = null
    const sqliteMemoryPermitQueue: Array<() => Effect.Effect<void>> = []

    const acquirePermitWithTimeout = (
      sem: Semaphore.Semaphore,
      label: string
    ): Effect.Effect<() => Effect.Effect<void>, DbError> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const fast = yield* sem.takeIfAvailable(1)
          if (fast) {
            let released = false
            return () => {
              if (released) return Effect.void
              released = true
              return Effect.asVoid(sem.release(1))
            }
          }

          const permitScope = yield* Scope.make()
          const waitExit = yield* Effect.exit(
            restore(
              Effect.timeoutOption(
                Scope.provide(sem.takeScoped(1), permitScope),
                Duration.millis(acquireTimeoutMs)
              )
            )
          )

          if (Exit.isFailure(waitExit)) {
            yield* Scope.close(permitScope, Exit.void)
            return yield* Effect.failCause(waitExit.cause)
          }

          if (Option.isNone(waitExit.value)) {
            yield* Scope.close(permitScope, Exit.void)
            return yield* new DbError({
              code: "pool_exhausted",
              dialect,
              message: `Database ${label} pool exhausted (maxConnections=${maxPool}, acquireTimeoutMs=${acquireTimeoutMs}ms).`
            })
          }

          let released = false
          return () => {
            if (released) return Effect.void
            released = true
            return Scope.close(permitScope, Exit.void)
          }
        })
      )

    const dialConnection = (
      url: string,
      role: "write" | "read",
      nowMs: number
    ): Effect.Effect<RawDriverConnection, DbError> =>
      Effect.gen(function* () {
        const pwd = yield* resolvePassword(config.passwordProvider, dialect, () => {
          passwordProviderCalls += 1
        })
        let conn: RawDriverConnection
        if (dialect === "sqlite") {
          conn = yield* createSqliteDriverConnection(url, role, config, nowMs)
        } else if (dialect === "postgres") {
          conn = yield* createPgDriverConnection(url, role, pwd, nowMs)
        } else {
          conn = yield* createMySqlDriverConnection(url, role, pwd, nowMs)
        }
        allKnownConnections.add(conn)
        return conn
      })

    const checkoutConnection = (
      role: "write" | "read"
    ): Effect.Effect<RawDriverConnection, DbError> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const targetRole: "write" | "read" =
            role === "read" && readUrls.length > 0 ? "read" : "write"
          const targetSem = targetRole === "read" ? readerSemaphore : writerSemaphore
          const releasePermit = yield* restore(acquirePermitWithTimeout(targetSem, targetRole))

          const acquireConnExit = yield* Effect.exit(
            restore(
              Effect.gen(function* () {
                const nowMs = yield* Clock.currentTimeMillis
                if (isSqliteMemory && targetRole === "write") {
                  if (!sharedSqliteMemoryConn || !sharedSqliteMemoryConn.healthy) {
                    sharedSqliteMemoryConn = yield* dialConnection(config.writeUrl, "write", nowMs)
                  } else if (nowMs - sharedSqliteMemoryConn.lastUsedAtMs >= idlePingThresholdMs) {
                    idlePings += 1
                    const pingExit = yield* Effect.exit(sharedSqliteMemoryConn.ping())
                    if (Exit.isFailure(pingExit)) {
                      yield* sharedSqliteMemoryConn.close()
                      allKnownConnections.delete(sharedSqliteMemoryConn)
                      sharedSqliteMemoryConn = yield* dialConnection(config.writeUrl, "write", nowMs)
                    }
                  }
                  sharedSqliteMemoryConn.lastUsedAtMs = nowMs
                  return sharedSqliteMemoryConn
                }

                const pool = targetRole === "read" ? idleReaders : idleWriters
                while (pool.length > 0) {
                  const candidate = pool.pop()!
                  if (!candidate.healthy) {
                    allKnownConnections.delete(candidate)
                    yield* candidate.close()
                    continue
                  }
                  if (nowMs - candidate.lastUsedAtMs >= idlePingThresholdMs) {
                    idlePings += 1
                    const pingExit = yield* Effect.exit(candidate.ping())
                    if (Exit.isFailure(pingExit)) {
                      allKnownConnections.delete(candidate)
                      yield* candidate.close()
                      continue
                    }
                  }
                  candidate.lastUsedAtMs = nowMs
                  return candidate
                }

                const targetUrl =
                  targetRole === "read"
                    ? readUrls[readerRoundRobinIdx++ % readUrls.length]!
                    : config.writeUrl
                return yield* dialConnection(targetUrl, targetRole, nowMs)
              })
            )
          )

          if (Exit.isFailure(acquireConnExit)) {
            yield* releasePermit()
            return yield* Effect.failCause(acquireConnExit.cause)
          }

          const conn = acquireConnExit.value
          if (targetRole === "write") {
            activeWriterCount += 1
          } else {
            activeReaderCount += 1
          }
          if (isSqliteMemory && conn === sharedSqliteMemoryConn) {
            sqliteMemoryPermitQueue.push(releasePermit)
          } else {
            conn.releasePermit = releasePermit
          }
          return conn
        })
      )

    const releaseConnection = (conn: RawDriverConnection, nowMs: number): Effect.Effect<void> =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          conn.lastUsedAtMs = nowMs
          if (conn.role === "write") {
            activeWriterCount = Math.max(0, activeWriterCount - 1)
          } else {
            activeReaderCount = Math.max(0, activeReaderCount - 1)
          }

          if (isSqliteMemory && conn === sharedSqliteMemoryConn) {
            const releaseMemPermit = sqliteMemoryPermitQueue.shift()
            if (releaseMemPermit) {
              yield* releaseMemPermit()
            }
            return
          }

          const permitFin = conn.releasePermit
          conn.releasePermit = undefined

          if (!conn.healthy) {
            allKnownConnections.delete(conn)
            yield* conn.close()
            if (permitFin) yield* permitFin()
            return
          }

          const pool = conn.role === "read" ? idleReaders : idleWriters
          if (pool.length >= maxPool) {
            allKnownConnections.delete(conn)
            yield* conn.close()
            if (permitFin) yield* permitFin()
            return
          }

          pool.push(conn)
          if (permitFin) yield* permitFin()
        })
      )

    const selectTargetRole = (
      sql: string,
      options: DbQueryOptions | undefined,
      forceWriter: boolean,
      nowMs: number
    ): "write" | "read" => {
      if (options?.role === "write" || forceWriter) {
        return "write"
      }
      if (options?.role === "read") {
        return readUrls.length > 0 ? "read" : "write"
      }
      if (readUrls.length === 0) {
        return "write"
      }
      if (!isReadOnlySelectSql(sql)) {
        return "write"
      }
      if (lastWriteAtMs !== null && nowMs - lastWriteAtMs < stickyWriterMs) {
        return "write"
      }
      return "read"
    }

    const executeWithRetryFence = <A>(
      sql: string,
      options: DbQueryOptions | undefined,
      isMutation: boolean,
      runOnConn: (conn: RawDriverConnection) => Effect.Effect<A, DbError>
    ): Effect.Effect<A, DbError> =>
      Effect.gen(function* () {
        const txCtx = yield* CurrentTxContextRef
        const openCursorDepth = yield* OpenCursorDepthRef
        const forceWriter = yield* ForceWriterScopeRef
        const nowMs = yield* Clock.currentTimeMillis

        if (isMutation) {
          lastWriteAtMs = nowMs
        }

        if (txCtx !== null) {
          writerQueries += 1
          if (severNextQueryOnce) {
            severNextQueryOnce = false
            txCtx.conn.healthy = false
            return yield* new DbError({
              code: "connection_lost",
              dialect,
              sqlState: "57P01",
              message: "Simulated severed socket inside active transaction"
            })
          }
          const out = yield* runOnConn(txCtx.conn)
          txCtx.conn.lastUsedAtMs = yield* Clock.currentTimeMillis
          return out
        }

        const role = selectTargetRole(
          sql,
          isMutation ? { role: "write" } : options,
          forceWriter,
          nowMs
        )
        const recordRoleHit = (actualRole: "write" | "read") => {
          if (actualRole === "read") readerQueries += 1
          else writerQueries += 1
        }

        const firstConn = yield* checkoutConnection(role)
        recordRoleHit(firstConn.role)

        const firstAttempt: Exit.Exit<A, DbError> = severNextQueryOnce
          ? yield* Effect.sync(() => {
              severNextQueryOnce = false
              firstConn.healthy = false
              return Exit.fail(
                new DbError({
                  code: "connection_lost",
                  dialect,
                  sqlState: "57P01",
                  message: "Simulated severed socket on top-level query"
                })
              )
            })
          : yield* Effect.exit(runOnConn(firstConn))

        if (Exit.isSuccess(firstAttempt)) {
          const doneMs = yield* Clock.currentTimeMillis
          yield* releaseConnection(firstConn, doneMs)
          return firstAttempt.value
        }

        firstConn.healthy = false
        const failMs = yield* Clock.currentTimeMillis
        yield* releaseConnection(firstConn, failMs)

        const errOption = Exit.findErrorOption(firstAttempt)
        const dbErr = errOption._tag === "Some" ? errOption.value : undefined

        if (!dbErr || dbErr.code !== "connection_lost" || openCursorDepth > 0) {
          return yield* Effect.failCause(firstAttempt.cause)
        }

        lostConnectionRetries += 1
        const retryConn = yield* checkoutConnection(role)
        const retryExit = yield* Effect.exit(runOnConn(retryConn))
        const retryDoneMs = yield* Clock.currentTimeMillis
        if (Exit.isFailure(retryExit)) {
          retryConn.healthy = false
          yield* releaseConnection(retryConn, retryDoneMs)
          return yield* Effect.failCause(retryExit.cause)
        }
        yield* releaseConnection(retryConn, retryDoneMs)
        return retryExit.value
      })

    const notifyObservers = (
      observers: ReadonlyArray<TransactionObserver>,
      outcome: DbTransactionOutcome
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (const obs of observers) {
          const maybeEff = obs(outcome)
          if (Effect.isEffect(maybeEff)) {
            yield* Effect.ignore(maybeEff)
          }
        }
      })

    const api: DbApi = {
      dialect,
      query: <Row = Record<string, unknown>>(
        sql: string,
        params: ReadonlyArray<unknown> = [],
        options?: DbQueryOptions | undefined
      ): Effect.Effect<ReadonlyArray<Row>, DbError> =>
        executeWithRetryFence(sql, options, isMutatingSql(sql), (conn) =>
          conn.query<Row>(sql, params)
        ),
      exec: Effect.fn("Db.exec")(function* (
        sql: string,
        params: ReadonlyArray<unknown> = [],
        options?: DbQueryOptions | undefined
      ) {
        return yield* executeWithRetryFence(
          sql,
          options ?? { role: "write" },
          true,
          (conn) => conn.exec(sql, params)
        )
      }),
      transaction: <A, E, R>(
        effect: Effect.Effect<A, E, R>,
        options?: DbTransactionOptions | undefined
      ): Effect.Effect<A, E | DbError, R> =>
        Effect.gen(function* () {
          const parentTx = yield* CurrentTxContextRef
          const nowMs = yield* Clock.currentTimeMillis
          if (!options?.readOnly) {
            lastWriteAtMs = nowMs
          }

          if (parentTx !== null) {
            savepointSeq += 1
            const spName = `effuse_sp_${savepointSeq}`
            const nestedObservers: Array<TransactionObserver> = []
            const nestedCtx: ActiveTxContext = {
              conn: parentTx.conn,
              depth: parentTx.depth + 1,
              observers: nestedObservers,
              openCursors: parentTx.openCursors
            }
            yield* parentTx.conn.exec(`SAVEPOINT ${spName}`, [])
            const bodyExit = yield* Effect.exit(
              Effect.provideService(effect, CurrentTxContextRef, nestedCtx)
            )
            if (Exit.isSuccess(bodyExit)) {
              const relExit = yield* Effect.exit(
                parentTx.conn.exec(`RELEASE SAVEPOINT ${spName}`, [])
              )
              if (Exit.isFailure(relExit)) {
                yield* notifyObservers(nestedObservers, "unknown")
                return yield* Effect.failCause(relExit.cause)
              }
              parentTx.observers.push(...nestedObservers)
              return bodyExit.value
            }
            yield* Effect.ignore(parentTx.conn.exec(`ROLLBACK TO SAVEPOINT ${spName}`, []))
            yield* Effect.ignore(parentTx.conn.exec(`RELEASE SAVEPOINT ${spName}`, []))
            yield* notifyObservers(nestedObservers, "rolled_back")
            return yield* Effect.failCause(bodyExit.cause)
          }

          const maxConflictRetries = Math.max(0, Math.trunc(options?.maxConflictRetries ?? 0))
          const retryBaseMs = Math.max(0, Math.trunc(options?.retryInitialDelayMs ?? 4))
          const retryMaxMs = Math.max(retryBaseMs, Math.trunc(options?.retryMaxDelayMs ?? 128))
          const { preSql, beginSql } = buildBeginTransactionSql(dialect, options)

          const sleepConflictBackoff = (attemptIdx: number): Effect.Effect<void> => {
            if (retryMaxMs <= 0 || retryBaseMs <= 0) {
              return Effect.yieldNow
            }
            const cap = Math.min(retryMaxMs, retryBaseMs * Math.pow(2, attemptIdx))
            const jitterMs = Math.floor(Math.random() * (cap + 1))
            return jitterMs > 0 ? Effect.sleep(Duration.millis(jitterMs)) : Effect.yieldNow
          }

          let attempt = 0
          while (true) {
            const releaseSqliteTxLock = isSqliteMemory
              ? yield* acquirePermitWithTimeout(sqliteMemoryTxSemaphore, "sqlite-memory-tx")
              : undefined

            let conn: RawDriverConnection
            const checkoutExit = yield* Effect.exit(checkoutConnection("write"))
            if (Exit.isFailure(checkoutExit)) {
              if (releaseSqliteTxLock) yield* releaseSqliteTxLock()
              return yield* Effect.failCause(checkoutExit.cause)
            }
            conn = checkoutExit.value

            const releaseAttemptHandles = (tsMs: number): Effect.Effect<void> =>
              Effect.gen(function* () {
                yield* releaseConnection(conn, tsMs)
                if (releaseSqliteTxLock) {
                  yield* releaseSqliteTxLock()
                }
              })

            if (dialect === "sqlite" && !options?.readOnly) {
              sqliteBeginImmediateCount += 1
            }

            if (preSql) {
              const preExit = yield* Effect.exit(conn.exec(preSql, []))
              if (Exit.isFailure(preExit)) {
                conn.healthy = false
                const doneMs = yield* Clock.currentTimeMillis
                yield* releaseAttemptHandles(doneMs)
                return yield* Effect.failCause(preExit.cause)
              }
            }

            const beginExit = yield* Effect.exit(conn.exec(beginSql, []))
            if (Exit.isFailure(beginExit)) {
              conn.healthy = false
              const doneMs = yield* Clock.currentTimeMillis
              yield* releaseAttemptHandles(doneMs)
              return yield* Effect.failCause(beginExit.cause)
            }

            const txObservers: Array<TransactionObserver> = []
            const rootCtx: ActiveTxContext = {
              conn,
              depth: 1,
              observers: txObservers,
              openCursors: 0
            }
            const txCommitBuffer: TransactionCommitBuffer = {
              registerAfterCommit: (cb) =>
                Effect.sync(() => {
                  txObservers.push((outcome) => (outcome === "committed" ? cb : Effect.void))
                })
            }

            const bodyExit = yield* Effect.exit(
              effect.pipe(
                Effect.provideService(CurrentTxContextRef, rootCtx),
                Effect.provideService(CurrentTransactionBuffer, txCommitBuffer)
              )
            )

            if (Exit.isSuccess(bodyExit)) {
              if (failNextCommitUnknownOnce) {
                failNextCommitUnknownOnce = false
                conn.healthy = false
                const dropMs = yield* Clock.currentTimeMillis
                yield* releaseAttemptHandles(dropMs)
                yield* notifyObservers(txObservers, "unknown")
                return yield* new DbError({
                  code: "connection_lost",
                  dialect,
                  message: "Connection severed while awaiting COMMIT acknowledgment; outcome is unknown."
                })
              }

              const commitExit = yield* Effect.exit(conn.exec("COMMIT", []))
              const commitDoneMs = yield* Clock.currentTimeMillis
              if (Exit.isFailure(commitExit)) {
                const errOpt = Exit.findErrorOption(commitExit)
                const commitErr = errOpt._tag === "Some" ? errOpt.value : undefined

                if (isRetryableConflictError(commitErr)) {
                  const rbExit = yield* Effect.exit(conn.exec("ROLLBACK", []))
                  if (Exit.isFailure(rbExit)) {
                    conn.healthy = false
                  }
                  yield* releaseAttemptHandles(commitDoneMs)
                  if (attempt < maxConflictRetries) {
                    conflictRetries += 1
                    yield* sleepConflictBackoff(attempt)
                    attempt += 1
                    continue
                  }
                  yield* notifyObservers(txObservers, "rolled_back")
                  return yield* Effect.failCause(commitExit.cause)
                }

                conn.healthy = false
                yield* releaseAttemptHandles(commitDoneMs)
                const outcome: DbTransactionOutcome =
                  commitErr && commitErr.code === "connection_lost" ? "unknown" : "rolled_back"
                yield* notifyObservers(txObservers, outcome)
                return yield* Effect.failCause(commitExit.cause)
              }

              yield* releaseAttemptHandles(commitDoneMs)
              yield* notifyObservers(txObservers, "committed")
              return bodyExit.value
            }

            const rbExit = yield* Effect.exit(conn.exec("ROLLBACK", []))
            if (Exit.isFailure(rbExit)) {
              conn.healthy = false
            }
            const rbDoneMs = yield* Clock.currentTimeMillis
            yield* releaseAttemptHandles(rbDoneMs)

            const bodyErrOpt = Exit.findErrorOption(bodyExit)
            const bodyErr = bodyErrOpt._tag === "Some" ? bodyErrOpt.value : undefined
            if (isRetryableConflictError(bodyErr) && attempt < maxConflictRetries) {
              conflictRetries += 1
              yield* sleepConflictBackoff(attempt)
              attempt += 1
              continue
            }

            yield* notifyObservers(txObservers, "rolled_back")
            return yield* Effect.failCause(bodyExit.cause)
          }
        }),
      observeTransaction: (observer) =>
        Effect.gen(function* () {
          const txCtx = yield* CurrentTxContextRef
          if (txCtx !== null) {
            txCtx.observers.push(observer)
            return
          }
          const res = observer("committed")
          if (Effect.isEffect(res)) {
            yield* Effect.ignore(res)
          }
        }),
      withWriter: (effect) => Effect.provideService(effect, ForceWriterScopeRef, true),
      withCursor: <Row = Record<string, unknown>, A = unknown, E = never, R = never>(
        sql: string,
        params: ReadonlyArray<unknown>,
        use: (cursor: DbCursor<Row>) => Effect.Effect<A, E, R>
      ): Effect.Effect<A, E | DbError, R> =>
        Effect.gen(function* () {
          const prevDepth = yield* OpenCursorDepthRef
          return yield* Effect.provideService(
            Effect.gen(function* () {
              const activeTx = yield* CurrentTxContextRef
              const forceWriter = yield* ForceWriterScopeRef
              const nowMs = yield* Clock.currentTimeMillis
              const desiredRole = selectTargetRole(sql, { role: "read" }, forceWriter, nowMs)

              const recordCursorRoleHit = (actualRole: "write" | "read") => {
                if (actualRole === "read") readerQueries += 1
                else writerQueries += 1
              }

              // 1. PostgreSQL server-side `DECLARE ... NO SCROLL CURSOR` + `FETCH FORWARD` streaming
              if (dialect === "postgres") {
                const ownsConn = activeTx === null
                const conn = activeTx !== null ? activeTx.conn : yield* checkoutConnection(desiredRole)
                recordCursorRoleHit(conn.role)

                if (severNextQueryOnce) {
                  severNextQueryOnce = false
                  conn.healthy = false
                  if (ownsConn) {
                    const failMs = yield* Clock.currentTimeMillis
                    yield* releaseConnection(conn, failMs)
                  }
                  return yield* new DbError({
                    code: "connection_lost",
                    dialect,
                    sqlState: "57P01",
                    message: "Simulated severed socket on open cursor"
                  })
                }

                cursorSeq += 1
                const cursorName = `effuse_cur_${cursorSeq}`

                if (ownsConn) {
                  const beginRes = yield* Effect.exit(conn.exec("BEGIN READ ONLY", []))
                  if (Exit.isFailure(beginRes)) {
                    conn.healthy = false
                    const failMs = yield* Clock.currentTimeMillis
                    yield* releaseConnection(conn, failMs)
                    return yield* Effect.failCause(beginRes.cause)
                  }
                }

                const declareExit = yield* Effect.exit(
                  conn.exec(`DECLARE ${cursorName} NO SCROLL CURSOR FOR ${sql}`, params)
                )
                if (Exit.isFailure(declareExit)) {
                  if (ownsConn && conn.healthy) {
                    yield* Effect.ignore(conn.exec("ROLLBACK", []))
                  }
                  if (ownsConn) {
                    const failMs = yield* Clock.currentTimeMillis
                    yield* releaseConnection(conn, failMs)
                  }
                  return yield* Effect.failCause(declareExit.cause)
                }

                let closed = false
                let exhausted = false
                const closePgCursor: Effect.Effect<void> = Effect.gen(function* () {
                  if (closed) return
                  closed = true
                  if (conn.healthy) {
                    yield* Effect.ignore(conn.exec(`CLOSE ${cursorName}`, []))
                    if (ownsConn) {
                      yield* Effect.ignore(conn.exec("COMMIT", []))
                    }
                  }
                  if (ownsConn) {
                    const doneMs = yield* Clock.currentTimeMillis
                    yield* releaseConnection(conn, doneMs)
                  }
                })

                const cursor: DbCursor<Row> = {
                  nextBatch: (batchSize = 100) =>
                    Effect.gen(function* () {
                      if (closed || exhausted) return []
                      const count = Math.max(1, Math.trunc(batchSize))
                      const rows = yield* conn.query<Row>(
                        `FETCH FORWARD ${count} FROM ${cursorName}`,
                        []
                      )
                      if (rows.length < count) {
                        exhausted = true
                      }
                      return rows
                    }),
                  close: () => closePgCursor
                }

                return yield* Effect.ensuring(use(cursor), closePgCursor)
              }

              // 2. SQLite `stmt.iterate()` incremental generator streaming
              if (dialect === "sqlite") {
                const ownsConn = activeTx === null
                const conn = activeTx !== null ? activeTx.conn : yield* checkoutConnection(desiredRole)
                recordCursorRoleHit(conn.role)

                if (severNextQueryOnce) {
                  severNextQueryOnce = false
                  conn.healthy = false
                  if (ownsConn) {
                    const failMs = yield* Clock.currentTimeMillis
                    yield* releaseConnection(conn, failMs)
                  }
                  return yield* new DbError({
                    code: "connection_lost",
                    dialect,
                    sqlState: "57P01",
                    message: "Simulated severed socket on open cursor"
                  })
                }

                const releaseAfterInit = ownsConn && isSqliteMemory
                const iterExit = yield* Effect.exit(conn.iterate!<Row>(sql, params))
                if (releaseAfterInit) {
                  const initDoneMs = yield* Clock.currentTimeMillis
                  yield* releaseConnection(conn, initDoneMs)
                }
                if (Exit.isFailure(iterExit)) {
                  if (ownsConn && !releaseAfterInit) {
                    const failMs = yield* Clock.currentTimeMillis
                    yield* releaseConnection(conn, failMs)
                  }
                  return yield* Effect.failCause(iterExit.cause)
                }

                const rawIter = iterExit.value
                let closed = false
                const closeSqliteCursor: Effect.Effect<void> = Effect.gen(function* () {
                  if (closed) return
                  closed = true
                  rawIter.close()
                  if (ownsConn && !releaseAfterInit) {
                    const doneMs = yield* Clock.currentTimeMillis
                    yield* releaseConnection(conn, doneMs)
                  }
                })

                const cursor: DbCursor<Row> = {
                  nextBatch: (batchSize = 100) =>
                    Effect.try({
                      try: () => {
                        if (closed) return []
                        return rawIter.nextBatch(Math.max(1, Math.trunc(batchSize)))
                      },
                      catch: (cause) =>
                        cause instanceof DbError
                          ? cause
                          : new DbError({
                              code: "query_error",
                              dialect: "sqlite",
                              message: `SQLite cursor fetch failed: ${cause instanceof Error ? cause.message : String(cause)}`,
                              cause
                            })
                    }),
                  close: () => closeSqliteCursor
                }

                return yield* Effect.ensuring(use(cursor), closeSqliteCursor)
              }

              // 3. MySQL fallback
              const allRows = yield* executeWithRetryFence(sql, { role: "read" }, false, (conn) =>
                conn.query<Row>(sql, params)
              )
              let cursorIndex = 0
              let closed = false
              const cursor: DbCursor<Row> = {
                nextBatch: (batchSize = 100) =>
                  Effect.sync(() => {
                    if (closed || cursorIndex >= allRows.length) return []
                    const step = Math.max(1, Math.trunc(batchSize))
                    const slice = allRows.slice(cursorIndex, cursorIndex + step)
                    cursorIndex += slice.length
                    return slice
                  }),
                close: () =>
                  Effect.sync(() => {
                    closed = true
                  })
              }
              return yield* Effect.ensuring(use(cursor), cursor.close())
            }),
            OpenCursorDepthRef,
            prevDepth + 1
          )
        }),
      quoteIdent: (identifier) => quoteIdentifierForDialect(dialect, identifier),
      markStickyWriter: () =>
        Effect.gen(function* () {
          lastWriteAtMs = yield* Clock.currentTimeMillis
        }),
      stats: () => ({
        writerQueries,
        readerQueries,
        idlePings,
        lostConnectionRetries,
        conflictRetries,
        passwordProviderCalls,
        sqliteBeginImmediateCount
      }),
      inspectPool: () => ({
        activeWriters: activeWriterCount,
        activeReaders: activeReaderCount,
        idleWriters: idleWriters.length,
        idleReaders: idleReaders.length,
        maxConnections: maxPool,
        writerBackendPids: [...allKnownConnections]
          .filter((c) => c.healthy && c.role === "write" && c.backendPid > 0)
          .map((c) => c.backendPid)
      }),
      failNextCommitWithUnknownOnceForTest: () => {
        failNextCommitUnknownOnce = true
      },
      severNextQueryOnceForTest: () => {
        severNextQueryOnce = true
      }
    }

    const closeAll = Effect.gen(function* () {
      idleWriters.length = 0
      idleReaders.length = 0
      for (const conn of allKnownConnections) {
        yield* conn.close()
      }
      allKnownConnections.clear()
      sharedSqliteMemoryConn = null
    })

    return { api, closeAll }
  })
}

export function makeDbLayer(config: DbConfig): Layer.Layer<Db> {
  return Layer.effect(
    Db,
    Effect.gen(function* () {
      const built = yield* Effect.acquireRelease(
        makeDbService(config),
        (handle) => handle.closeAll
      )
      return Db.of(built.api)
    })
  )
}
