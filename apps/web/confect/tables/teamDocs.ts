import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { TeamDocAccessSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    docId: Schema.String,
    teamId: Schema.String,
    title: Schema.String,
    access: TeamDocAccessSchema,
    memberAccountIds: Schema.Array(Schema.String),
    docJson: Schema.String,
    version: Schema.Number,
    archived: Schema.optional(Schema.Boolean),
    createdByAccountId: Schema.String,
    updatedByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_docId", ["docId"])
  .index("by_team_updated", ["teamId", "updatedMs"]);
