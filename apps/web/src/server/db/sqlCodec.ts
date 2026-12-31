/**
 * Portable Convex/Confect <-> SQL Row Codec & Upsert Repository Helpers (`apps/web/src/server/db/sqlCodec.ts`).
 *
 * Bridges camelCase Effect Schema objects (`_id`, `_creationTime`, optional fields omitted when `null`,
 * required `NullOr` fields preserved as `null`, booleans `0/1` <-> `true/false`, `BIGINT` strings from
 * `PgWireClient` -> safe JS numbers, JSON-serialized arrays/structs) and snake_case SQL rows across
 * both `node:sqlite` and PostgreSQL 17.
 */
import {
  Db,
  type DbError,
  quoteIdentifierForDialect,
  type SqlDialect
} from "@openagentsinc/server-core/server"
import { Effect, Option, Schema } from "effect"
import {
  type ColumnDescriptor,
  mintRowIdForTable,
  type TableCatalogEntry
} from "./tableTypes.ts"

export class SqlRowCodecError extends Schema.TaggedError<SqlRowCodecError>()(
  "SqlRowCodecError",
  {
    code: Schema.Literals([
      "invalid_document",
      "invalid_number",
      "invalid_boolean",
      "invalid_json",
      "schema_validation_failed"
    ]),
    table: Schema.String,
    column: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface EncodeRowOptions {
  readonly dialect?: SqlDialect | undefined
  readonly nowMs?: number | undefined
}

export function getSqlColumnOrder(tableSpec: TableCatalogEntry): ReadonlyArray<string> {
  const cols: Array<string> = ["id"]
  if (tableSpec.hasDomainCreatedAtMs) {
    cols.push("_creation_time_ms")
  } else {
    cols.push("created_at_ms")
  }
  if (!tableSpec.hasDomainUpdatedAtMs) {
    cols.push("updated_at_ms")
  }
  for (const c of tableSpec.columns) {
    cols.push(c.sqlName)
  }
  return cols
}

function coerceSafeInteger(
  table: string,
  column: string,
  raw: unknown,
  roundFloats = false
): number {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      throw new SqlRowCodecError({
        code: "invalid_number",
        table,
        column,
        message: `Non-finite number in ${table}.${column}: ${String(raw)}`
      })
    }
    const normalized = roundFloats ? Math.round(raw) : raw
    if (!Number.isSafeInteger(normalized)) {
      throw new SqlRowCodecError({
        code: "invalid_number",
        table,
        column,
        message: `Expected safe integer in ${table}.${column}, got ${String(raw)}`
      })
    }
    return normalized === 0 ? 0 : normalized
  }
  if (typeof raw === "bigint") {
    const n = Number(raw)
    if (!Number.isSafeInteger(n)) {
      throw new SqlRowCodecError({
        code: "invalid_number",
        table,
        column,
        message: `BigInt exceeds safe integer range in ${table}.${column}: ${raw.toString(10)}`
      })
    }
    return n
  }
  if (typeof raw === "string" && /^-?\d+(?:\.0+)?$/.test(raw.trim())) {
    const n = Number(raw.trim())
    if (!Number.isSafeInteger(n)) {
      throw new SqlRowCodecError({
        code: "invalid_number",
        table,
        column,
        message: `BIGINT string exceeds safe integer range in ${table}.${column}: ${raw}`
      })
    }
    return n === 0 ? 0 : n
  }
  throw new SqlRowCodecError({
    code: "invalid_number",
    table,
    column,
    message: `Invalid integer value in ${table}.${column}: ${String(raw)}`
  })
}

function coerceFloatNumber(table: string, column: string, raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw === 0 ? 0 : raw
  }
  if (typeof raw === "bigint") {
    return Number(raw)
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const n = Number(raw.trim())
    if (Number.isFinite(n)) {
      return n === 0 ? 0 : n
    }
  }
  throw new SqlRowCodecError({
    code: "invalid_number",
    table,
    column,
    message: `Invalid float value in ${table}.${column}: ${String(raw)}`
  })
}

function coerceBooleanFromSql(table: string, column: string, raw: unknown): boolean {
  if (typeof raw === "boolean") return raw
  if (raw === 1 || raw === 1n || raw === "1" || raw === "t" || raw === "true" || raw === "TRUE") {
    return true
  }
  if (raw === 0 || raw === 0n || raw === "0" || raw === "f" || raw === "false" || raw === "FALSE") {
    return false
  }
  throw new SqlRowCodecError({
    code: "invalid_boolean",
    table,
    column,
    message: `Invalid boolean value in ${table}.${column}: ${String(raw)}`
  })
}

function encodeScalarColumn(
  table: string,
  colSpec: ColumnDescriptor,
  raw: unknown,
  dialect: SqlDialect | undefined
): unknown {
  if (raw === undefined || raw === null) {
    if (!colSpec.isOptional && !colSpec.isNullable) {
      throw new SqlRowCodecError({
        code: "invalid_document",
        table,
        column: colSpec.camelName,
        message: `Missing required non-null field "${colSpec.camelName}" on table "${table}".`
      })
    }
    return null
  }

  switch (colSpec.kind) {
    case "text": {
      if (typeof raw !== "string") {
        throw new SqlRowCodecError({
          code: "invalid_document",
          table,
          column: colSpec.camelName,
          message: `Expected string for ${table}.${colSpec.camelName}, got ${typeof raw}`
        })
      }
      return raw
    }
    case "bigint":
      return coerceSafeInteger(table, colSpec.camelName, raw, false)
    case "float":
      return coerceFloatNumber(table, colSpec.camelName, raw)
    case "boolean": {
      if (typeof raw !== "boolean") {
        throw new SqlRowCodecError({
          code: "invalid_boolean",
          table,
          column: colSpec.camelName,
          message: `Expected boolean for ${table}.${colSpec.camelName}, got ${typeof raw}`
        })
      }
      return dialect === "sqlite" ? (raw ? 1 : 0) : raw
    }
    case "json": {
      try {
        return JSON.stringify(raw)
      } catch (cause) {
        throw new SqlRowCodecError({
          code: "invalid_json",
          table,
          column: colSpec.camelName,
          message: `Failed JSON-encoding ${table}.${colSpec.camelName}: ${String(cause)}`,
          cause
        })
      }
    }
  }
}

function decodeScalarColumn(
  table: string,
  colSpec: ColumnDescriptor,
  raw: unknown
): { readonly omit: true } | { readonly omit: false; readonly value: unknown } {
  if (raw === undefined || raw === null) {
    if (colSpec.isOptional) {
      return { omit: true }
    }
    if (colSpec.isNullable) {
      return { omit: false, value: null }
    }
    throw new SqlRowCodecError({
      code: "invalid_document",
      table,
      column: colSpec.sqlName,
      message: `Unexpected NULL in required SQL column ${table}.${colSpec.sqlName}`
    })
  }

  switch (colSpec.kind) {
    case "text":
      return { omit: false, value: typeof raw === "string" ? raw : String(raw) }
    case "bigint":
      return { omit: false, value: coerceSafeInteger(table, colSpec.sqlName, raw, false) }
    case "float":
      return { omit: false, value: coerceFloatNumber(table, colSpec.sqlName, raw) }
    case "boolean":
      return { omit: false, value: coerceBooleanFromSql(table, colSpec.sqlName, raw) }
    case "json": {
      if (typeof raw === "string") {
        try {
          return { omit: false, value: JSON.parse(raw) as unknown }
        } catch (cause) {
          throw new SqlRowCodecError({
            code: "invalid_json",
            table,
            column: colSpec.sqlName,
            message: `Invalid JSON in ${table}.${colSpec.sqlName}: ${String(cause)}`,
            cause
          })
        }
      }
      if (typeof raw === "object") {
        return { omit: false, value: structuredClone(raw) }
      }
      throw new SqlRowCodecError({
        code: "invalid_json",
        table,
        column: colSpec.sqlName,
        message: `Expected JSON string or object in ${table}.${colSpec.sqlName}, got ${typeof raw}`
      })
    }
  }
}

/**
 * Encodes a Convex/Confect camelCase document (`{ _id?, _creationTime?, ...fields }`)
 * into a flat snake_case SQL column map ready for `INSERT` / `ON CONFLICT (id) DO UPDATE`.
 */
export function encodeRowForSql(
  tableSpec: TableCatalogEntry,
  doc: Readonly<Record<string, unknown>>,
  options?: EncodeRowOptions | undefined
): Record<string, unknown> {
  const fallbackNowMs = options?.nowMs ?? 0
  const rawId = doc["_id"] ?? doc["id"]
  const resolvedId =
    typeof rawId === "string" && rawId.length > 0
      ? rawId
      : mintRowIdForTable(tableSpec, fallbackNowMs)

  const rawCreationTime = doc["_creationTime"]
  const creationTimeMs =
    rawCreationTime !== undefined && rawCreationTime !== null
      ? coerceSafeInteger(tableSpec.confectName, "_creationTime", rawCreationTime, true)
      : tableSpec.hasDomainCreatedAtMs && typeof doc["createdAtMs"] === "number"
        ? Math.round(doc["createdAtMs"])
        : Math.round(fallbackNowMs)

  const out: Record<string, unknown> = {
    id: resolvedId
  }

  if (tableSpec.hasDomainCreatedAtMs) {
    out["_creation_time_ms"] = creationTimeMs
  } else {
    out["created_at_ms"] = creationTimeMs
  }

  if (!tableSpec.hasDomainUpdatedAtMs) {
    let resolvedUpdatedMs = creationTimeMs
    for (const candidate of tableSpec.updatedFallbackFields) {
      const v = doc[candidate]
      if (typeof v === "number" && Number.isFinite(v)) {
        resolvedUpdatedMs = Math.round(v)
        break
      }
    }
    out["updated_at_ms"] = resolvedUpdatedMs
  }

  for (const colSpec of tableSpec.columns) {
    out[colSpec.sqlName] = encodeScalarColumn(
      tableSpec.confectName,
      colSpec,
      doc[colSpec.camelName],
      options?.dialect
    )
  }

  return out
}

/**
 * Decodes a snake_case SQL row (`node:sqlite` or `PgWireClient`) back into a
 * Convex/Confect camelCase document (`{ _id, _creationTime, ...fields }`).
 */
export function decodeRowFromSql<Doc extends Record<string, unknown> = Record<string, unknown>>(
  tableSpec: TableCatalogEntry,
  sqlRow: Readonly<Record<string, unknown>>
): Doc {
  const rawId = sqlRow["id"]
  if (typeof rawId !== "string" || rawId.length === 0) {
    throw new SqlRowCodecError({
      code: "invalid_document",
      table: tableSpec.sqlName,
      column: "id",
      message: `Missing string primary key "id" in SQL row for ${tableSpec.sqlName}`
    })
  }

  const rawCreationMs = tableSpec.hasDomainCreatedAtMs
    ? (sqlRow["_creation_time_ms"] ?? sqlRow["created_at_ms"])
    : sqlRow["created_at_ms"]

  const creationTimeMs = coerceSafeInteger(
    tableSpec.sqlName,
    tableSpec.hasDomainCreatedAtMs ? "_creation_time_ms" : "created_at_ms",
    rawCreationMs,
    false
  )

  const doc: Record<string, unknown> = {
    _id: rawId,
    _creationTime: creationTimeMs
  }

  for (const colSpec of tableSpec.columns) {
    const decoded = decodeScalarColumn(tableSpec.sqlName, colSpec, sqlRow[colSpec.sqlName])
    if (!decoded.omit) {
      doc[colSpec.camelName] = decoded.value
    }
  }

  return doc as Doc
}

export const validateAndEncodeRowForSql = Effect.fn("SqlCodec.validateAndEncodeRowForSql")(
  function* (
    tableSpec: TableCatalogEntry,
    rawDoc: unknown,
    options?: EncodeRowOptions | undefined
  ) {
    const validated = yield* Schema.decodeUnknownEffect(tableSpec.docSchema)(rawDoc).pipe(
      Effect.mapError(
        (cause) =>
          new SqlRowCodecError({
            code: "schema_validation_failed",
            table: tableSpec.confectName,
            message: `Schema validation failed for ${tableSpec.confectName}: ${String(cause)}`,
            cause
          })
      )
    )
    return yield* Effect.try({
      try: () =>
        encodeRowForSql(
          tableSpec,
          validated as Readonly<Record<string, unknown>>,
          options
        ),
      catch: (cause) =>
        cause instanceof SqlRowCodecError
          ? cause
          : new SqlRowCodecError({
              code: "invalid_document",
              table: tableSpec.confectName,
              message: String(cause),
              cause
            })
    })
  }
)

export const decodeAndValidateRowFromSql = Effect.fn("SqlCodec.decodeAndValidateRowFromSql")(
  function* <Doc extends Record<string, unknown> = Record<string, unknown>>(
    tableSpec: TableCatalogEntry,
    sqlRow: Readonly<Record<string, unknown>>
  ) {
    const decoded = yield* Effect.try({
      try: () => decodeRowFromSql<Doc>(tableSpec, sqlRow),
      catch: (cause) =>
        cause instanceof SqlRowCodecError
          ? cause
          : new SqlRowCodecError({
              code: "invalid_document",
              table: tableSpec.sqlName,
              message: String(cause),
              cause
            })
    })
    const verified = yield* Schema.decodeUnknownEffect(tableSpec.docSchema)(decoded).pipe(
      Effect.mapError(
        (cause) =>
          new SqlRowCodecError({
            code: "schema_validation_failed",
            table: tableSpec.confectName,
            message: `Decoded SQL row failed schema validation for ${tableSpec.confectName}: ${String(cause)}`,
            cause
          })
      )
    )
    return verified as Doc
  }
)

/**
 * Compiles a portable `INSERT INTO "<table>" (...) VALUES (?, ...) ON CONFLICT ("id") DO UPDATE SET ...`
 * statement valid identically on both `node:sqlite` and PostgreSQL 17.
 */
export function buildUpsertRowSql(
  tableSpec: TableCatalogEntry,
  encodedRow: Readonly<Record<string, unknown>>,
  dialect: SqlDialect
): { readonly sql: string; readonly params: ReadonlyArray<unknown> } {
  const q = (ident: string) => quoteIdentifierForDialect(dialect, ident)
  const orderedCols = getSqlColumnOrder(tableSpec)
  const colList = orderedCols.map(q).join(", ")
  const placeholders = orderedCols.map(() => "?").join(", ")
  const updateAssignments = orderedCols
    .filter((c) => c !== "id")
    .map((c) => `${q(c)} = EXCLUDED.${q(c)}`)
    .join(", ")

  const params = orderedCols.map((c) => encodedRow[c] ?? null)
  const sql = `INSERT INTO ${q(tableSpec.sqlName)} (${colList}) VALUES (${placeholders}) ON CONFLICT (${q("id")}) DO UPDATE SET ${updateAssignments}`
  return { sql, params }
}

/**
 * Compiles a multi-row batched `INSERT INTO "<table>" (...) VALUES (...), (...) ON CONFLICT ("id") DO UPDATE SET ...`
 * statement respecting SQLite (`32,766`) and PostgreSQL (`65,535`) bind-parameter limits.
 */
export function buildBatchedUpsertRowsSql(
  tableSpec: TableCatalogEntry,
  encodedRows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  dialect: SqlDialect
): { readonly sql: string; readonly params: ReadonlyArray<unknown> } {
  const q = (ident: string) => quoteIdentifierForDialect(dialect, ident)
  const orderedCols = getSqlColumnOrder(tableSpec)
  const colList = orderedCols.map(q).join(", ")
  const singleTuple = `(${orderedCols.map(() => "?").join(", ")})`
  const tuples = encodedRows.map(() => singleTuple).join(", ")
  const updateAssignments = orderedCols
    .filter((c) => c !== "id")
    .map((c) => `${q(c)} = EXCLUDED.${q(c)}`)
    .join(", ")

  const params: Array<unknown> = []
  for (const row of encodedRows) {
    for (const c of orderedCols) {
      params.push(row[c] ?? null)
    }
  }
  const sql = `INSERT INTO ${q(tableSpec.sqlName)} (${colList}) VALUES ${tuples} ON CONFLICT (${q("id")}) DO UPDATE SET ${updateAssignments}`
  return { sql, params }
}

export const upsertDocument = Effect.fn("SqlCodec.upsertDocument")(function* (
  tableSpec: TableCatalogEntry,
  doc: Readonly<Record<string, unknown>>
) {
  const db = yield* Db
  const encoded = yield* validateAndEncodeRowForSql(tableSpec, doc)
  const built = buildUpsertRowSql(tableSpec, encoded, db.dialect)
  yield* db.exec(built.sql, built.params, { role: "write" })
  return String(encoded["id"])
})

export const findDocumentById = Effect.fn("SqlCodec.findDocumentById")(function* <
  Doc extends Record<string, unknown> = Record<string, unknown>
>(
  tableSpec: TableCatalogEntry,
  id: string
): Effect.fn.Return<Option.Option<Doc>, DbError | SqlRowCodecError, Db> {
  const db = yield* Db
  const q = db.quoteIdent
  const rows = yield* db.query<Record<string, unknown>>(
    `SELECT * FROM ${q(tableSpec.sqlName)} WHERE ${q("id")} = ? LIMIT 1`,
    [id]
  )
  const first = rows[0]
  if (!first) {
    return Option.none()
  }
  const decoded = yield* decodeAndValidateRowFromSql<Doc>(tableSpec, first)
  return Option.some(decoded)
})
