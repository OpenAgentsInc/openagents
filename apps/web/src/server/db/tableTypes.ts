/**
 * Canonical Table & Column Metadata Types + Gap G5 Prefixed ID Minter (`apps/web/src/server/db/tableTypes.ts`).
 *
 * Preserves 100% of legacy Convex base32 `_id` strings verbatim on imported rows
 * while minting sortable `<prefix>_<12hexTimestampMs><16hexRand>` IDs on new rows.
 */
import { randomBytes } from "node:crypto"
import { Inflector } from "@openagentsinc/server-core/server"
import { Schema } from "effect"

export type DomainMigrationGroupId =
  | "d1_accounts_billing_teams"
  | "d2_e2ee_kms_cloud_mirror"
  | "d3_conversations_turns_snapshots_shares"
  | "d4_desktop_fleet_exec"
  | "d5_gateway_mesh_fleet"
  | "d6_explorer_ledger"
  | "d7_agents_projects_vaults"
  | "d8_memory_traces"

export type SqlColumnKind = "text" | "bigint" | "float" | "boolean" | "json"

export interface ColumnDescriptor {
  readonly camelName: string
  readonly sqlName: string
  readonly kind: SqlColumnKind
  readonly isOptional: boolean
  readonly isNullable: boolean
  readonly isBlobStorageRef: boolean
}

export interface IndexDescriptor {
  readonly confectName: string
  readonly sqlName: string
  readonly confectColumns: ReadonlyArray<string>
  readonly sqlColumns: ReadonlyArray<string>
  readonly unique: boolean
}

export interface ForeignKeyDescriptor {
  readonly sqlColumns: ReadonlyArray<string>
  readonly targetSqlTable: string
  readonly targetSqlColumns: ReadonlyArray<string>
  readonly onDelete: "CASCADE" | "SET NULL" | "RESTRICT"
}

export interface TableCatalogEntry {
  readonly confectName: string
  readonly sqlName: string
  readonly domain: DomainMigrationGroupId
  readonly idPrefix: string
  readonly hasDomainCreatedAtMs: boolean
  readonly hasDomainUpdatedAtMs: boolean
  readonly updatedFallbackFields: ReadonlyArray<string>
  readonly columns: ReadonlyArray<ColumnDescriptor>
  readonly columnByCamel: ReadonlyMap<string, ColumnDescriptor>
  readonly columnBySql: ReadonlyMap<string, ColumnDescriptor>
  readonly indexes: ReadonlyArray<IndexDescriptor>
  readonly uniqueConstraints: ReadonlyArray<ReadonlyArray<string>>
  readonly foreignKeys: ReadonlyArray<ForeignKeyDescriptor>
  readonly fieldsSchema: Schema.Struct<any>
  readonly docSchema: Schema.Codec<Record<string, unknown>, Record<string, unknown>, never, never>
}

export interface ColumnDefInput {
  readonly camelName: string
  readonly kind: SqlColumnKind
  readonly isOptional?: boolean | undefined
  readonly isNullable?: boolean | undefined
  readonly isBlobStorageRef?: boolean | undefined
}

export interface IndexDefInput {
  readonly confectName: string
  readonly confectColumns: ReadonlyArray<string>
  readonly unique?: boolean | undefined
}

export interface TableDefInput {
  readonly sqlName: string
  readonly confectName?: string | undefined
  readonly domain: DomainMigrationGroupId
  readonly idPrefix: string
  readonly columns: ReadonlyArray<ColumnDefInput>
  readonly indexes: ReadonlyArray<IndexDefInput>
  readonly uniqueConstraints?: ReadonlyArray<ReadonlyArray<string>> | undefined
  readonly foreignKeys?: ReadonlyArray<ForeignKeyDescriptor> | undefined
  readonly fieldsSchema: Schema.Struct<any>
}

export function buildSqlIndexName(sqlTableName: string, confectIndexName: string): string {
  const shortTable = sqlTableName.replace(
    /^explorer_transaction_sealed_meta$/,
    "explorer_tx_sealed_meta"
  )
  const stripped = confectIndexName.replace(/^by_/, "")
  const snaked = Inflector.snakeCase(stripped)
  const candidate = `idx_${shortTable}_${snaked}`
  if (candidate.length <= 63) {
    return candidate
  }
  return candidate.slice(0, 63).replace(/_+$/, "")
}

export const col = {
  text: (
    camelName: string,
    opts?: {
      readonly optional?: boolean
      readonly nullable?: boolean
      readonly blobRef?: boolean
    }
  ): ColumnDefInput => ({
    camelName,
    kind: "text",
    isOptional: opts?.optional ?? false,
    isNullable: opts?.nullable ?? false,
    isBlobStorageRef: opts?.blobRef ?? false
  }),
  bigint: (
    camelName: string,
    opts?: { readonly optional?: boolean; readonly nullable?: boolean }
  ): ColumnDefInput => ({
    camelName,
    kind: "bigint",
    isOptional: opts?.optional ?? false,
    isNullable: opts?.nullable ?? false
  }),
  float: (
    camelName: string,
    opts?: { readonly optional?: boolean; readonly nullable?: boolean }
  ): ColumnDefInput => ({
    camelName,
    kind: "float",
    isOptional: opts?.optional ?? false,
    isNullable: opts?.nullable ?? false
  }),
  bool: (
    camelName: string,
    opts?: { readonly optional?: boolean; readonly nullable?: boolean }
  ): ColumnDefInput => ({
    camelName,
    kind: "boolean",
    isOptional: opts?.optional ?? false,
    isNullable: opts?.nullable ?? false
  }),
  json: (
    camelName: string,
    opts?: { readonly optional?: boolean; readonly nullable?: boolean }
  ): ColumnDefInput => ({
    camelName,
    kind: "json",
    isOptional: opts?.optional ?? false,
    isNullable: opts?.nullable ?? false
  })
} as const

export const idx = (
  confectName: string,
  confectColumns: ReadonlyArray<string>,
  options?: { readonly unique?: boolean | undefined }
): IndexDefInput => ({
  confectName,
  confectColumns,
  ...(options?.unique !== undefined ? { unique: options.unique } : {})
})

const UPDATED_FALLBACK_CANDIDATES = [
  "updatedAtMs",
  "updatedMs",
  "completedAtMs",
  "completedMs",
  "completedAt",
  "settledAtMs",
  "checkedAtMs",
  "lastSeenMs",
  "lastUsedAtMs",
  "lastSyncMs",
  "lastActiveMs",
  "uploadedMs",
  "revokedAtMs",
  "receivedMs",
  "issuedMs",
  "issuedAtMs",
  "joinedMs",
  "requestedAt",
  "createdAtMs",
  "createdMs",
  "createdAt"
] as const

export function defineTableCatalogEntry(input: TableDefInput): TableCatalogEntry {
  const confectName = input.confectName ?? Inflector.camelCase(input.sqlName)
  const columns: Array<ColumnDescriptor> = input.columns.map((c) => ({
    camelName: c.camelName,
    sqlName: Inflector.snakeCase(c.camelName),
    kind: c.kind,
    isOptional: c.isOptional ?? false,
    isNullable: c.isNullable ?? false,
    isBlobStorageRef: c.isBlobStorageRef ?? false
  }))

  const columnByCamel = new Map<string, ColumnDescriptor>()
  const columnBySql = new Map<string, ColumnDescriptor>()
  for (const c of columns) {
    columnByCamel.set(c.camelName, c)
    columnBySql.set(c.sqlName, c)
  }

  const hasDomainCreatedAtMs = columnBySql.has("created_at_ms")
  const hasDomainUpdatedAtMs = columnBySql.has("updated_at_ms")

  const updatedFallbackFields = UPDATED_FALLBACK_CANDIDATES.filter((cand) =>
    columnByCamel.has(cand)
  )

  const indexes: Array<IndexDescriptor> = input.indexes.map((ix) => ({
    confectName: ix.confectName,
    sqlName: buildSqlIndexName(input.sqlName, ix.confectName),
    confectColumns: ix.confectColumns,
    sqlColumns: ix.confectColumns.map((colCamel) => {
      const desc = columnByCamel.get(colCamel)
      return desc ? desc.sqlName : Inflector.snakeCase(colCamel)
    }),
    unique: ix.unique ?? false
  }))

  const docSchema = Schema.Struct({
    _id: Schema.String,
    _creationTime: Schema.Number,
    ...input.fieldsSchema.fields
  }) as unknown as Schema.Codec<Record<string, unknown>, Record<string, unknown>, never, never>

  return {
    confectName,
    sqlName: input.sqlName,
    domain: input.domain,
    idPrefix: input.idPrefix,
    hasDomainCreatedAtMs,
    hasDomainUpdatedAtMs,
    updatedFallbackFields,
    columns,
    columnByCamel,
    columnBySql,
    indexes,
    uniqueConstraints: input.uniqueConstraints ?? [],
    foreignKeys: input.foreignKeys ?? [],
    fieldsSchema: input.fieldsSchema,
    docSchema
  }
}

/**
 * Mints a lexicographically time-sortable prefixed primary key (`<prefix>_<12hexMs><16hexRand>`)
 * for newly inserted Effuse rows (Gap G5). Existing Convex base32 `_id` values pass through
 * verbatim without rewriting.
 */
export function mintPrefixedId(
  prefix: string,
  nowMs: number,
  entropyHex?: string | undefined
): string {
  const clampedMs = Math.max(0, Math.min(0xffffffffffff, Math.trunc(nowMs)))
  const tsHex = clampedMs.toString(16).padStart(12, "0")
  const randHex =
    entropyHex && /^[0-9a-f]{16}$/i.test(entropyHex)
      ? entropyHex.toLowerCase()
      : randomBytes(8).toString("hex")
  const cleanPrefix = prefix.replace(/[^a-z0-9]/gi, "").toLowerCase() || "row"
  return `${cleanPrefix}_${tsHex}${randHex}`
}

export function mintRowIdForTable(
  table: Pick<TableCatalogEntry, "idPrefix">,
  nowMs: number,
  entropyHex?: string | undefined
): string {
  return mintPrefixedId(table.idPrefix, nowMs, entropyHex)
}
