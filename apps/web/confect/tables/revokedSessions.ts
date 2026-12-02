import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    sid: Schema.String,
    accountId: Schema.String,
    revokedAtMs: Schema.Number,
    reason: Schema.optional(Schema.String),
    expiresAtMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_sid", ["sid"])
  .index("by_account", ["accountId"])
  .index("by_revokedAt", ["revokedAtMs"]);
