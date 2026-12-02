import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { TeamRoleSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    teamId: Schema.String,
    accountId: Schema.String,
    role: TeamRoleSchema,
    email: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String),
    joinedMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_team", ["teamId", "joinedMs"])
  .index("by_account", ["accountId", "joinedMs"])
  .index("by_team_account", ["teamId", "accountId"]);
