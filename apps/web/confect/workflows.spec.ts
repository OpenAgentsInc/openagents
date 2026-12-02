import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import projectWorkflowsTable from "./_generated/tables/projectWorkflows";
import workflowKvTable from "./_generated/tables/workflowKv";
import workflowRunsTable from "./_generated/tables/workflowRuns";
import workflowSignalsTable from "./_generated/tables/workflowSignals";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  WorkflowRunStatusSchema,
  WorkflowSignalStatusSchema,
} from "./shared/schemas";

export const PublicProjectWorkflowSchema = Schema.Struct({
  workflowId: Schema.String,
  projectId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  name: Schema.String,
  version: Schema.Number,
  description: Schema.String,
  enabled: Schema.Boolean,
  concurrency: Schema.optional(Schema.Number),
  asksJson: Schema.String,
  triggersJson: Schema.String,
  definitionJson: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
});
export type PublicProjectWorkflow = typeof PublicProjectWorkflowSchema.Type;

export const ProjectWorkflowStatePayload = Schema.Struct({
  workflows: Schema.Array(PublicProjectWorkflowSchema),
  runs: Schema.Array(workflowRunsTable.Doc),
});
export type ProjectWorkflowStatePayload =
  typeof ProjectWorkflowStatePayload.Type;

export const WorkflowKvBatchOpSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("set"),
    key: Schema.String,
    valueJson: Schema.String,
  }),
  Schema.Struct({
    op: Schema.Literal("delete"),
    key: Schema.String,
  }),
]);
export type WorkflowKvBatchOp = typeof WorkflowKvBatchOpSchema.Type;

export default GroupSpec.make()
  // ---- Public reactive client query (authorized via project/team membership) ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listProjectWorkflowState",
      args: () => ({
        projectId: Schema.String,
        runLimit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(ProjectWorkflowStatePayload),
    }).middleware(RequireAccount),
  )
  // ---- Strictly server-internal durable persistence for `effect/workflow` ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertWorkflowInternal",
      args: () => ({
        workflowId: Schema.String,
        projectId: Schema.String,
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        name: Schema.String,
        version: Schema.Number,
        description: Schema.String,
        enabled: Schema.Boolean,
        concurrency: Schema.optional(Schema.Number),
        asksJson: Schema.String,
        triggersJson: Schema.String,
        webhookSecretHash: Schema.optional(Schema.String),
        definitionJson: Schema.String,
        createdMs: Schema.optional(Schema.Number),
        updatedMs: Schema.optional(Schema.Number),
      }),
      returns: () => projectWorkflowsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteWorkflowInternal",
      args: () => ({
        projectId: Schema.String,
        workflowId: Schema.String,
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listWorkflowsInternal",
      args: () => ({
        projectId: Schema.String,
      }),
      returns: () => Schema.Array(projectWorkflowsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getWorkflowInternal",
      args: () => ({
        workflowId: Schema.String,
      }),
      returns: () => Schema.NullOr(projectWorkflowsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertRunInternal",
      args: () => ({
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
      returns: () => workflowRunsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRunInternal",
      args: () => ({
        runId: Schema.String,
      }),
      returns: () => Schema.NullOr(workflowRunsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRunByIdempotencyInternal",
      args: () => ({
        workflowId: Schema.String,
        idempotencyKey: Schema.String,
      }),
      returns: () => Schema.NullOr(workflowRunsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listRunsInternal",
      args: () => ({
        projectId: Schema.String,
        status: Schema.optional(WorkflowRunStatusSchema),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(workflowRunsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "kvGetInternal",
      args: () => ({
        projectId: Schema.String,
        key: Schema.String,
      }),
      returns: () => Schema.NullOr(workflowKvTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "kvSetInternal",
      args: () => ({
        projectId: Schema.String,
        key: Schema.String,
        valueJson: Schema.String,
      }),
      returns: () => workflowKvTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "kvDeleteInternal",
      args: () => ({
        projectId: Schema.String,
        key: Schema.String,
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "kvListInternal",
      args: () => ({
        projectId: Schema.String,
        prefix: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(workflowKvTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "kvApplyBatchInternal",
      args: () => ({
        projectId: Schema.String,
        ops: Schema.Array(WorkflowKvBatchOpSchema),
      }),
      returns: () => Schema.Struct({ applied: Schema.Number }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "enqueueSignalInternal",
      args: () => ({
        signalId: Schema.String,
        projectId: Schema.String,
        targetRunId: Schema.optional(Schema.String),
        waitName: Schema.optional(Schema.String),
        workflowName: Schema.optional(Schema.String),
        channel: Schema.optional(Schema.String),
        payloadJson: Schema.String,
        status: Schema.optional(WorkflowSignalStatusSchema),
        expiresAtMs: Schema.Number,
        createdMs: Schema.Number,
      }),
      returns: () => workflowSignalsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "consumeSignalInternal",
      args: () => ({
        signalId: Schema.String,
        deliveredMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(workflowSignalsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listBufferedSignalsInternal",
      args: () => ({
        projectId: Schema.String,
        targetRunId: Schema.optional(Schema.String),
        waitName: Schema.optional(Schema.String),
        workflowName: Schema.optional(Schema.String),
        channel: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(workflowSignalsTable.Doc),
    }),
  );
