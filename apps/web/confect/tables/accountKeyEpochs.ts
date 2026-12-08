import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    epoch: Schema.Number,
    minWriteEpoch: Schema.Number,
    prevEpochHash: Schema.String,
    epochDirectoryJson: Schema.String,
    epochHistoryBoxEnc: Schema.optional(Schema.String),
    directorySig: Schema.String,
    createdByDeviceId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
  }),
)
  .index("by_account", ["accountId"])
  .index("by_account_epoch", ["accountId", "epoch"]);
