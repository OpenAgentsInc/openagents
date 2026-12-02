import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { AccountPreferencesSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    email: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String),
    avatarUrl: Schema.optional(Schema.String),
    workosOrgId: Schema.optional(Schema.String),
    preferences: Schema.optional(AccountPreferencesSchema),
    updatedMs: Schema.Number,
  }),
)
  .index("by_accountId", ["accountId"])
  .index("by_email", ["email"]);
