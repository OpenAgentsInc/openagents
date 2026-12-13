import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Per-request quality scores & deterministic pass/fail feedback (`POST /api/v1/feedback`, `#14711` GW-07).
 */
export default Table.make(() =>
  Schema.Struct({
    feedbackId: Schema.String,
    accountId: Schema.String,
    requestId: Schema.String,
    score: Schema.Number,
    passed: Schema.NullOr(Schema.Boolean),
    comment: Schema.NullOr(Schema.String),
    experimentSlug: Schema.NullOr(Schema.String),
    experimentVariant: Schema.NullOr(Schema.String),
    createdAtMs: Schema.Number,
  }),
)
  .index("by_accountId_createdAt", ["accountId", "createdAtMs"])
  .index("by_requestId", ["requestId"]);
