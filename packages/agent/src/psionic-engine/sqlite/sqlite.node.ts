/**
 * Node.js `#sqlite` conditional driver over `@effect/sql-sqlite-node` (`node:sqlite`).
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/database/sqlite.node.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as SqlClient from "effect/sql/SqlClient"

export const driverName: "bun" | "node" = "node"

export interface SqliteDriverConfig {
  readonly filename: string
  readonly readonly?: boolean | undefined
  readonly disableWAL?: boolean | undefined
}

// Opening the database only fails on an unreadable/corrupt file or lock held past busyTimeout.
export const sqliteLayer = (
  config: SqliteDriverConfig
): Layer.Layer<SqlClient.SqlClient> => Layer.orDie(SqliteClient.layer(config))

// node:sqlite errors carry SQLite's extended result code in `errcode` alongside `ERR_SQLITE_ERROR`.
const decodeNodeSqliteError = Schema.decodeUnknownOption(
  Schema.Struct({
    code: Schema.Literal("ERR_SQLITE_ERROR"),
    errcode: Schema.Number
  })
)

export const resultCode = (cause: unknown): number | undefined =>
  decodeNodeSqliteError(cause).pipe(
    Option.map((error) => error.errcode),
    Option.getOrUndefined
  )
