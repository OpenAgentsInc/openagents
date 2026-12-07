import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  DeploymentStatusSchema,
  DeploymentTriggerKindSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Scheduled, webhook, and manual Managed Agent deployments (`depl_`, `/v1/deployments` &
 * `openagents.agent.managed.v1.Deployment`).
 */
export default Table.make(() =>
  Schema.Struct({
    deploymentId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    name: Schema.String,
    agentId: Schema.String,
    agentVersion: Schema.optional(Schema.Number),
    agentOverridesJson: Schema.optional(Schema.String),
    environmentId: Schema.String,
    vaultIds: Schema.Array(Schema.String),
    memoryStoreIds: Schema.Array(Schema.String),
    resourcesJson: Schema.String,
    initialEventsJson: Schema.String,
    triggerKind: DeploymentTriggerKindSchema,
    cronExpression: Schema.optional(Schema.String),
    timezone: Schema.optional(Schema.String),
    concurrencyPoolKey: Schema.optional(Schema.String),
    maxConcurrentRuns: Schema.optional(Schema.Number),
    budgetUsdMicros: Schema.optional(Schema.Number),
    status: DeploymentStatusSchema,
    pausedReasonJson: Schema.optional(Schema.String),
    nextRunMs: Schema.optional(Schema.Number),
    metadata: Schema.optional(MetadataRecordSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    archivedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_deploymentId", ["deploymentId"])
  .index("by_owner_updated", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_agentId", ["agentId", "status"])
  .index("by_status_nextRun", ["status", "nextRunMs"]);
