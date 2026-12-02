import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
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
