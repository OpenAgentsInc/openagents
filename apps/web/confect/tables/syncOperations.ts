import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    operation: Schema.String,
    digest: Schema.String,
    responseJson: Schema.String,
    createdMs: Schema.Number,
  }),
)
  .index("by_account_op", ["accountId", "operation"])
  .index("by_created", ["createdMs"]);
