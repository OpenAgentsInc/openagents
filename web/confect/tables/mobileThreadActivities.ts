import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { NotificationActivityPhaseSchema } from "../shared/notifications";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    conversationId: Schema.String,
    projectId: Schema.optional(Schema.String),
    threadTitle: Schema.String,
    projectTitle: Schema.optional(Schema.String),
    phase: NotificationActivityPhaseSchema,
    status: Schema.String,
    detail: Schema.optional(Schema.String),
    deepLink: Schema.String,
    turnId: Schema.optional(Schema.String),
    updatedMs: Schema.Number,
  }),
)
  .index("by_account", ["accountId", "updatedMs"])
  .index("by_account_conv", ["accountId", "conversationId"])
  .index("by_updatedMs", ["updatedMs"]);
