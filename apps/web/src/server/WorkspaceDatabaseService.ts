import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { Context, Effect, Layer } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  admitDatabaseExecute,
  admitDatabaseMigrate,
  admitDatabaseQuery,
  classifyParsedSqlStatement,
  DB_MAX_QUERY_ROWS,
  DB_MAX_RESPONSE_BYTES,
  isValidDatabaseSlug,
  parseAndSplitSqlStatements,
  type WorkspaceDatabaseRecord
} from "@openagentsinc/shared/workspace-database.ts"
import {
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

interface StoredWorkspaceDbDoc {
  readonly databaseId: string
  readonly slug: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId?: string | undefined
  description: string
  schemaVersion: number
  readonly createdAtMs: number
  updatedAtMs: number
}

const toPublicDbRecord = (doc: StoredWorkspaceDbDoc): WorkspaceDatabaseRecord => ({
  database_id: doc.databaseId,
  slug: doc.slug,
  scope: doc.scope,
  scope_id: doc.scopeId,
  description: doc.description,
  engine: "sqlite_wal",
  schema_version: doc.schemaVersion,
  created_at_ms: doc.createdAtMs,
  updated_at_ms: doc.updatedAtMs
})

const coerceSqlParams = (raw: unknown): Array<SQLInputValue> => {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new ActionInvokeError({
      status: 400,
      code: "invalid_input",
      message: "'params' must be an array of primitive SQL bind values (string | number | boolean | null)."
    })
  }
  return raw.map((val, idx) => {
    if (val === null || typeof val === "string" || typeof val === "number") return val
    if (typeof val === "boolean") return val ? 1 : 0
    throw new ActionInvokeError({
      status: 400,
      code: "invalid_input",
      message: `Unsupported SQL parameter at index ${idx}; expected string, number, boolean, or null.`
    })
  })
}

export interface WorkspaceDatabaseServiceApi {
  readonly resolveDatabaseRecord: (
    scope: ActionScopeKind,
    scopeId: string,
    slugOrId: string
  ) => WorkspaceDatabaseRecord | undefined
}

export const makeWorkspaceDatabaseServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly storageRoot?: string | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceDatabaseServiceApi => {
  const { actionInvoke, persistence } = deps
  const rootDir = path.resolve(
    deps.storageRoot ??
      process.env["OPENAGENTS_WORKSPACE_DB_ROOT"] ??
      path.join(os.tmpdir(), "openagents-workspace-dbs")
  )
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 })
  const canonicalRoot = fs.realpathSync(rootDir)

  const databases = new PersistedMap<StoredWorkspaceDbDoc>(
    persistence ?? actionInvoke.persistence,
    "workspace_db.databases"
  )

  const findDb = (
    scope: ActionScopeKind,
    scopeId: string,
    slugOrId: string
  ): StoredWorkspaceDbDoc | undefined => {
    const clean = slugOrId.trim()
    for (const doc of databases.values()) {
      if (
        doc.scope === scope &&
        doc.scopeId === scopeId &&
        (doc.databaseId === clean || doc.slug === clean)
      ) {
        return doc
      }
    }
    return undefined
  }

  const resolveConfinedSqlitePath = (doc: StoredWorkspaceDbDoc): string => {
    const scopeSegment = `${doc.scope}_${createHash("sha256")
      .update(`${doc.scope}:${doc.scopeId}`, "utf8")
      .digest("hex")
      .slice(0, 24)}`
    const scopeDir = path.join(canonicalRoot, scopeSegment)
    fs.mkdirSync(scopeDir, { recursive: true, mode: 0o700 })
    const realScopeDir = fs.realpathSync(scopeDir)
    if (!realScopeDir.startsWith(`${canonicalRoot}${path.sep}`)) {
      throw new ActionInvokeError({
        status: 403,
        code: "permission_denied",
        message: "Database storage directory escaped confined workspace root."
      })
    }
    const dbFile = path.join(realScopeDir, `${doc.databaseId}.sqlite`)
    if (!dbFile.startsWith(`${realScopeDir}${path.sep}`)) {
      throw new ActionInvokeError({
        status: 403,
        code: "permission_denied",
        message: "Database file path escaped confined workspace root."
      })
    }
    return dbFile
  }

  const ensureInitializedSqliteFile = (doc: StoredWorkspaceDbDoc): string => {
    const dbFile = resolveConfinedSqlitePath(doc)
    const handle = new DatabaseSync(dbFile)
    try {
      handle.exec("PRAGMA journal_mode = WAL;")
      handle.exec("PRAGMA trusted_schema = OFF;")
      handle.exec("PRAGMA foreign_keys = ON;")
      handle.exec("PRAGMA busy_timeout = 2500;")
      handle.exec(`
        CREATE TABLE IF NOT EXISTS _oa_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          applied_at_ms INTEGER NOT NULL
        );
      `)
    } finally {
      handle.close()
    }
    return dbFile
  }

  const isCrossTenantRsiDbDenied = (
    doc: StoredWorkspaceDbDoc,
    caller: {
      readonly accountId: string
      readonly kind?: string | undefined
      readonly pinnedScope?: unknown
    }
  ): boolean =>
    (doc.slug.startsWith("rsi_") || doc.slug.startsWith("r_rsi_")) &&
    doc.ownerAccountId !== undefined &&
    doc.ownerAccountId !== caller.accountId &&
    caller.kind !== "service_account" &&
    caller.kind !== "workload" &&
    caller.pinnedScope === undefined

  const assertRsiDbAccessOrThrow = (
    doc: StoredWorkspaceDbDoc,
    caller: {
      readonly accountId: string
      readonly kind?: string | undefined
      readonly pinnedScope?: unknown
    }
  ): void => {
    if (isCrossTenantRsiDbDenied(doc, caller)) {
      throw new ActionInvokeError({
        status: 403,
        code: "permission_denied",
        message: "Access denied: caller is not authorized to access another tenant's RSI database.",
        reason: "cross_tenant_denied"
      })
    }
  }

  const objSchema = (required: ReadonlyArray<string> = []) => ({
    type: "object",
    ...(required.length > 0 ? { required } : {})
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.database.create",
      version: 1,
      description:
        "Create an isolated workspace relational SQL database with zero exposed connection strings.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["slug"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const slug = typeof input["slug"] === "string" ? input["slug"].trim() : ""
          if (!isValidDatabaseSlug(slug)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message:
                "Invalid database 'slug': expected 2..63 lowercase alphanumeric, '_' or '-' characters starting with a letter."
            })
          }
          const existing = findDb(scope, scopeId, slug)
          if (existing) {
            assertRsiDbAccessOrThrow(existing, caller)
            return { database: toPublicDbRecord(existing), created: false }
          }
          const nowMs = Date.now()
          const doc: StoredWorkspaceDbDoc = {
            databaseId: `db_${randomBytes(8).toString("hex")}`,
            slug,
            scope,
            scopeId,
            ownerAccountId: caller.accountId,
            description: typeof input["description"] === "string" ? input["description"].trim() : "",
            schemaVersion: 0,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          ensureInitializedSqliteFile(doc)
          databases.set(`${scope}:${scopeId}:${doc.databaseId}`, doc)
          return { database: toPublicDbRecord(doc), created: true }
        })
    },
    {
      name: "openagents.database.list",
      version: 1,
      description: "List workspace SQL databases in a scope (zero connection strings or host paths).",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ caller, scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(databases.values())
            .filter(
              (d) => d.scope === scope && d.scopeId === scopeId && !isCrossTenantRsiDbDenied(d, caller)
            )
            .map(toPublicDbRecord)
            .sort((a, b) => a.slug.localeCompare(b.slug))
          return { databases: items, count: items.length }
        })
    },
    {
      name: "openagents.database.describe",
      version: 1,
      description:
        "Inspect user tables, columns, indexes, and applied schema migrations for a workspace SQL database.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["database"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["database"] === "string" ? input["database"].trim() : ""
          const doc = findDb(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Database '${ref}' not found.`
            })
          }
          assertRsiDbAccessOrThrow(doc, caller)
          const dbFile = ensureInitializedSqliteFile(doc)
          const handle = new DatabaseSync(dbFile, { readOnly: true })
          try {
            handle.exec("PRAGMA trusted_schema = OFF;")
            handle.exec("PRAGMA query_only = ON;")
            const tableRows = handle
              .prepare(
                `SELECT name, type FROM sqlite_master
                 WHERE type IN ('table', 'view')
                   AND name NOT LIKE 'sqlite_%'
                   AND name != '_oa_migrations'
                 ORDER BY name ASC`
              )
              .all() as Array<{ readonly name: string; readonly type: string }>

            const tables = tableRows.map((t) => {
              const safeIdent = `"${t.name.replaceAll('"', '""')}"`
              const cols = handle
                .prepare(`PRAGMA table_info(${safeIdent})`)
                .all() as Array<{
                readonly name: string
                readonly type: string
                readonly notnull: number
                readonly pk: number
              }>
              const idxs = handle
                .prepare(`PRAGMA index_list(${safeIdent})`)
                .all() as Array<{ readonly name: string; readonly unique: number }>
              return {
                name: t.name,
                kind: t.type,
                columns: cols.map((c) => ({
                  name: c.name,
                  type: c.type,
                  not_null: c.notnull === 1,
                  primary_key: c.pk > 0
                })),
                indexes: idxs.map((ix) => ({ name: ix.name, unique: ix.unique === 1 }))
              }
            })

            const migrations = handle
              .prepare(
                `SELECT version, name, sha256, applied_at_ms
                 FROM _oa_migrations
                 ORDER BY version ASC`
              )
              .all() as Array<{
              readonly version: number
              readonly name: string
              readonly sha256: string
              readonly applied_at_ms: number
            }>

            return {
              database: toPublicDbRecord(doc),
              schema_version: doc.schemaVersion,
              tables,
              migrations
            }
          } finally {
            handle.close()
          }
        })
    },
    {
      name: "openagents.database.query",
      version: 1,
      description:
        "Execute a single read-only SELECT / WITH-SELECT / EXPLAIN query (`SQLITE_OPEN_READONLY`, `<= 5,000` rows).",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["database", "sql"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["database"] === "string" ? input["database"].trim() : ""
          const sql = typeof input["sql"] === "string" ? input["sql"] : ""
          const maxRows =
            typeof input["max_rows"] === "number"
              ? Math.trunc(input["max_rows"])
              : 1_000
          const params = coerceSqlParams(input["params"])
          const doc = findDb(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Database '${ref}' not found.`
            })
          }
          assertRsiDbAccessOrThrow(doc, caller)
          const sqlBytes = Buffer.byteLength(sql, "utf8")
          const parsed = parseAndSplitSqlStatements(sql)
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          const stmtKind =
            parsed.statements.length === 1
              ? classifyParsedSqlStatement(parsed.statements[0]!)
              : "forbidden"
          if (
            !admitDatabaseQuery({
              sqlBytes,
              stmtCount: parsed.statements.length,
              stmtKind,
              maxRows: Math.min(maxRows, DB_MAX_QUERY_ROWS)
            }) ||
            maxRows < 1 ||
            maxRows > DB_MAX_QUERY_ROWS
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "sql_tier_violation",
              message:
                "database.query permits exactly 1 read-only SELECT / WITH-SELECT / EXPLAIN statement (<= 64 KiB, max_rows 1..5000)."
            })
          }

          const dbFile = ensureInitializedSqliteFile(doc)
          const handle = new DatabaseSync(dbFile, { readOnly: true })
          try {
            handle.exec("PRAGMA trusted_schema = OFF;")
            handle.exec("PRAGMA query_only = ON;")
            const stmt = handle.prepare(parsed.statements[0]!.sql)
            const rawRows = stmt.all(...params) as Array<Record<string, unknown>>
            const truncated = rawRows.length > maxRows
            const boundedRows = truncated ? rawRows.slice(0, maxRows) : rawRows
            const columns =
              boundedRows.length > 0 ? Object.keys(boundedRows[0]!) : []
            const encodedBytes = Buffer.byteLength(JSON.stringify(boundedRows), "utf8")
            if (encodedBytes > DB_MAX_RESPONSE_BYTES) {
              throw new ActionInvokeError({
                status: 413,
                code: "invalid_input",
                message: `Query result (${encodedBytes} B) exceeds 1 MiB inline limit; narrow SELECT columns or LIMIT.`
              })
            }
            return {
              database_id: doc.databaseId,
              columns,
              rows: boundedRows,
              row_count: boundedRows.length,
              truncated
            }
          } catch (err) {
            if (err instanceof ActionInvokeError) throw err
            throw new ActionInvokeError({
              status: 400,
              code: "sql_error",
              message: err instanceof Error ? err.message : "Read-only SQL query failed."
            })
          } finally {
            handle.close()
          }
        })
    },
    {
      name: "openagents.database.execute",
      version: 1,
      description:
        "Atomically execute 1..100 parameterized DML statements (INSERT/UPDATE/DELETE) inside a single transaction (`ROLLBACK` on any failure).",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["database"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["database"] === "string" ? input["database"].trim() : ""
          const doc = findDb(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Database '${ref}' not found.`
            })
          }
          assertRsiDbAccessOrThrow(doc, caller)

          const batchItems: Array<{ readonly sql: string; readonly params: Array<SQLInputValue> }> = []
          let totalBytes = 0

          if (Array.isArray(input["statements"])) {
            for (const item of input["statements"]) {
              const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : {}
              const itemSql = typeof rec["sql"] === "string" ? rec["sql"] : ""
              totalBytes += Buffer.byteLength(itemSql, "utf8")
              const split = parseAndSplitSqlStatements(itemSql)
              if (!split.ok || split.statements.length !== 1) {
                throw new ActionInvokeError({
                  status: 400,
                  code: "invalid_input",
                  message: !split.ok
                    ? split.reason
                    : "Each entry in 'statements' must contain exactly 1 DML statement."
                })
              }
              const kind = classifyParsedSqlStatement(split.statements[0]!)
              if (kind !== "dml") {
                throw new ActionInvokeError({
                  status: 400,
                  code: "sql_tier_violation",
                  message: `database.execute permits DML (INSERT/UPDATE/DELETE) only; got '${kind}' (use database.migrate for DDL or database.query for SELECT).`
                })
              }
              batchItems.push({
                sql: split.statements[0]!.sql,
                params: coerceSqlParams(rec["params"])
              })
            }
          } else {
            const rawSql = typeof input["sql"] === "string" ? input["sql"] : ""
            totalBytes = Buffer.byteLength(rawSql, "utf8")
            const split = parseAndSplitSqlStatements(rawSql)
            if (!split.ok) {
              throw new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: split.reason
              })
            }
            const sharedParams = coerceSqlParams(input["params"])
            if (sharedParams.length > 0 && split.statements.length > 1) {
              throw new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "Use 'statements: [{ sql, params }]' when binding parameters across multiple statements."
              })
            }
            for (const stItem of split.statements) {
              const kind = classifyParsedSqlStatement(stItem)
              if (kind !== "dml") {
                throw new ActionInvokeError({
                  status: 400,
                  code: "sql_tier_violation",
                  message: `database.execute permits DML (INSERT/UPDATE/DELETE) only; got '${kind}'.`
                })
              }
              batchItems.push({ sql: stItem.sql, params: sharedParams })
            }
          }

          if (
            !admitDatabaseExecute({
              sqlBytes: totalBytes,
              stmtCount: batchItems.length,
              allDml: batchItems.length > 0,
              anyForbiddenOrDdl: false
            })
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "database.execute requires 1..100 DML statements totaling <= 64 KiB."
            })
          }

          const dbFile = ensureInitializedSqliteFile(doc)
          const handle = new DatabaseSync(dbFile)
          try {
            handle.exec("PRAGMA trusted_schema = OFF;")
            handle.exec("PRAGMA foreign_keys = ON;")
            handle.exec("PRAGMA busy_timeout = 2500;")
            handle.exec("BEGIN IMMEDIATE;")
            let totalChanges = 0
            let lastInsertRowid: number | bigint = 0
            try {
              for (const b of batchItems) {
                const res = handle.prepare(b.sql).run(...b.params)
                totalChanges += Number(res.changes)
                lastInsertRowid = res.lastInsertRowid
              }
              handle.exec("COMMIT;")
            } catch (execErr) {
              try {
                handle.exec("ROLLBACK;")
              } catch {
                // ignore rollback secondary error
              }
              throw new ActionInvokeError({
                status: 400,
                code: "sql_error",
                message: execErr instanceof Error ? execErr.message : "DML transaction failed and rolled back.",
                outcome: "not_started"
              })
            }
            doc.updatedAtMs = Date.now()
            return {
              database_id: doc.databaseId,
              statement_count: batchItems.length,
              changes: totalChanges,
              last_insert_rowid: Number(lastInsertRowid)
            }
          } finally {
            handle.close()
          }
        })
    },
    {
      name: "openagents.database.migrate",
      version: 1,
      description:
        "Apply an atomic, CAS-fenced schema migration (`expected_schema_version`) recorded in `_oa_migrations`.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["database", "migration_name", "sql", "expected_schema_version"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["database"] === "string" ? input["database"].trim() : ""
          const migrationName =
            typeof input["migration_name"] === "string" ? input["migration_name"].trim() : ""
          const rawSql = typeof input["sql"] === "string" ? input["sql"] : ""
          const expectedVer =
            typeof input["expected_schema_version"] === "number"
              ? Math.trunc(input["expected_schema_version"])
              : -1

          const doc = findDb(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Database '${ref}' not found.`
            })
          }
          assertRsiDbAccessOrThrow(doc, caller)
          if (migrationName.length === 0 || migrationName.length > 128) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'migration_name' must be 1..128 characters."
            })
          }

          const split = parseAndSplitSqlStatements(rawSql)
          if (!split.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: split.reason
            })
          }
          const kinds = split.statements.map(classifyParsedSqlStatement)
          const anyForbidden = kinds.some((k) => k === "forbidden")
          const allDdlOrDml =
            kinds.length > 0 && kinds.every((k) => k === "ddl" || k === "dml")
          const admission = admitDatabaseMigrate({
            sqlBytes: Buffer.byteLength(rawSql, "utf8"),
            stmtCount: split.statements.length,
            allDdlOrDml,
            anyForbidden,
            expectedVersion: expectedVer,
            currentVersion: doc.schemaVersion
          })
          if (admission === "conflict") {
            throw new ActionInvokeError({
              status: 409,
              code: "conflict",
              message: `Database schema version mismatch (expected ${expectedVer}, current ${doc.schemaVersion}).`,
              currentRevision: doc.schemaVersion
            })
          }
          if (admission !== "ok") {
            throw new ActionInvokeError({
              status: 400,
              code: "sql_tier_violation",
              message:
                "database.migrate requires 1..50 valid DDL/DML migration statements (CREATE/ALTER/DROP TABLE|INDEX|VIEW or seed DML, <= 64 KiB) with non-negative expected_schema_version."
            })
          }

          const sha256 = createHash("sha256").update(rawSql, "utf8").digest("hex")
          const nextVersion = doc.schemaVersion + 1
          const nowMs = Date.now()
          const dbFile = ensureInitializedSqliteFile(doc)
          const handle = new DatabaseSync(dbFile)
          try {
            handle.exec("PRAGMA trusted_schema = OFF;")
            handle.exec("PRAGMA foreign_keys = ON;")
            handle.exec("PRAGMA busy_timeout = 2500;")
            handle.exec("BEGIN IMMEDIATE;")
            try {
              for (const stItem of split.statements) {
                handle.exec(stItem.sql)
              }
              handle
                .prepare(
                  `INSERT INTO _oa_migrations (version, name, sha256, applied_at_ms)
                   VALUES (?, ?, ?, ?)`
                )
                .run(nextVersion, migrationName, sha256, nowMs)
              handle.exec("COMMIT;")
            } catch (migErr) {
              try {
                handle.exec("ROLLBACK;")
              } catch {
                // ignore
              }
              throw new ActionInvokeError({
                status: 400,
                code: "sql_error",
                message: migErr instanceof Error ? migErr.message : "Migration failed and rolled back.",
                outcome: "not_started"
              })
            }
            doc.schemaVersion = nextVersion
            doc.updatedAtMs = nowMs
            return {
              database: toPublicDbRecord(doc),
              migration: {
                version: nextVersion,
                name: migrationName,
                sha256,
                applied_at_ms: nowMs
              }
            }
          } finally {
            handle.close()
          }
        })
    },
    {
      name: "openagents.database.delete",
      version: 1,
      description: "Delete a workspace SQL database with CAS expected_schema_version.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["database", "expected_schema_version"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["database"] === "string" ? input["database"].trim() : ""
          const expectedVer =
            typeof input["expected_schema_version"] === "number"
              ? Math.trunc(input["expected_schema_version"])
              : -1
          const doc = findDb(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Database '${ref}' not found.`
            })
          }
          if (expectedVer !== doc.schemaVersion) {
            throw new ActionInvokeError({
              status: 409,
              code: "conflict",
              message: `Database schema version mismatch (expected ${expectedVer}, current ${doc.schemaVersion}).`,
              currentRevision: doc.schemaVersion
            })
          }
          const dbFile = resolveConfinedSqlitePath(doc)
          for (const suffix of ["", "-wal", "-shm"]) {
            try {
              fs.rmSync(`${dbFile}${suffix}`, { force: true })
            } catch {
              // ignore
            }
          }
          databases.delete(`${scope}:${scopeId}:${doc.databaseId}`)
          return { deleted: true, database_id: doc.databaseId }
        })
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    resolveDatabaseRecord: (scope, scopeId, slugOrId) => {
      const found = findDb(scope, scopeId, slugOrId)
      return found ? toPublicDbRecord(found) : undefined
    }
  }
}

export class WorkspaceDatabaseService extends Context.Service<
  WorkspaceDatabaseService,
  WorkspaceDatabaseServiceApi
>()("openagents/server/WorkspaceDatabaseService") {
  static readonly makeMemory = makeWorkspaceDatabaseServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceDatabaseService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      return makeWorkspaceDatabaseServiceImpl({ actionInvoke })
    })
  )
}
