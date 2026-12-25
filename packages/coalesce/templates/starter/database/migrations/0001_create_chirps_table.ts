import { Migration } from "@openagentsinc/coalesce/server"
import { Effect } from "effect"

/**
 * Forward-only Coalesce migration (`coalesce migrate` + `schema:dump` + `coax compat`).
 */
export const createChirpsTable = Migration.define({
  id: "0001_create_chirps_table",
  up: (db) =>
    Effect.gen(function* () {
      yield* db.exec(`
        CREATE TABLE IF NOT EXISTS chirps (
          id TEXT PRIMARY KEY NOT NULL,
          author_id TEXT NOT NULL,
          author_handle TEXT NOT NULL,
          body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 280),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `)
      yield* db.exec(`
        CREATE INDEX IF NOT EXISTS idx_chirps_created_cursor
          ON chirps (created_at DESC, id DESC);
      `)
    })
})
