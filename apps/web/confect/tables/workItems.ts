import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  WorkExternalSourceSchema,
  WorkItemDispositionSchema,
  WorkItemKindSchema,
  WorkItemStateSchema,
  WorkRelationSchema,
} from "../shared/protocolPrimitives";

/**
 * Project work, milestone, initiative, cycle, and decision graph (`openagents.work.v1.Item`).
 */
export default Table.make(() =>
  Schema.Struct({
    workItemId: Schema.String,
    projectId: Schema.String,
    teamId: Schema.optional(Schema.String),
    revision: Schema.Number,
    kind: WorkItemKindSchema,
    title: Schema.String,
    body: Schema.String,
    accountableAccountId: Schema.optional(Schema.String),
    state: WorkItemStateSchema,
    disposition: Schema.optional(WorkItemDispositionSchema),
    frame: Schema.optional(Schema.String),
    acceptance: Schema.optional(Schema.String),
    relations: Schema.Array(WorkRelationSchema),
    resources: Schema.Array(Schema.String),
    labels: Schema.Array(Schema.String),
    dueAtMs: Schema.optional(Schema.Number),
    timeboxEstimateDays: Schema.optional(Schema.Number),
    externalSource: Schema.optional(WorkExternalSourceSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_workItemId", ["workItemId"])
  .index("by_project_updated", ["projectId", "updatedMs"])
  .index("by_project_kind_state", ["projectId", "kind", "state", "updatedMs"])
  .index("by_project_disposition", ["projectId", "disposition", "updatedMs"])
  .index("by_accountable", ["accountableAccountId", "state", "updatedMs"]);
