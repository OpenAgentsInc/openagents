import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    ownerAccountId: Schema.String,
    keyEpoch: Schema.Number,
    wrappedKeyBase64Url: Schema.String,
    ivBase64Url: Schema.String,
    prfSaltBase64Url: Schema.String,
    credentialId: Schema.optional(Schema.String),
    updatedAtMs: Schema.Number,
  }),
).index("by_owner", ["ownerAccountId"]);
