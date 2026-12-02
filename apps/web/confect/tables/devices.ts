import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    deviceId: Schema.String,
    name: Schema.String,
    platform: Schema.String,
    lastSyncMs: Schema.Number,
    createdMs: Schema.Number,
  }),
)
  .index("by_account", ["accountId"])
  .index("by_account_device", ["accountId", "deviceId"]);
