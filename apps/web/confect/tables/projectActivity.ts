import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { ProjectActivityActionSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    projectId: Schema.String,
    teamId: Schema.optional(Schema.String),
    actorAccountId: Schema.String,
    action: ProjectActivityActionSchema,
    summary: Schema.String,
    createdMs: Schema.Number,
  }),
)
  .index("by_project", ["projectId", "createdMs"])
  .index("by_team", ["teamId", "createdMs"]);
