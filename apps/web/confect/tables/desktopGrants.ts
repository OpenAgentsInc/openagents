import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { DesktopHostRightSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    grantId: Schema.String,
    epoch: Schema.Number,
    rights: Schema.Array(DesktopHostRightSchema),
    workspaceRoots: Schema.Array(Schema.String),
    issuedMs: Schema.Number,
    expiresMs: Schema.Number,
    revokedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_account_host_epoch", ["accountId", "hostId", "epoch"])
  .index("by_grantId", ["grantId"]);
