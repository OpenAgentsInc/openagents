import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  MemoryFactStateSchema,
  MemoryReasonSchema,
  MemoryScopeSchema,
  MemorySourceKindSchema,
} from "../shared/memory";

export default Table.make(() =>
  Schema.Struct({
    factId: Schema.String,
    accountId: Schema.String,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String,
    key: Schema.String,
    version: Schema.Number,
    text: Schema.String,
    state: MemoryFactStateSchema,
    reason: MemoryReasonSchema,
    eventSeq: Schema.Number,
    supersededBySeq: Schema.optional(Schema.Number),
    sourceKind: MemorySourceKindSchema,
    sourceRef: Schema.String,
    sourceConversationId: Schema.optional(Schema.String),
    sourceTurnId: Schema.optional(Schema.String),
    citationRef: Schema.optional(Schema.String),
    validFromMs: Schema.Number,
    validUntilMs: Schema.Number,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account_scope_owner_key", [
    "accountId",
    "scope",
    "ownerKey",
    "key",
  ])
  .index("by_account_scope_owner_state", [
    "accountId",
    "scope",
    "ownerKey",
    "state",
  ])
  .index("by_account_updated", ["accountId", "updatedMs"]);
