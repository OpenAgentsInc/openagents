import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    withheldCount: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
).index("by_accountId", ["accountId"]);
