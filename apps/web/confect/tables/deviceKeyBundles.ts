import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { E2eeBundleTargetKindSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    epoch: Schema.Number,
    targetId: Schema.String,
    targetKind: Schema.optional(E2eeBundleTargetKindSchema),
    wrappedKeyEnvelopeB64: Schema.String,
    createdByDeviceId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account_epoch", ["accountId", "epoch"])
  .index("by_account_epoch_target", ["accountId", "epoch", "targetId"])
  .index("by_account_target", ["accountId", "targetId"]);
