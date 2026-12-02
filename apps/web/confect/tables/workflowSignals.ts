import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { WorkflowSignalStatusSchema } from "../shared/schemas";

/**
 * Durable signal buffer for workflow `wait()` / `signal()` coordination across
 * server restarts and cold starts.
 */
export default Table.make(() =>
  Schema.Struct({
    signalId: Schema.String,
    projectId: Schema.String,
    targetRunId: Schema.optional(Schema.String),
    waitName: Schema.optional(Schema.String),
    workflowName: Schema.optional(Schema.String),
    channel: Schema.optional(Schema.String),
    payloadJson: Schema.String,
    status: WorkflowSignalStatusSchema,
    expiresAtMs: Schema.Number,
    createdMs: Schema.Number,
    deliveredMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_signalId", ["signalId"])
  .index("by_project_run_wait", ["projectId", "targetRunId", "waitName", "status"])
  .index("by_project_workflow_channel", [
    "projectId",
    "workflowName",
    "channel",
    "status",
  ])
  .index("by_status_expires", ["status", "expiresAtMs"]);
