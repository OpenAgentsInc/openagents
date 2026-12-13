import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    epochId: Schema.String,
    status: Schema.Literals(["active", "retired"]),
    createdAtMs: Schema.Number,
    retiredAtMs: Schema.NullOr(Schema.Number),
    promptDigests: Schema.Array(Schema.String),
    epochSecret: Schema.NullOr(Schema.String),
    prompts: Schema.NullOr(Schema.Array(Schema.String)),
  }),
)
  .index("by_epochId", ["epochId"])
  .index("by_status", ["status", "createdAtMs"]);
