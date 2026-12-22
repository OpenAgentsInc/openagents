import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    authorPubkey: Schema.String,
    actorKey: Schema.String,
    heldMsat: Schema.Number,
    pendingSweepMsat: Schema.Number,
    lifetimeAccruedMsat: Schema.Number,
    lifetimeSweptSats: Schema.Number,
    sweptReplayKeysJson: Schema.String,
    lastReceiptId: Schema.NullOr(Schema.String),
    lastSweepTxId: Schema.NullOr(Schema.String),
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_authorPubkey", ["authorPubkey"])
  .index("by_actorKey", ["actorKey"])
  .index("by_heldMsat", ["heldMsat", "updatedAtMs"]);
