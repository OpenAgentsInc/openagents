import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    peerId: Schema.String,
    prefixHashes: Schema.Array(Schema.String),
    seq: Schema.Number,
    issuedAtMs: Schema.Number,
    ttlMs: Schema.Number,
    signatureValid: Schema.Boolean,
    updatedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
  }),
)
  .index("by_peerId", ["peerId"])
  .index("by_expiresAtMs", ["expiresAtMs"]);
