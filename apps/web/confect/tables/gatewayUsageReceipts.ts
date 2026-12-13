import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Metadata-only settled/failed inference request receipts for `/api/v1/usage/*`
 * (`#14710` GW-06 / `#14707` GW-03). Strictly zero prompt or output content.
 */
export default Table.make(() =>
  Schema.Struct({
    requestId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.NullOr(Schema.String),
    apiKeyId: Schema.NullOr(Schema.String),
    apiKeyLabel: Schema.NullOr(Schema.String),
    model: Schema.String,
    endpoint: Schema.String,
    status: Schema.Literals(["settled", "failed"]),
    promptTokens: Schema.Number,
    completionTokens: Schema.Number,
    cacheReadInputTokens: Schema.Number,
    cacheWriteInputTokens: Schema.Number,
    cacheReported: Schema.Boolean,
    billedCostUsdMicros: Schema.Number,
    listCostUsdMicros: Schema.Number,
    savedUsdMicros: Schema.Number,
    plane: Schema.NullOr(Schema.Literals([0, 1, 2, 3, 4])),
    atLevel: Schema.NullOr(Schema.Literals([1, 2, 3, 4])),
    modelMerkleRoot: Schema.NullOr(Schema.String),
    totalLatencyMs: Schema.Number,
    timeToFirstTokenMs: Schema.NullOr(Schema.Number),
    routingOverheadMs: Schema.NullOr(Schema.Number),
    experimentSlug: Schema.NullOr(Schema.String),
    experimentVariant: Schema.NullOr(Schema.String),
    taskBudgetId: Schema.NullOr(Schema.String),
    sellerAccountId: Schema.NullOr(Schema.String),
    createdAtMs: Schema.Number,
    completedAtMs: Schema.Number,
  }),
)
  .index("by_accountId_createdAt", ["accountId", "createdAtMs"])
  .index("by_requestId", ["requestId"]);
