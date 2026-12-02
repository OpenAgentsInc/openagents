import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { WorkflowRunStatusSchema } from "../shared/schemas";

/**
 * Durable multi-step workflow execution records (#36 / WP-4.2).
 * Persists `effect/workflow` memoized Activity exits, DurableDeferred wait
 * resolutions, DurableClock schedules, step timeline entries, open human
 * `ask()` approval gates, and concurrency pool lease state across restarts.
 */
export default Table.make(() =>
  Schema.Struct({
    runId: Schema.String,
    workflowId: Schema.String,
    workflowName: Schema.String,
    workflowVersion: Schema.Number,
    projectId: Schema.String,
    accountId: Schema.String,
    idempotencyKey: Schema.String,
    parentRunId: Schema.optional(Schema.String),
    title: Schema.String,
    status: WorkflowRunStatusSchema,
    detail: Schema.optional(Schema.String),
    tags: Schema.Array(Schema.String),
    subjectJson: Schema.optional(Schema.String),
    payloadJson: Schema.String,
    resultJson: Schema.optional(Schema.String),
    stepsJson: Schema.String,
    questionsJson: Schema.String,
    journalJson: Schema.String,
    pauses: Schema.Number,
    resumesAtMs: Schema.optional(Schema.Number),
    startedMs: Schema.Number,
    endedMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number,
  }),
)
  .index("by_runId", ["runId"])
  .index("by_workflow_idempotency", ["workflowId", "idempotencyKey"])
  .index("by_project_updated", ["projectId", "updatedMs"])
  .index("by_project_status", ["projectId", "status", "updatedMs"])
  .index("by_status_resumesAt", ["status", "resumesAtMs"])
  .index("by_parentRunId", ["parentRunId"]);
