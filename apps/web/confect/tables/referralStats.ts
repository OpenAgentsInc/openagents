import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    code: Schema.String,
    vanityHandle: Schema.optional(Schema.String),
    pendingCount: Schema.Number,
    activatedCount: Schema.Number,
    earnedMicros: Schema.Number,
    kickbackMicros: Schema.Number,
    updatedMs: Schema.Number,
  }),
).index("by_accountId", ["accountId"]);
