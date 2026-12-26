import { Migration } from "@openagentsinc/effuse/server"

/**
 * Forward-only Effuse SQL migration (`effuse migrate` & `effuse migrate:fresh`).
 */
export const createChirpsTable = Migration.define({
  id: "0001_create_chirps",
  up: (schema) =>
    schema.createTable("chirps", (t) => {
      t.string("id", 64).primary()
      t.string("author_id", 64).notNull()
      t.string("author_handle", 64).notNull()
      t.string("body", 280).notNull()
      t.timestampsUtc()
      t.compositeIndex("idx_chirps_created_cursor", [
        { column: "created_at", direction: "desc" },
        { column: "id", direction: "desc" }
      ])
    })
})
