import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Atomic per-task USD micro-budgets (`/api/v1/keys/:id/task-budgets`, `#14711` GW-07).
 */
export default Table.make(() =>
  Schema.Struct({
    budgetId: Schema.String,
    accountId: Schema.String,
    keyId: Schema.String,
    label: Schema.String,
    capUsdMicros: Schema.Number,
    spentUsdMicros: Schema.Number,
    reservedUsdMicros: Schema.Number,
    status: Schema.Literals(["open", "closed"]),
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
    closedAtMs: Schema.NullOr(Schema.Number),
  }),
)
  .index("by_budgetId", ["budgetId"])
  .index("by_accountId", ["accountId"])
  .index("by_accountId_keyId", ["accountId", "keyId"]);
