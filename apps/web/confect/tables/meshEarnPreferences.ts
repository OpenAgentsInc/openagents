import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Per-account Model Mesh Earn Mode preferences (#14625).
 *
 * Persists owner-first `both_me_first` mode and 5 workload class toggles
 * (`pirate`, `pylon`, `wizard`, `rogue`, `builder`) synced to paired Desktop hosts.
 */
export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    enabled: Schema.Boolean,
    mode: Schema.Literals([
      "only_me",
      "both_me_first",
      "dedicated",
      "overnight_bare",
    ]),
    classes: Schema.Struct({
      pirate: Schema.Boolean,
      pylon: Schema.Boolean,
      wizard: Schema.Boolean,
      rogue: Schema.Boolean,
      builder: Schema.Boolean,
    }),
    updatedAtMs: Schema.Number,
  }),
).index("by_accountId", ["accountId"]);
