import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { EnvironmentRepoSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    envId: Schema.String,
    teamId: Schema.optional(Schema.String),
    name: Schema.String,
    description: Schema.String,
    image: Schema.String,
    repos: Schema.Array(EnvironmentRepoSchema),
    setupCommand: Schema.String,
    isDefault: Schema.Boolean,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account_envId", ["accountId", "envId"])
  .index("by_account_default", ["accountId", "isDefault"])
  .index("by_team", ["teamId", "updatedMs"]);
