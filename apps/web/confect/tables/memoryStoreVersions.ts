import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  MemoryActorTypeSchema,
  MemoryVersionOperationSchema,
} from "../shared/protocolPrimitives";

/**
 * Immutable change snapshots (`memver_`, `/v1/memory_stores/{id}/memory_versions`)
 * supporting cryptographic redaction while preserving actor provenance.
 */
export default Table.make(() =>
  Schema.Struct({
    versionId: Schema.String,
    memoryStoreId: Schema.String,
    memoryId: Schema.String,
    operation: MemoryVersionOperationSchema,
    path: Schema.optional(Schema.String),
    content: Schema.optional(Schema.String),
    contentSha256: Schema.optional(Schema.String),
    sizeBytes: Schema.optional(Schema.Number),
    actorType: MemoryActorTypeSchema,
    actorId: Schema.String,
    sessionId: Schema.optional(Schema.String),
    apiKeyId: Schema.optional(Schema.String),
    redactedAtMs: Schema.optional(Schema.Number),
    redactedByActorId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
  }),
)
  .index("by_versionId", ["versionId"])
  .index("by_store_created", ["memoryStoreId", "createdMs"])
  .index("by_memory_created", ["memoryId", "createdMs"])
  .index("by_store_session", ["memoryStoreId", "sessionId", "createdMs"]);
