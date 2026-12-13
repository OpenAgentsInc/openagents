import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    challengeId: Schema.String,
    challengeNonce: Schema.String,
    accountId: Schema.String,
    seederPubkey: Schema.String,
    btmh: Schema.String,
    piecesRoot: Schema.String,
    totalBlocks: Schema.Number,
    blockIndices: Schema.Array(Schema.Number),
    epoch: Schema.String,
    issuedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
    consumed: Schema.Boolean,
  }),
)
  .index("by_challengeId", ["challengeId"])
  .index("by_accountId", ["accountId", "issuedAtMs"])
  .index("by_expiresAtMs", ["expiresAtMs"]);
