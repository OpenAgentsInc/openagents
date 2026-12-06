import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { ResourceVisibilitySchema } from "../shared/protocolPrimitives";
import {
  LibraryCommentSchema,
  LibraryItemKindSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    itemId: Schema.String,
    projectId: Schema.String,
    kind: LibraryItemKindSchema,
    folder: Schema.String,
    title: Schema.String,
    mimeType: Schema.String,
    content: Schema.String,
    summary: Schema.String,
    sourceConversationId: Schema.optional(Schema.String),
    sourceTurnId: Schema.optional(Schema.String),
    sourceWorkflowRunId: Schema.optional(Schema.String),
    revision: Schema.optional(Schema.Number),
    mcpAppMetaJson: Schema.optional(Schema.String),
    linkedInteractionIds: Schema.optional(Schema.Array(Schema.String)),
    linkedWorkItemIds: Schema.optional(Schema.Array(Schema.String)),
    visibility: Schema.optional(ResourceVisibilitySchema),
    storageId: Schema.optional(Schema.String),
    byteLength: Schema.optional(Schema.Number),
    fileName: Schema.optional(Schema.String),
    pinned: Schema.Boolean,
    comments: Schema.Array(LibraryCommentSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_itemId", ["itemId"])
  .index("by_project", ["projectId", "updatedMs"]);
