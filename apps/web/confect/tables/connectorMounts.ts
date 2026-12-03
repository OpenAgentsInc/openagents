import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const ConnectorMountScopeSchema = Schema.Literals([
  "account",
  "team",
  "project",
]);

export const ConnectorMountVisibilitySchema = Schema.Literals([
  "private",
  "team",
  "public",
]);

export const ConnectorMountAccessModeSchema = Schema.Literals([
  "read_only",
  "approval_gated_write",
  "read_write",
]);

export const ConnectorMountSyncStatusSchema = Schema.Literals([
  "idle",
  "syncing",
  "synced",
  "error",
]);

export default Table.make(() =>
  Schema.Struct({
    mountId: Schema.String,
    targetScope: ConnectorMountScopeSchema,
    targetId: Schema.String,
    connectionId: Schema.String,
    provider: Schema.String,
    alias: Schema.String,
    displayName: Schema.String,
    visibility: ConnectorMountVisibilitySchema,
    accessMode: ConnectorMountAccessModeSchema,
    enabled: Schema.Boolean,
    resourceFilterJson: Schema.String,
    syncCursor: Schema.optional(Schema.String),
    syncStatus: Schema.optional(ConnectorMountSyncStatusSchema),
    lastSyncedMs: Schema.optional(Schema.Number),
    syncedFileCount: Schema.optional(Schema.Number),
    syncError: Schema.optional(Schema.String),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_mountId", ["mountId"])
  .index("by_target", ["targetScope", "targetId", "updatedMs"])
  .index("by_connectionId", ["connectionId"])
  .index("by_target_alias", ["targetScope", "targetId", "alias"])
  .index("by_target_visibility", ["targetScope", "targetId", "visibility"]);
