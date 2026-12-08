import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { ConversationAccessSchema } from "../shared/schemas";
import { AtifTraceSourceSchema } from "../shared/traces";

export default Table.make(() =>
  Schema.Struct({
    uploadId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    access: Schema.optional(ConversationAccessSchema),
    memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
    sourceHarness: Schema.optional(AtifTraceSourceSchema),
    externalSessionId: Schema.optional(Schema.String),
    project: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    tags: Schema.Array(Schema.String),
    totalChunks: Schema.Number,
    totalBytes: Schema.Number,
    expectedSha256: Schema.String,
    createdMs: Schema.Number,
    expiresMs: Schema.Number,
  }),
)
  .index("by_account_upload_id", ["accountId", "uploadId"])
  .index("by_expires", ["expiresMs"]);
