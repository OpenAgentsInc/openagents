import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    grantId: Schema.String,
    execId: Schema.String,
    action: Schema.String,
    command: Schema.String,
    cwd: Schema.String,
    outcome: Schema.String,
    refusalCode: Schema.String,
    exitCode: Schema.NullOr(Schema.Number),
    durationMs: Schema.NullOr(Schema.Number),
    createdMs: Schema.Number,
  }),
)
  .index("by_account_time", ["accountId", "createdMs"])
  .index("by_createdMs", ["createdMs"]);
