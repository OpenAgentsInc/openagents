import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    connected: Schema.Boolean,
    login: Schema.optional(Schema.String),
    scopes: Schema.Array(Schema.String),
    needsReauth: Schema.Boolean,
    updatedMs: Schema.Number,
  }),
).index("by_accountId", ["accountId"]);
