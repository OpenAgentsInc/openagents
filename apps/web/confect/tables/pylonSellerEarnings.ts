import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Verified Pylon Compute Seller per-settled-token USD earnings ledger (`/api/mesh/seller/earnings`, `#14710` GW-06).
 */
export default Table.make(() =>
  Schema.Struct({
    earningId: Schema.String,
    sellerAccountId: Schema.String,
    requestId: Schema.String,
    model: Schema.String,
    modelMerkleRoot: Schema.NullOr(Schema.String),
    tokensServed: Schema.Number,
    earnedUsdMicros: Schema.Number,
    settledAtMs: Schema.Number,
  }),
).index("by_sellerAccountId_settledAt", ["sellerAccountId", "settledAtMs"]);
