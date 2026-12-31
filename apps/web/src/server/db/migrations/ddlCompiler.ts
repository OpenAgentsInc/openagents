/**
 * Portable Dual-Dialect SQL DDL Compiler (`apps/web/src/server/db/migrations/ddlCompiler.ts`).
 *
 * Emits standard ANSI/SQL-92 DDL (`TEXT`, `BIGINT`, `DOUBLE PRECISION`, `BOOLEAN`,
 * composite `UNIQUE (...)`, `FOREIGN KEY (...) REFERENCES ... ON DELETE CASCADE`, and
 * `CREATE [UNIQUE] INDEX IF NOT EXISTS`) that executes identically on both `node:sqlite`
 * (`PRAGMA foreign_keys = ON`) and PostgreSQL 17 with deterministic migration checksums.
 */
import type { MigrationSchemaBuilder } from "@openagentsinc/server-core/server"
import type { SqlColumnKind, TableCatalogEntry } from "../tableTypes.ts"

function q(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`
}

function portableSqlType(kind: SqlColumnKind): string {
  switch (kind) {
    case "text":
      return "TEXT"
    case "bigint":
      return "BIGINT"
    case "float":
      return "DOUBLE PRECISION"
    case "boolean":
      return "BOOLEAN"
    case "json":
      return "TEXT"
  }
}

export function compileDomainTableDdlStatements(
  entry: TableCatalogEntry
): ReadonlyArray<string> {
  const colDefs: Array<string> = [`${q("id")} TEXT PRIMARY KEY NOT NULL`]

  if (entry.hasDomainCreatedAtMs) {
    colDefs.push(`${q("_creation_time_ms")} BIGINT NOT NULL`)
  } else {
    colDefs.push(`${q("created_at_ms")} BIGINT NOT NULL`)
  }

  if (!entry.hasDomainUpdatedAtMs) {
    colDefs.push(`${q("updated_at_ms")} BIGINT NOT NULL`)
  }

  for (const col of entry.columns) {
    const nullability = !col.isOptional && !col.isNullable ? " NOT NULL" : ""
    colDefs.push(`${q(col.sqlName)} ${portableSqlType(col.kind)}${nullability}`)
  }

  for (const uniqCols of entry.uniqueConstraints) {
    colDefs.push(`UNIQUE (${uniqCols.map(q).join(", ")})`)
  }

  for (const fk of entry.foreignKeys) {
    colDefs.push(
      `FOREIGN KEY (${fk.sqlColumns.map(q).join(", ")}) REFERENCES ${q(fk.targetSqlTable)} (${fk.targetSqlColumns.map(q).join(", ")}) ON DELETE ${fk.onDelete}`
    )
  }

  const stmts: Array<string> = [
    `CREATE TABLE IF NOT EXISTS ${q(entry.sqlName)} (${colDefs.join(", ")})`
  ]

  for (const ix of entry.indexes) {
    const uniqueKw = ix.unique ? "UNIQUE " : ""
    const colsSql = ix.sqlColumns.map((c) => `${q(c)} ASC`).join(", ")
    stmts.push(
      `CREATE ${uniqueKw}INDEX IF NOT EXISTS ${q(ix.sqlName)} ON ${q(entry.sqlName)} (${colsSql})`
    )
  }

  return stmts
}

export function applyDomainTablesToMigration(
  schema: MigrationSchemaBuilder,
  entries: ReadonlyArray<TableCatalogEntry>
): MigrationSchemaBuilder {
  let builder = schema
  for (const entry of entries) {
    for (const stmt of compileDomainTableDdlStatements(entry)) {
      builder = builder.raw(stmt)
    }
  }
  return builder
}

/**
 * Produces a topologically ordered, dual-dialect (`node:sqlite` + PostgreSQL 17)
 * `schema.sql` dump combining `_effuse_migrations`, core tables, all 63 domain tables
 * (parents strictly before `ON DELETE CASCADE` children), all 208 indexes, and exact
 * Effuse `_effuse_migrations` ledger rows.
 */
export function buildCanonicalSchemaSqlDump(params: {
  readonly orderedEntries: ReadonlyArray<TableCatalogEntry>
  readonly ledgerRows: ReadonlyArray<{
    readonly id: string
    readonly batch: number
    readonly checksum: string
    readonly applied_at: string
  }>
}): string {
  const lines: Array<string> = [
    `CREATE TABLE IF NOT EXISTS "_effuse_migrations" ("id" VARCHAR(191) PRIMARY KEY, "batch" INTEGER NOT NULL, "checksum" VARCHAR(64) NOT NULL, "applied_at" VARCHAR(64) NOT NULL);`,
    `CREATE TABLE IF NOT EXISTS "storage_blobs" ("blob_id" TEXT PRIMARY KEY NOT NULL, "disk" TEXT NOT NULL, "object_key" TEXT NOT NULL UNIQUE, "account_id" TEXT, "content_type" TEXT NOT NULL, "byte_length" BIGINT NOT NULL, "sha256" TEXT NOT NULL, "created_at_ms" BIGINT NOT NULL, "expires_at_ms" BIGINT);`,
    `CREATE TABLE IF NOT EXISTS "daily_credit_rollups" ("day_utc" TEXT NOT NULL, "account_id" TEXT NOT NULL, "model" TEXT NOT NULL, "kind" TEXT NOT NULL, "amount_micros" BIGINT NOT NULL DEFAULT 0, "turn_count" BIGINT NOT NULL DEFAULT 0, "updated_at_ms" BIGINT NOT NULL, PRIMARY KEY ("day_utc", "account_id", "model", "kind"));`
  ]

  const indexStatements: Array<string> = [
    `CREATE INDEX IF NOT EXISTS "idx_storage_blobs_account_created" ON "storage_blobs" ("account_id" ASC, "created_at_ms" ASC);`,
    `CREATE INDEX IF NOT EXISTS "idx_storage_blobs_expires_at" ON "storage_blobs" ("expires_at_ms" ASC);`,
    `CREATE INDEX IF NOT EXISTS "idx_daily_credit_rollups_day_model" ON "daily_credit_rollups" ("day_utc" ASC, "model" ASC);`
  ]

  for (const entry of params.orderedEntries) {
    const stmts = compileDomainTableDdlStatements(entry)
    for (const s of stmts) {
      if (s.startsWith("CREATE TABLE")) {
        lines.push(`${s};`)
      } else {
        indexStatements.push(`${s};`)
      }
    }
  }

  lines.push(...indexStatements)

  const esc = (s: string) => `'${s.replace(/'/g, "''")}'`
  for (const r of params.ledgerRows) {
    lines.push(
      `INSERT INTO "_effuse_migrations" ("id", "batch", "checksum", "applied_at") VALUES (${esc(r.id)}, ${Number(r.batch)}, ${esc(r.checksum)}, ${esc(r.applied_at)});`
    )
  }

  return `${lines.join("\n")}\n`
}

