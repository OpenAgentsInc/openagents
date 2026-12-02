import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Strictly server-internal table holding encrypted GitHub access tokens.
 * Never exposed via any public query.
 */
export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    tokenEnc: Schema.String,
    keyVersion: Schema.String,
    expiresAtMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number,
  }),
).index("by_accountId", ["accountId"]);
