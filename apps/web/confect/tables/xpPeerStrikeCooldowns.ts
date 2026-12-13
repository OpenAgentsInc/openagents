import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    providerPubkey: Schema.String,
    strikes: Schema.Number,
    lastStrikeAtMs: Schema.Number,
    cooldownUntilMs: Schema.Number,
    lastReason: Schema.String,
    lastVerdictId: Schema.String,
  }),
)
  .index("by_providerPubkey", ["providerPubkey"])
  .index("by_cooldownUntilMs", ["cooldownUntilMs"]);
