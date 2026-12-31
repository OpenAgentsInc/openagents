/**
 * `0001_core_storage_and_rollups` — Core Effuse Infrastructure Tables for `apps/web`:
 *   - `storage_blobs`: Canonical SQL registry replacing Convex `Id("_storage")`
 *   - `daily_credit_rollups`: Pre-aggregated daily `(day_utc, account_id, model, kind)` ledger rollups
 */
import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"

export const migration0001CoreStorageAndRollups: MigrationDefinition = Migration.define({
  id: "0001_core_storage_and_rollups",
  up: (schema) =>
    schema
      .raw(
        `CREATE TABLE IF NOT EXISTS "storage_blobs" ("blob_id" TEXT PRIMARY KEY NOT NULL, "disk" TEXT NOT NULL, "object_key" TEXT NOT NULL UNIQUE, "account_id" TEXT, "content_type" TEXT NOT NULL, "byte_length" BIGINT NOT NULL, "sha256" TEXT NOT NULL, "created_at_ms" BIGINT NOT NULL, "expires_at_ms" BIGINT)`
      )
      .raw(
        `CREATE INDEX IF NOT EXISTS "idx_storage_blobs_account_created" ON "storage_blobs" ("account_id" ASC, "created_at_ms" ASC)`
      )
      .raw(
        `CREATE INDEX IF NOT EXISTS "idx_storage_blobs_expires_at" ON "storage_blobs" ("expires_at_ms" ASC)`
      )
      .raw(
        `CREATE TABLE IF NOT EXISTS "daily_credit_rollups" ("day_utc" TEXT NOT NULL, "account_id" TEXT NOT NULL, "model" TEXT NOT NULL, "kind" TEXT NOT NULL, "amount_micros" BIGINT NOT NULL DEFAULT 0, "turn_count" BIGINT NOT NULL DEFAULT 0, "updated_at_ms" BIGINT NOT NULL, PRIMARY KEY ("day_utc", "account_id", "model", "kind"))`
      )
      .raw(
        `CREATE INDEX IF NOT EXISTS "idx_daily_credit_rollups_day_model" ON "daily_credit_rollups" ("day_utc" ASC, "model" ASC)`
      )
})
