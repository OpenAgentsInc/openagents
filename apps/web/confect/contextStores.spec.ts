import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import contextChunksTable from "./_generated/tables/contextChunks";
import memoryStoreEntriesTable from "./_generated/tables/memoryStoreEntries";
import memoryStoreVersionsTable from "./_generated/tables/memoryStoreVersions";
import memoryStoresTable from "./_generated/tables/memoryStores";
import {
  ContextAuthorityTierSchema,
  ContextScopeSchema,
  ContextSourceKindSchema,
  MemoryActorTypeSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
  ResourceVisibilitySchema,
} from "./shared/protocolPrimitives";

export class MemoryStorePreconditionError extends Schema.TaggedError<
  MemoryStorePreconditionError,
  { readonly brand: unique symbol }
>()("MemoryStorePreconditionError", {
  code: Schema.Literals([
    "memory_path_conflict",
    "memory_precondition_failed",
    "memory_store_archived",
    "memory_store_not_found",
  ]),
  conflictingMemoryId: Schema.optional(Schema.String),
}) {}

/**
 * Server-internal Confect group for `/v1/memory_stores` (`memstore_`, `mem_`, `memver_`)
 * and `openagents.context.v1` (`contextChunks` ACL-filtered search & vector RAG).
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertMemoryStoreInternal",
      args: () => ({
        memoryStoreId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        name: Schema.String,
        description: Schema.String,
        metadata: Schema.optional(MetadataRecordSchema),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => memoryStoresTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "archiveMemoryStoreInternal",
      args: () => ({
        memoryStoreId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(memoryStoresTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listMemoryStoresByOwnerInternal",
      args: () => ({
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(memoryStoresTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "writeMemoryStoreEntryInternal",
      args: () => ({
        memoryStoreId: Schema.String,
        memoryId: Schema.String,
        versionId: Schema.String,
        path: Schema.String,
        content: Schema.String,
        contentSha256: Schema.String,
        sizeBytes: Schema.Number,
        createOnly: Schema.optional(Schema.Boolean),
        expectedContentSha256: Schema.optional(Schema.String),
        actorType: MemoryActorTypeSchema,
        actorId: Schema.String,
        sessionId: Schema.optional(Schema.String),
        apiKeyId: Schema.optional(Schema.String),
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          entry: memoryStoreEntriesTable.Doc,
          version: memoryStoreVersionsTable.Doc,
        }),
      error: () => MemoryStorePreconditionError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteMemoryStoreEntryInternal",
      args: () => ({
        memoryStoreId: Schema.String,
        memoryId: Schema.String,
        versionId: Schema.String,
        expectedContentSha256: Schema.optional(Schema.String),
        actorType: MemoryActorTypeSchema,
        actorId: Schema.String,
        sessionId: Schema.optional(Schema.String),
        apiKeyId: Schema.optional(Schema.String),
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(memoryStoreVersionsTable.Doc),
      error: () => MemoryStorePreconditionError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "redactMemoryVersionInternal",
      args: () => ({
        versionId: Schema.String,
        redactedByActorId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(memoryStoreVersionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listMemoryStoreEntriesInternal",
      args: () => ({
        memoryStoreId: Schema.String,
        pathPrefix: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(memoryStoreEntriesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listMemoryStoreVersionsInternal",
      args: () => ({
        memoryStoreId: Schema.String,
        memoryId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(memoryStoreVersionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertContextChunkInternal",
      args: () => ({
        chunkId: Schema.String,
        scope: ContextScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        visibility: ResourceVisibilitySchema,
        sourceKind: ContextSourceKindSchema,
        sourceId: Schema.String,
        sourceRevision: Schema.optional(Schema.String),
        mountId: Schema.optional(Schema.String),
        title: Schema.String,
        pathOrUrl: Schema.String,
        text: Schema.String,
        sha256: Schema.String,
        tokenCount: Schema.optional(Schema.Number),
        authorityTier: ContextAuthorityTierSchema,
        embedding: Schema.optional(Schema.Array(Schema.Number)),
        edgesJson: Schema.optional(Schema.String),
        updatedMs: Schema.Number,
      }),
      returns: () => contextChunksTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "searchContextChunksInternal",
      args: () => ({
        query: Schema.String,
        scope: ContextScopeSchema,
        ownerId: Schema.String,
        visibility: Schema.optional(ResourceVisibilitySchema),
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        sourceKind: Schema.optional(ContextSourceKindSchema),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(contextChunksTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listContextChunksInternal",
      args: () => ({
        scope: Schema.optional(ContextScopeSchema),
        ownerId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(contextChunksTable.Doc),
    }),
  );
