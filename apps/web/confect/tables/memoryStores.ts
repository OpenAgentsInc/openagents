import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  MemoryStoreStatusSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Durable multi-session memory stores (`memstore_`, `/v1/memory_stores` &
 * `openagents.agent.managed.v1.MemoryStore`).
 */
export default Table.make(() =>
  Schema.Struct({
    memoryStoreId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    name: Schema.String,
    description: Schema.String,
    totalBytes: Schema.Number,
    memoryCount: Schema.Number,
    status: MemoryStoreStatusSchema,
    metadata: Schema.optional(MetadataRecordSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    archivedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_memoryStoreId", ["memoryStoreId"])
  .index("by_owner", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_owner_name", ["ownerScope", "ownerId", "name"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"]);
