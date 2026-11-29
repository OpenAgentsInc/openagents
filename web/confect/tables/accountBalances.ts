import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    paidMsat: Schema.Number,
    promoMicros: Schema.Number,
    promoNearestExpiryMs: Schema.NullOr(Schema.Number),
    updatedMs: Schema.Number,
  }),
).index("by_accountId", ["accountId"]);
