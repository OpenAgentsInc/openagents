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
import { isNetworkFilesystemPath } from "./migrations.ts"

export const driverName: "bun" | "node" = "bun"

export interface SqliteDriverConfig {
  readonly filename: string
  readonly readonly?: boolean | undefined
  readonly disableWAL?: boolean | undefined
}

// Opening the database falls back from WAL to DELETE on network filesystems or WAL lock errors.
export const sqliteLayer = (config: SqliteDriverConfig): Layer.Layer<SqlClient.SqlClient> => {
  const disableWAL =
    config.disableWAL ??
    (config.filename !== ":memory:" && isNetworkFilesystemPath(config.filename))
  const baseLayer = SqliteClient.layer({ ...config, disableWAL })
  const resilientLayer =
    disableWAL || config.readonly === true
      ? baseLayer
      : baseLayer.pipe(
          Layer.catchTag("SqlError", () =>
            SqliteClient.layer({ ...config, disableWAL: true })
          )
        )
  return Layer.orDie(resilientLayer)
}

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
