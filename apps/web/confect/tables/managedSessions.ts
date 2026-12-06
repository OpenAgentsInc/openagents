import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ManagedSessionStatusSchema,
  ManagedStopReasonTypeSchema,
  ManagedUsageSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Stateful Managed Agent sessions (`sesn_`, `/v1/sessions` &
 * `openagents.agent.managed.v1.ManagedSession`).
 */
export default Table.make(() =>
  Schema.Struct({
    sessionId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    agentId: Schema.optional(Schema.String),
    agentVersion: Schema.optional(Schema.Number),
    agentOverridesJson: Schema.optional(Schema.String),
    environmentId: Schema.optional(Schema.String),
    desktopHostId: Schema.optional(Schema.String),
    vaultIds: Schema.Array(Schema.String),
    memoryStoreIds: Schema.Array(Schema.String),
    primaryThreadId: Schema.String,
    status: ManagedSessionStatusSchema,
    stopReasonType: Schema.optional(ManagedStopReasonTypeSchema),
    stopReasonEventIds: Schema.Array(Schema.String),
    budgetUsdMicros: Schema.optional(Schema.Number),
    budgetCleared: Schema.Boolean,
    usage: ManagedUsageSchema,
    outcomeSpecJson: Schema.optional(Schema.String),
    deploymentRunId: Schema.optional(Schema.String),
    lastEventSeq: Schema.Number,
    metadata: Schema.optional(MetadataRecordSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    archivedMs: Schema.optional(Schema.Number),
    terminatedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_sessionId", ["sessionId"])
  .index("by_owner_updated", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_owner_status", ["ownerScope", "ownerId", "status", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"])
  .index("by_agentId", ["agentId", "createdMs"])
  .index("by_environmentId", ["environmentId", "status"]);
