import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ResourceOwnerScopeSchema,
  WorkspaceFileKindSchema,
} from "../shared/protocolPrimitives";

/**
 * Unified workspace, project, and session file objects (`file_` / `genf_`, `/v1/files`).
 */
export default Table.make(() =>
  Schema.Struct({
    fileId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    scopeSessionId: Schema.optional(Schema.String),
    kind: WorkspaceFileKindSchema,
    filename: Schema.String,
    mimeType: Schema.String,
    sizeBytes: Schema.Number,
    sha256: Schema.String,
    storageId: Schema.optional(Schema.String),
    extractedText: Schema.optional(Schema.String),
    tokenCount: Schema.optional(Schema.Number),
    cmkKeyId: Schema.optional(Schema.String),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    deletedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_fileId", ["fileId"])
  .index("by_owner_created", ["ownerScope", "ownerId", "createdMs"])
  .index("by_scopeSession", ["scopeSessionId", "createdMs"])
  .index("by_project", ["projectId", "createdMs"])
  .index("by_owner_sha256", ["ownerScope", "ownerId", "sha256"]);
