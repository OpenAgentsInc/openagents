import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ContextAuthorityTierSchema,
  ContextScopeSchema,
  ContextSourceKindSchema,
  ResourceVisibilitySchema,
} from "../shared/protocolPrimitives";

/**
 * Unified `openagents.context.v1` (`NIP-CTX`) retrieval chunks with ACL-filtered
 * full-text BM25 (`searchIndex`) and 1536-dim semantic (`vectorIndex`) indexes.
 */
export default Table.make(() =>
  Schema.Struct({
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
)
  .index("by_chunkId", ["chunkId"])
  .index("by_scope_owner", ["scope", "ownerId", "updatedMs"])
  .index("by_source", ["sourceKind", "sourceId"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"])
  .searchIndex("by_text", {
    searchField: "text",
    filterFields: [
      "scope",
      "ownerId",
      "visibility",
      "projectId",
      "teamId",
      "sourceKind",
    ],
  })
  .vectorIndex("by_embedding", {
    vectorField: "embedding",
    dimensions: 1536,
    filterFields: ["scope", "ownerId", "visibility", "projectId", "teamId"],
  });
