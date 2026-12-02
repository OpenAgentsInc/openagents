import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    connectorId: Schema.String,
    projectId: Schema.String,
    connectorSlug: Schema.String,
    name: Schema.String,
    category: Schema.String,
    description: Schema.String,
    enabled: Schema.Boolean,
    configJson: Schema.String,
    connectedMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_connectorId", ["connectorId"])
  .index("by_project_slug", ["projectId", "connectorSlug"])
  .index("by_project", ["projectId", "updatedMs"]);
