import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Global monthly Swarm Seeding Pro USD credit budget & disbursement tracker (#14534).
 *
 * Acts as the hard financial circuit breaker (`disbursedMicros <= budgetMicros`)
 * so promotional Pro credit grants never create unbounded USD liability.
 */
export default Table.make(() =>
  Schema.Struct({
    monthKey: Schema.String,
    budgetMicros: Schema.Number,
    disbursedMicros: Schema.Number,
    grantCount: Schema.Number,
    status: Schema.Literals(["open", "settled", "paused"]),
    updatedMs: Schema.Number,
  }),
).index("by_monthKey", ["monthKey"]);
