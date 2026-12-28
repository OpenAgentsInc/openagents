/**
 * Machine-Readable 63-Table Catalog & Topological Dependency Graph (`apps/web/src/server/db/tableCatalog.ts`).
 *
 * Maps every Confect camelCase table (`apps/web/confect/tables/*.ts`, 63 tables, 205 B-tree indexes)
 * to its canonical Effuse SQL snake_case table, column codecs, foreign keys, and import order.
 */
import { DOMAIN_TABLES_PART1 } from "./catalogDomainsPart1.ts"
import { DOMAIN_TABLES_PART2 } from "./catalogDomainsPart2.ts"
import { DOMAIN_TABLES_PART3 } from "./catalogDomainsPart3.ts"
import type {
  DomainMigrationGroupId,
  IndexDescriptor,
  TableCatalogEntry
} from "./tableTypes.ts"

export const CORE_INFRA_SQL_TABLES = ["storage_blobs", "daily_credit_rollups"] as const
export type CoreInfraSqlTableName = (typeof CORE_INFRA_SQL_TABLES)[number]

export const CORE_INFRA_SQL_INDEXES = [
  "idx_storage_blobs_account_created",
  "idx_storage_blobs_expires_at",
  "idx_daily_credit_rollups_day_model"
] as const

export const TABLE_CATALOG: ReadonlyArray<TableCatalogEntry> = [
  ...DOMAIN_TABLES_PART1,
  ...DOMAIN_TABLES_PART2,
  ...DOMAIN_TABLES_PART3
]

const byConfect = new Map<string, TableCatalogEntry>()
const bySql = new Map<string, TableCatalogEntry>()
const byDomain = new Map<DomainMigrationGroupId, Array<TableCatalogEntry>>()

for (const entry of TABLE_CATALOG) {
  if (byConfect.has(entry.confectName)) {
    throw new TypeError(`Duplicate Confect table in TABLE_CATALOG: ${entry.confectName}`)
  }
  if (bySql.has(entry.sqlName)) {
    throw new TypeError(`Duplicate SQL table in TABLE_CATALOG: ${entry.sqlName}`)
  }
  byConfect.set(entry.confectName, entry)
  bySql.set(entry.sqlName, entry)
  const list = byDomain.get(entry.domain) ?? []
  list.push(entry)
  byDomain.set(entry.domain, list)
}

export const TABLE_CATALOG_BY_CONFECT_NAME: ReadonlyMap<string, TableCatalogEntry> = byConfect
export const TABLE_CATALOG_BY_SQL_NAME: ReadonlyMap<string, TableCatalogEntry> = bySql

export function getTablesForDomain(
  domain: DomainMigrationGroupId
): ReadonlyArray<TableCatalogEntry> {
  return byDomain.get(domain) ?? []
}

export function getTableByConfectName(confectName: string): TableCatalogEntry | undefined {
  return byConfect.get(confectName)
}

export function getTableBySqlName(sqlName: string): TableCatalogEntry | undefined {
  return bySql.get(sqlName)
}

export const ALL_DOMAIN_SQL_INDEXES: ReadonlyArray<
  IndexDescriptor & { readonly sqlTableName: string; readonly confectTableName: string }
> = TABLE_CATALOG.flatMap((t) =>
  t.indexes.map((ix) => ({
    ...ix,
    sqlTableName: t.sqlName,
    confectTableName: t.confectName
  }))
)

/**
 * Deterministic topological parent-before-child ordering for importing / truncating all 63 tables.
 * Guarantees foreign-key parents (`conversations`, `atif_trace_uploads`) always precede children
 * (`turns`, `turn_events`, `stream_deltas`, `atif_trace_upload_chunks`).
 */
export const TOPOLOGICAL_IMPORT_TABLES: ReadonlyArray<TableCatalogEntry> = (() => {
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: Array<TableCatalogEntry> = []

  const visit = (entry: TableCatalogEntry): void => {
    if (visited.has(entry.sqlName)) return
    if (visiting.has(entry.sqlName)) {
      throw new TypeError(`Cyclic FK dependency detected at table ${entry.sqlName}`)
    }
    visiting.add(entry.sqlName)
    for (const fk of entry.foreignKeys) {
      const parent = bySql.get(fk.targetSqlTable)
      if (parent) {
        visit(parent)
      }
    }
    visiting.delete(entry.sqlName)
    visited.add(entry.sqlName)
    ordered.push(entry)
  }

  for (const entry of TABLE_CATALOG) {
    visit(entry)
  }
  return ordered
})()
