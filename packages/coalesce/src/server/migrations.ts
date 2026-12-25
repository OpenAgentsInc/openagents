/**
 * Forward-Only SQL Migrations & `coax compat` Persisted Surface Verifier (`#15086`).
 *
 * Enforces forward-only `up` steps recorded in `_coalesce_migrations` with writer
 * advisory locking, `migrate`, `migrate:fresh`, `schema:dump`, and `verifyCoaxPersistedCompat`.
 */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { Clock, Effect, Schema } from "effect"
import { Db, type DbError, quoteIdentifierForDialect, type SqlDialect } from "./db.js"

export const MIGRATIONS_LEDGER_TABLE = "_coalesce_migrations" as const

export class MigrationError extends Schema.TaggedError<MigrationError>()(
  "MigrationError",
  {
    code: Schema.Literals([
      "forward_only_violation",
      "production_fresh_refused",
      "lock_busy",
      "migration_failed",
      "compat_failed",
      "io_error"
    ]),
    migrationId: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface ColumnBuilder {
  primary(): ColumnBuilder
  notNull(): ColumnBuilder
  nullable(): ColumnBuilder
  unique(): ColumnBuilder
  default(value: string | number | boolean | null): ColumnBuilder
  index(indexName?: string | undefined): ColumnBuilder
  references(
    targetTable: string,
    targetColumn?: string | undefined,
    onDelete?: "CASCADE" | "SET NULL" | "RESTRICT" | undefined
  ): ColumnBuilder
}

export interface TableBuilder {
  string(name: string, length?: number | undefined): ColumnBuilder
  text(name: string): ColumnBuilder
  integer(name: string): ColumnBuilder
  bigInteger(name: string): ColumnBuilder
  float(name: string): ColumnBuilder
  boolean(name: string): ColumnBuilder
  json(name: string): ColumnBuilder
  vector(name: string, dimensions: number): ColumnBuilder
  timestampUtc(name: string): ColumnBuilder
  timestampsUtc(): void
  softDeletesUtc(): void
  primaryComposite(columns: ReadonlyArray<string>): void
  compositeIndex(
    indexName: string,
    columns: ReadonlyArray<
      string | { readonly column: string; readonly direction?: "asc" | "desc" | undefined }
    >,
    options?: { readonly unique?: boolean | undefined } | undefined
  ): void
}

export interface MigrationSchemaBuilder {
  readonly dialect: SqlDialect
  createTable(name: string, build: (t: TableBuilder) => void): MigrationSchemaBuilder
  dropTableIfExists(name: string): MigrationSchemaBuilder
  raw(
    sqlOrByDialect: string | Partial<Record<SqlDialect, string>>,
    params?: ReadonlyArray<unknown> | undefined
  ): MigrationSchemaBuilder
}

export interface MigrationDefinition {
  readonly id: string
  readonly up: (
    schema: MigrationSchemaBuilder
  ) => MigrationSchemaBuilder | Effect.Effect<void, DbError | MigrationError, Db>
}

interface ColumnSpec {
  readonly name: string
  readonly kind:
    | { readonly tag: "string"; readonly length: number }
    | { readonly tag: "text" }
    | { readonly tag: "integer" }
    | { readonly tag: "bigint" }
    | { readonly tag: "float" }
    | { readonly tag: "boolean" }
    | { readonly tag: "json" }
    | { readonly tag: "vector"; readonly dimensions: number }
    | { readonly tag: "timestampUtc" }
  isPrimary: boolean
  isNotNull: boolean
  isUnique: boolean
  hasDefault: boolean
  defaultValue: string | number | boolean | null
  indexName: string | null
  foreignKey:
    | {
        readonly table: string
        readonly column: string
        readonly onDelete: "CASCADE" | "SET NULL" | "RESTRICT"
      }
    | null
}

interface IndexSpec {
  readonly name: string
  readonly unique: boolean
  readonly columns: ReadonlyArray<{ readonly column: string; readonly direction: "ASC" | "DESC" }>
}

function renderColumnType(spec: ColumnSpec["kind"], dialect: SqlDialect): string {
  switch (spec.tag) {
    case "string":
      return dialect === "sqlite" ? "TEXT" : `VARCHAR(${spec.length})`
    case "text":
      return "TEXT"
    case "integer":
      return "INTEGER"
    case "bigint":
      return dialect === "sqlite" ? "INTEGER" : "BIGINT"
    case "float":
      return dialect === "postgres" ? "DOUBLE PRECISION" : dialect === "mysql" ? "DOUBLE" : "REAL"
    case "boolean":
      return dialect === "postgres" ? "BOOLEAN" : dialect === "mysql" ? "TINYINT(1)" : "INTEGER"
    case "json":
      return dialect === "postgres" ? "JSONB" : dialect === "mysql" ? "JSON" : "TEXT"
    case "vector":
      return dialect === "postgres" ? `vector(${spec.dimensions})` : "TEXT"
    case "timestampUtc":
      return dialect === "postgres"
        ? "VARCHAR(64)"
        : dialect === "mysql"
          ? "VARCHAR(64)"
          : "TEXT"
  }
}

function renderDefaultLiteral(
  val: string | number | boolean | null,
  kind: ColumnSpec["kind"],
  dialect: SqlDialect
): string {
  if (val === null) return "NULL"
  if (typeof val === "boolean") {
    if (dialect === "postgres") return val ? "TRUE" : "FALSE"
    return val ? "1" : "0"
  }
  if (typeof val === "number") {
    return String(val)
  }
  const escaped = `'${val.replace(/'/g, "''")}'`
  if (kind.tag === "json" && dialect === "postgres") {
    return `${escaped}::jsonb`
  }
  if (kind.tag === "json" && dialect === "mysql") {
    return `(${escaped})`
  }
  return escaped
}

interface PlannedStep {
  readonly sql: string
  readonly params: ReadonlyArray<unknown>
}

function compileMigrationSchema(
  dialect: SqlDialect,
  runUserUp: (
    builder: MigrationSchemaBuilder
  ) => MigrationSchemaBuilder | Effect.Effect<void, DbError | MigrationError, Db>
): {
  readonly steps: ReadonlyArray<PlannedStep>
  readonly customEffect: Effect.Effect<void, DbError | MigrationError, Db> | null
} {
  const steps: Array<PlannedStep> = []
  const q = (id: string) => quoteIdentifierForDialect(dialect, id)

  const schemaBuilder: MigrationSchemaBuilder = {
    dialect,
    createTable(tableName, build) {
      const columns: Array<ColumnSpec> = []
      const indexes: Array<IndexSpec> = []
      let compositePrimary = null as ReadonlyArray<string> | null
      let hasVectorCol = false

      const addCol = (name: string, kind: ColumnSpec["kind"]): ColumnBuilder => {
        if (kind.tag === "vector") hasVectorCol = true
        const spec: ColumnSpec = {
          name,
          kind,
          isPrimary: false,
          isNotNull: false,
          isUnique: false,
          hasDefault: false,
          defaultValue: null,
          indexName: null,
          foreignKey: null
        }
        columns.push(spec)
        const cb: ColumnBuilder = {
          primary() {
            spec.isPrimary = true
            spec.isNotNull = true
            return cb
          },
          notNull() {
            spec.isNotNull = true
            return cb
          },
          nullable() {
            spec.isNotNull = false
            return cb
          },
          unique() {
            spec.isUnique = true
            return cb
          },
          default(value) {
            spec.hasDefault = true
            spec.defaultValue = value
            return cb
          },
          index(indexName) {
            spec.indexName = indexName ?? `idx_${tableName}_${name}`
            return cb
          },
          references(targetTable, targetColumn = "id", onDelete = "CASCADE") {
            spec.foreignKey = { table: targetTable, column: targetColumn, onDelete }
            return cb
          }
        }
        return cb
      }

      const tb: TableBuilder = {
        string: (name, length = 191) => addCol(name, { tag: "string", length }),
        text: (name) => addCol(name, { tag: "text" }),
        integer: (name) => addCol(name, { tag: "integer" }),
        bigInteger: (name) => addCol(name, { tag: "bigint" }),
        float: (name) => addCol(name, { tag: "float" }),
        boolean: (name) => addCol(name, { tag: "boolean" }),
        json: (name) => addCol(name, { tag: "json" }),
        vector: (name, dimensions) => addCol(name, { tag: "vector", dimensions }),
        timestampUtc: (name) => addCol(name, { tag: "timestampUtc" }),
        timestampsUtc() {
          addCol("created_at", { tag: "timestampUtc" }).notNull()
          addCol("updated_at", { tag: "timestampUtc" }).notNull()
        },
        softDeletesUtc() {
          addCol("deleted_at", { tag: "timestampUtc" }).nullable()
        },
        primaryComposite(cols) {
          compositePrimary = cols
        },
        compositeIndex(indexName, cols, options) {
          indexes.push({
            name: indexName,
            unique: options?.unique ?? false,
            columns: cols.map((c) =>
              typeof c === "string"
                ? { column: c, direction: "ASC" }
                : {
                    column: c.column,
                    direction: (c.direction ?? "asc").toUpperCase() === "DESC" ? "DESC" : "ASC"
                  }
            )
          })
        }
      }

      build(tb)

      if (hasVectorCol && dialect === "postgres") {
        steps.push({ sql: "CREATE EXTENSION IF NOT EXISTS vector", params: [] })
      }

      const defs: Array<string> = []
      for (const col of columns) {
        const parts: Array<string> = [q(col.name), renderColumnType(col.kind, dialect)]
        if (col.isPrimary && !compositePrimary) {
          parts.push("PRIMARY KEY")
        }
        if (col.isNotNull) {
          parts.push("NOT NULL")
        }
        if (col.isUnique) {
          parts.push("UNIQUE")
        }
        if (col.hasDefault) {
          parts.push(`DEFAULT ${renderDefaultLiteral(col.defaultValue, col.kind, dialect)}`)
        }
        if (col.foreignKey) {
          parts.push(
            `REFERENCES ${q(col.foreignKey.table)} (${q(col.foreignKey.column)}) ON DELETE ${col.foreignKey.onDelete}`
          )
        }
        defs.push(parts.join(" "))
        if (col.indexName) {
          indexes.push({
            name: col.indexName,
            unique: false,
            columns: [{ column: col.name, direction: "ASC" }]
          })
        }
      }

      if (compositePrimary && compositePrimary.length > 0) {
        defs.push(`PRIMARY KEY (${compositePrimary.map(q).join(", ")})`)
      }

      const suffix = dialect === "mysql" ? " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" : ""
      steps.push({
        sql: `CREATE TABLE IF NOT EXISTS ${q(tableName)} (${defs.join(", ")})${suffix}`,
        params: []
      })

      for (const idx of indexes) {
        const idxCols = idx.columns.map((c) => `${q(c.column)} ${c.direction}`).join(", ")
        const uniqueKw = idx.unique ? "UNIQUE " : ""
        if (dialect === "mysql") {
          // MySQL < 9 doesn't support `CREATE INDEX IF NOT EXISTS`; `CREATE TABLE` is fresh per migration
          steps.push({
            sql: `CREATE ${uniqueKw}INDEX ${q(idx.name)} ON ${q(tableName)} (${idxCols})`,
            params: []
          })
        } else {
          steps.push({
            sql: `CREATE ${uniqueKw}INDEX IF NOT EXISTS ${q(idx.name)} ON ${q(tableName)} (${idxCols})`,
            params: []
          })
        }
      }

      return schemaBuilder
    },
    dropTableIfExists(tableName) {
      steps.push({
        sql: `DROP TABLE IF EXISTS ${q(tableName)}`,
        params: []
      })
      return schemaBuilder
    },
    raw(sqlOrByDialect, params = []) {
      const sql =
        typeof sqlOrByDialect === "string"
          ? sqlOrByDialect
          : sqlOrByDialect[dialect]
      if (sql && sql.trim().length > 0) {
        steps.push({ sql, params })
      }
      return schemaBuilder
    }
  }

  const returned = runUserUp(schemaBuilder)
  const customEffect = Effect.isEffect(returned) ? returned : null
  return { steps, customEffect }
}

export const Migration = {
  define(definition: {
    readonly id: string
    readonly up: MigrationDefinition["up"]
  }): MigrationDefinition {
    if ("down" in (definition as Record<string, unknown>)) {
      throw new MigrationError({
        code: "forward_only_violation",
        migrationId: definition.id,
        message: `Migration "${definition.id}" defines a forbidden down() handler; Coalesce migrations are strictly forward-only.`
      })
    }
    return {
      id: definition.id,
      up: definition.up
    }
  }
} as const

function computeMigrationChecksum(id: string, steps: ReadonlyArray<PlannedStep>): string {
  const h = createHash("sha256")
  h.update(id)
  for (const s of steps) {
    h.update("\n")
    h.update(s.sql)
  }
  return h.digest("hex").slice(0, 16)
}

function ensureMigrationsLedger(db: Db["Service"]): Effect.Effect<void, DbError> {
  const q = db.quoteIdent
  const table = q(MIGRATIONS_LEDGER_TABLE)
  const suffix = db.dialect === "mysql" ? " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" : ""
  return Effect.asVoid(
    db.exec(
      `CREATE TABLE IF NOT EXISTS ${table} (
        ${q("id")} VARCHAR(191) PRIMARY KEY,
        ${q("batch")} INTEGER NOT NULL,
        ${q("checksum")} VARCHAR(64) NOT NULL,
        ${q("applied_at")} VARCHAR(64) NOT NULL
      )${suffix}`
    )
  )
}

const ADVISORY_LOCK_KEY_PG = 708_615_086
const ADVISORY_LOCK_NAME_MYSQL = "coalesce_migrations_lock"

function withMigrationAdvisoryLock<A, E, R>(
  db: Db["Service"],
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | DbError | MigrationError, R> {
  if (db.dialect === "postgres") {
    return Effect.gen(function* () {
      const rows = yield* db.query<{ readonly locked: boolean }>(
        "SELECT pg_try_advisory_lock($1) AS locked",
        [ADVISORY_LOCK_KEY_PG],
        { role: "write" }
      )
      if (!rows[0]?.locked) {
        return yield* new MigrationError({
          code: "lock_busy",
          message: "Another replica currently holds the PostgreSQL migration advisory lock."
        })
      }
      return yield* Effect.ensuring(
        effect,
        Effect.ignore(
          db.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY_PG], { role: "write" })
        )
      )
    })
  }
  if (db.dialect === "mysql") {
    return Effect.gen(function* () {
      const rows = yield* db.query<{ readonly locked: number }>(
        "SELECT GET_LOCK(?, 5) AS locked",
        [ADVISORY_LOCK_NAME_MYSQL],
        { role: "write" }
      )
      if (Number(rows[0]?.locked ?? 0) !== 1) {
        return yield* new MigrationError({
          code: "lock_busy",
          message: "Another replica currently holds the MySQL migration advisory lock."
        })
      }
      return yield* Effect.ensuring(
        effect,
        Effect.ignore(
          db.query("SELECT RELEASE_LOCK(?)", [ADVISORY_LOCK_NAME_MYSQL], { role: "write" })
        )
      )
    })
  }
  return effect
}

export interface MigrateRunResult {
  readonly ok: true
  readonly applied: ReadonlyArray<string>
  readonly batch: number
  readonly durationMs: number
}

export interface MigrateOptions {
  readonly schemaSqlPath?: string | undefined
  readonly env?: string | undefined
  readonly allowProductionFresh?: boolean | undefined
}

const runMigrations = Effect.fn("Migrations.run")(function* (
  migrations: ReadonlyArray<MigrationDefinition>,
  options?: MigrateOptions | undefined
) {
  const db = yield* Db
  const startMs = yield* Clock.currentTimeMillis

  for (const m of migrations) {
    if ("down" in (m as unknown as Record<string, unknown>)) {
      return yield* new MigrationError({
        code: "forward_only_violation",
        migrationId: m.id,
        message: `Migration "${m.id}" contains a forbidden down() method.`
      })
    }
  }

  return yield* withMigrationAdvisoryLock(
    db,
    Effect.gen(function* () {
      yield* ensureMigrationsLedger(db)
      const q = db.quoteIdent

      const existing = yield* db.query<{ readonly id: string; readonly batch: number }>(
        `SELECT ${q("id")}, ${q("batch")} FROM ${q(MIGRATIONS_LEDGER_TABLE)}`,
        [],
        { role: "write" }
      )

      if (existing.length === 0 && options?.schemaSqlPath && fs.existsSync(options.schemaSqlPath)) {
        const dumpSql = fs.readFileSync(options.schemaSqlPath, "utf8")
        for (const stmt of splitSqlStatements(dumpSql)) {
          yield* db.exec(stmt, [], { role: "write" })
        }
      }

      const afterDump = yield* db.query<{ readonly id: string; readonly batch: number }>(
        `SELECT ${q("id")}, ${q("batch")} FROM ${q(MIGRATIONS_LEDGER_TABLE)}`,
        [],
        { role: "write" }
      )
      const appliedSet = new Set(afterDump.map((r) => r.id))
      const maxBatch = afterDump.reduce((acc, r) => Math.max(acc, Number(r.batch ?? 0)), 0)
      const nextBatch = maxBatch + 1

      const sorted = [...migrations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      const newlyApplied: Array<string> = []

      for (const mig of sorted) {
        if (appliedSet.has(mig.id)) continue
        const compiled = compileMigrationSchema(db.dialect, mig.up)
        const checksum = computeMigrationChecksum(mig.id, compiled.steps)
        const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()

        const applyMigrationBody = Effect.gen(function* () {
          for (const step of compiled.steps) {
            yield* db.exec(step.sql, step.params, { role: "write" })
          }
          if (compiled.customEffect) {
            yield* compiled.customEffect
          }
          yield* db.exec(
            `INSERT INTO ${q(MIGRATIONS_LEDGER_TABLE)} (${q("id")}, ${q("batch")}, ${q("checksum")}, ${q("applied_at")}) VALUES (?, ?, ?, ?)`,
            [mig.id, nextBatch, checksum, nowIso],
            { role: "write" }
          )
        })

        // PostgreSQL & SQLite support transactional DDL; MySQL implicitly commits DDL
        if (db.dialect === "mysql") {
          yield* applyMigrationBody
        } else {
          yield* db.transaction(applyMigrationBody)
        }
        newlyApplied.push(mig.id)
      }

      const endMs = yield* Clock.currentTimeMillis
      return {
        ok: true as const,
        applied: newlyApplied,
        batch: newlyApplied.length > 0 ? nextBatch : maxBatch,
        durationMs: Math.max(0, endMs - startMs)
      } satisfies MigrateRunResult
    })
  )
})

export const Migrations = {
  applied: Effect.fn("Migrations.applied")(function* () {
    const db = yield* Db
    yield* ensureMigrationsLedger(db)
    const q = db.quoteIdent
    const rows = yield* db.query<{
      readonly id: string
      readonly batch: number
      readonly checksum: string
      readonly applied_at: string
    }>(
      `SELECT ${q("id")}, ${q("batch")}, ${q("checksum")}, ${q("applied_at")} FROM ${q(MIGRATIONS_LEDGER_TABLE)} ORDER BY ${q("id")} ASC`,
      [],
      { role: "write" }
    )
    return rows
  }),

  run: runMigrations,

  fresh: Effect.fn("Migrations.fresh")(function* (
    migrations: ReadonlyArray<MigrationDefinition>,
    options?: MigrateOptions | undefined
  ) {
    const env = options?.env ?? "development"
    if (env === "production" && !options?.allowProductionFresh) {
      return yield* new MigrationError({
        code: "production_fresh_refused",
        message: "Migrations.fresh (`migrate:fresh`) is strictly refused when APP_ENV === \"production\"."
      })
    }

    const db = yield* Db
    const q = db.quoteIdent

    if (db.dialect === "sqlite") {
      yield* db.exec("PRAGMA foreign_keys = OFF;", [], { role: "write" })
      const tables = yield* db.query<{ readonly name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        [],
        { role: "write" }
      )
      for (const t of tables) {
        yield* db.exec(`DROP TABLE IF EXISTS ${q(t.name)}`, [], { role: "write" })
      }
      yield* db.exec("PRAGMA foreign_keys = ON;", [], { role: "write" })
    } else if (db.dialect === "postgres") {
      const tables = yield* db.query<{ readonly tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
        [],
        { role: "write" }
      )
      for (const t of tables) {
        yield* db.exec(`DROP TABLE IF EXISTS ${q(t.tablename)} CASCADE`, [], { role: "write" })
      }
    } else {
      yield* db.exec("SET FOREIGN_KEY_CHECKS = 0", [], { role: "write" })
      const tables = yield* db.query<{ readonly table_name?: string; readonly TABLE_NAME?: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE()",
        [],
        { role: "write" }
      )
      for (const t of tables) {
        const name = t.table_name ?? t.TABLE_NAME
        if (name) {
          yield* db.exec(`DROP TABLE IF EXISTS ${q(name)}`, [], { role: "write" })
        }
      }
      yield* db.exec("SET FOREIGN_KEY_CHECKS = 1", [], { role: "write" })
    }

    return yield* runMigrations(migrations, options)
  }),

  dumpSchema: Effect.fn("Migrations.dumpSchema")(function* (options?: {
    readonly outputPath?: string | undefined
    readonly migrations?: ReadonlyArray<MigrationDefinition> | undefined
  }) {
    const db = yield* Db
    yield* ensureMigrationsLedger(db)
    const q = db.quoteIdent
    const statements: Array<string> = []

    if (db.dialect === "sqlite") {
      const objects = yield* db.query<{ readonly sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name ASC",
        [],
        { role: "write" }
      )
      for (const obj of objects) {
        if (obj.sql) {
          const normalized = obj.sql.replace(/^CREATE TABLE /i, "CREATE TABLE IF NOT EXISTS ")
          statements.push(`${normalized};`)
        }
      }
    } else if (options?.migrations) {
      for (const mig of [...options.migrations].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        const compiled = compileMigrationSchema(db.dialect, mig.up)
        for (const step of compiled.steps) {
          statements.push(`${step.sql};`)
        }
      }
    }

    const ledgerRows = yield* db.query<{
      readonly id: string
      readonly batch: number
      readonly checksum: string
      readonly applied_at: string
    }>(
      `SELECT ${q("id")}, ${q("batch")}, ${q("checksum")}, ${q("applied_at")} FROM ${q(MIGRATIONS_LEDGER_TABLE)} ORDER BY ${q("id")} ASC`,
      [],
      { role: "write" }
    )
    for (const r of ledgerRows) {
      const esc = (s: string) => `'${s.replace(/'/g, "''")}'`
      statements.push(
        `INSERT INTO ${q(MIGRATIONS_LEDGER_TABLE)} (${q("id")}, ${q("batch")}, ${q("checksum")}, ${q("applied_at")}) VALUES (${esc(r.id)}, ${Number(r.batch)}, ${esc(r.checksum)}, ${esc(r.applied_at)});`
      )
    }

    const sqlDump = `${statements.join("\n")}\n`
    if (options?.outputPath) {
      yield* Effect.try({
        try: () => {
          fs.mkdirSync(path.dirname(path.resolve(options.outputPath!)), { recursive: true })
          fs.writeFileSync(options.outputPath!, sqlDump, "utf8")
        },
        catch: (cause) =>
          new MigrationError({
            code: "io_error",
            message: `Failed writing schema dump to ${options.outputPath}: ${String(cause)}`,
            cause
          })
      })
    }
    return { sql: sqlDump, migrationCount: ledgerRows.length }
  })
} as const

function splitSqlStatements(sqlDump: string): ReadonlyArray<string> {
  return sqlDump
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("--"))
}

export interface VerifyCoaxCompatOptions {
  readonly baselineSurfacePath: string
  readonly candidateCoaxPath: string
  readonly coaxBinPath?: string | undefined
  readonly cwd?: string | undefined
  readonly timeoutMs?: number | undefined
}

export interface CoaxCompatResult {
  readonly compatible: true
  readonly stdout: string
}

export const verifyCoaxPersistedCompat = Effect.fn("Migrations.verifyCoaxPersistedCompat")(
  function* (options: VerifyCoaxCompatOptions) {
    const cwd = options.cwd ?? process.cwd()
    const coaxBin =
      options.coaxBinPath ?? path.resolve(cwd, "vendor/coax/coax/bin/coax")
    const baseline = path.resolve(cwd, options.baselineSurfacePath)
    const candidate = path.resolve(cwd, options.candidateCoaxPath)
    const timeoutMs = options.timeoutMs ?? 15_000

    const out = yield* Effect.tryPromise({
      try: () =>
        new Promise<{ readonly stdout: string; readonly stderr: string }>((resolve, reject) => {
          execFile(
            coaxBin,
            ["compat", baseline, candidate],
            { cwd, timeout: timeoutMs, encoding: "utf8" },
            (err, stdout, stderr) => {
              if (err) {
                reject(
                  new MigrationError({
                    code: "compat_failed",
                    message:
                      `coax compat check failed for ${options.candidateCoaxPath}: ${(stderr || stdout || err.message).trim()}`,
                    cause: err
                  })
                )
              } else {
                resolve({ stdout, stderr })
              }
            }
          )
        }),
      catch: (cause) =>
        cause instanceof MigrationError
          ? cause
          : new MigrationError({
              code: "compat_failed",
              message: `coax compat invocation failed: ${String(cause)}`,
              cause
            })
    })

    return {
      compatible: true as const,
      stdout: out.stdout.trim()
    } satisfies CoaxCompatResult
  }
)
