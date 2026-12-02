import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  MemoryOpSchema,
  MemoryReasonSchema,
  MemoryScopeSchema,
  MemorySourceKindSchema,
} from "../shared/memory";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    sequence: Schema.Number,
    op: MemoryOpSchema,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String,
    key: Schema.String,
    text: Schema.String,
    redacted: Schema.Boolean,
    reason: MemoryReasonSchema,
    sourceKind: MemorySourceKindSchema,
    sourceRef: Schema.String,
    sourceConversationId: Schema.optional(Schema.String),
    sourceTurnId: Schema.optional(Schema.String),
    citationRef: Schema.optional(Schema.String),
    validFromMs: Schema.Number,
    validUntilMs: Schema.Number,
    contentDigest: Schema.String,
    previousDigest: Schema.String,
    digest: Schema.String,
    createdMs: Schema.Number,
  }),
)
  .index("by_account_scope_owner_seq", [
    "accountId",
    "scope",
    "ownerKey",
    "sequence",
  ])
  .index("by_account_key", ["accountId", "key"])
  .index("by_digest", ["digest"]);
