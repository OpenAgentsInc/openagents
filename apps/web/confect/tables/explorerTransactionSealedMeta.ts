import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    metaId: Schema.String,
    txId: Schema.String,
    settlementAnchorKey: Schema.String,
    ownerActorKey: Schema.String,
    ownerAccountId: Schema.NullOr(Schema.String),
    ownerPubkeyHex: Schema.NullOr(Schema.String),
    blindSaltHex: Schema.String,
    sealedPayloadCiphertext: Schema.String,
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_metaId", ["metaId"])
  .index("by_txId", ["txId"])
  .index("by_ownerAccountId_createdAt", ["ownerAccountId", "createdAtMs"])
  .index("by_ownerPubkeyHex_createdAt", ["ownerPubkeyHex", "createdAtMs"])
  .index("by_ownerActorKey_createdAt", ["ownerActorKey", "createdAtMs"]);
