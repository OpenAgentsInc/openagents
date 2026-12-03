import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    projectId: Schema.String,
    teamMountId: Schema.String,
    enabled: Schema.Boolean,
    updatedByAccountId: Schema.String,
    updatedMs: Schema.Number,
  }),
)
  .index("by_project", ["projectId"])
  .index("by_project_mount", ["projectId", "teamMountId"]);
