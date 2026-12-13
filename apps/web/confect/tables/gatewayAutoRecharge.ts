import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Prepaid USD auto-recharge preferences per account (`/api/v1/account/auto-recharge`, `#14707` GW-03).
 */
export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    enabled: Schema.Boolean,
    thresholdUsdMicros: Schema.Number,
    rechargeAmountUsdMicros: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
).index("by_accountId", ["accountId"]);
