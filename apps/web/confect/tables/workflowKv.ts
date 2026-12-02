import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Transactional durable key-value store shared across workflow runs within a
 * project (`store.entry` / `store.entries` / `store.transaction`).
 */
export default Table.make(() =>
  Schema.Struct({
    projectId: Schema.String,
    key: Schema.String,
    valueJson: Schema.String,
    version: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_project_key", ["projectId", "key"])
  .index("by_project", ["projectId"]);
