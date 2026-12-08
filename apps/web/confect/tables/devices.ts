import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { E2eeDeviceStatusSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    deviceId: Schema.String,
    name: Schema.String,
    platform: Schema.String,
    kemPublicKeyB64: Schema.optional(Schema.String),
    sigPublicKeyB64: Schema.optional(Schema.String),
    status: Schema.optional(E2eeDeviceStatusSchema),
    approvedByDeviceId: Schema.optional(Schema.String),
    approvalSig: Schema.optional(Schema.String),
    lastCommittedDeviceOpSeq: Schema.optional(Schema.Number),
    /** Permanent revocation tombstone — NEVER pruned. */
    revokedAtMs: Schema.optional(Schema.Number),
    lastSyncMs: Schema.Number,
    createdMs: Schema.Number,
  }),
)
  .index("by_account", ["accountId"])
  .index("by_account_device", ["accountId", "deviceId"])
  .index("by_account_status", ["accountId", "status"]);
