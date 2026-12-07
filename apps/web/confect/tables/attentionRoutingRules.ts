import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Persistent cross-project Global Attention Inbox routing rules (`arule_`, #14384/#14387).
 */
export default Table.make(() =>
  Schema.Struct({
    ruleId: Schema.String,
    accountId: Schema.String,
    senderPattern: Schema.String,
    subjectContains: Schema.optional(Schema.String),
    targetProjectId: Schema.String,
    targetConversationId: Schema.optional(Schema.String),
    autoInject: Schema.Boolean,
    enabled: Schema.Boolean,
    hitCount: Schema.Number,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_ruleId", ["ruleId"])
  .index("by_account_updated", ["accountId", "updatedMs"]);
