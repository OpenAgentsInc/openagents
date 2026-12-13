import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    grantId: Schema.String,
    buyerAccountId: Schema.String,
    leaseId: Schema.NullOr(Schema.String),
    parentModelMerkleRoot: Schema.NullOr(Schema.String),
    maxTotalDebitMicros: Schema.Number,
    remainingMicros: Schema.Number,
    maxPerBundleMicros: Schema.Number,
    issuedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_grantId", ["grantId"])
  .index("by_buyerAccountId", ["buyerAccountId", "expiresAtMs"]);
