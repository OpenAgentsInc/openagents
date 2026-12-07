import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  DeploymentRunErrorTypeSchema,
  DeploymentRunPoolPositionSchema,
  DeploymentTriggerKindSchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Execution records (`drun_`, `/v1/deployment_runs` &
 * `openagents.agent.managed.v1.DeploymentRun`) for each deployment trigger.
 */
export default Table.make(() =>
  Schema.Struct({
    deploymentRunId: Schema.String,
    deploymentId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    triggerType: DeploymentTriggerKindSchema,
    scheduledAtMs: Schema.optional(Schema.Number),
    subjectKey: Schema.optional(Schema.String),
    poolPosition: Schema.optional(DeploymentRunPoolPositionSchema),
    sessionId: Schema.optional(Schema.String),
    agentSnapshotJson: Schema.String,
    hasError: Schema.Boolean,
    errorType: Schema.optional(DeploymentRunErrorTypeSchema),
    errorMessage: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    endedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_deploymentRunId", ["deploymentRunId"])
  .index("by_deployment_created", ["deploymentId", "createdMs"])
  .index("by_deployment_error", ["deploymentId", "hasError", "createdMs"])
  .index("by_owner_created", ["ownerScope", "ownerId", "createdMs"])
  .index("by_subjectKey", ["ownerScope", "ownerId", "subjectKey", "createdMs"]);
