/**
 * Bun `#sqlite` conditional driver over `@effect/sql-sqlite-bun` (`bun:sqlite`).
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/database/sqlite.bun.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import * as SqliteClient from "@effect/sql-sqlite-bun/SqliteClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as SqlClient from "effect/sql/SqlClient"

export const driverName: "bun" | "node" = "bun"

export interface SqliteDriverConfig {
  readonly filename: string
  readonly readonly?: boolean | undefined
  readonly disableWAL?: boolean | undefined
}

// Opening the database only fails on an unreadable/corrupt file or lock held past busyTimeout.
export const sqliteLayer = (
  config: SqliteDriverConfig
): Layer.Layer<SqlClient.SqlClient> => Layer.orDie(SqliteClient.layer(config))

const decodeBunSqliteError = Schema.decodeUnknownOption(
  Schema.Struct({
    errno: Schema.Number
  })
)

export const resultCode = (cause: unknown): number | undefined =>
  decodeBunSqliteError(cause).pipe(
    Option.map((error) => error.errno),
    Option.getOrUndefined
  )
