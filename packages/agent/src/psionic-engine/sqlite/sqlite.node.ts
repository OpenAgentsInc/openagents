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
import { isNetworkFilesystemPath } from "./migrations.ts"

export const driverName: "bun" | "node" = "node"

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
