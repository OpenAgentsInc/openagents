import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import agentVersionsTable from "./_generated/tables/agentVersions";
import agentsTable from "./_generated/tables/agents";
import managedSessionEventsTable from "./_generated/tables/managedSessionEvents";
import managedSessionResourcesTable from "./_generated/tables/managedSessionResources";
import managedSessionThreadsTable from "./_generated/tables/managedSessionThreads";
import managedSessionsTable from "./_generated/tables/managedSessions";
import {
  EvaluatedPermissionSchema,
  ManagedSessionResourceKindSchema,
  ManagedSessionStatusSchema,
  ManagedStopReasonTypeSchema,
  ManagedThreadRoleSchema,
  ManagedThreadStatusSchema,
  ManagedUsageSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
  SessionResourceAccessModeSchema,
} from "./shared/protocolPrimitives";

export class ManagedAgentConflictError extends Schema.TaggedError<
  ManagedAgentConflictError,
  { readonly brand: unique symbol }
>()("ManagedAgentConflictError", {
  code: Schema.Literals([
    "version_conflict",
    "agent_archived",
    "session_not_found",
  ]),
  currentVersion: Schema.optional(Schema.Number),
}) {}

export const ManagedEventInputSchema = Schema.Struct({
  eventId: Schema.String,
  threadId: Schema.optional(Schema.String),
  eventType: Schema.String,
  payloadJson: Schema.String,
  evaluatedPermission: Schema.optional(EvaluatedPermissionSchema),
  evaluationReasonCode: Schema.optional(Schema.String),
  interactionId: Schema.optional(Schema.String),
  isSettleEvent: Schema.Boolean,
  processedAtMs: Schema.Number,
});

/**
 * Server-internal Confect group for `/v1/agents` (`agent_` + immutable versions) and
 * `/v1/sessions` (`sesn_`, `sthr_` multiagent threads, `sevt_` events, `sres_` resources).
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertAgentInternal",
      args: () => ({
        agentId: Schema.String,
        agentVersionId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        expectedVersion: Schema.optional(Schema.Number),
        name: Schema.String,
        description: Schema.optional(Schema.String),
        model: Schema.String,
        effort: Schema.optional(Schema.String),
        inferenceGeo: Schema.optional(Schema.String),
        system: Schema.optional(Schema.String),
        toolsJson: Schema.String,
        skillsJson: Schema.String,
        mcpServersJson: Schema.String,
        multiagentJson: Schema.optional(Schema.String),
        autonomyJson: Schema.optional(Schema.String),
        forkedFromAgentId: Schema.optional(Schema.String),
        forkedFromVersion: Schema.optional(Schema.Number),
        metadata: Schema.optional(MetadataRecordSchema),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          agent: agentsTable.Doc,
          version: agentVersionsTable.Doc,
        }),
      error: () => ManagedAgentConflictError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "archiveAgentInternal",
      args: () => ({
        agentId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(agentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getAgentInternal",
      args: () => ({
        agentId: Schema.String,
      }),
      returns: () => Schema.NullOr(agentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAgentsByOwnerInternal",
      args: () => ({
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(agentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAgentVersionsInternal",
      args: () => ({
        agentId: Schema.String,
      }),
      returns: () => Schema.Array(agentVersionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createManagedSessionInternal",
      args: () => ({
        sessionId: Schema.String,
        primaryThreadId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        title: Schema.optional(Schema.String),
        agentId: Schema.optional(Schema.String),
        agentVersion: Schema.optional(Schema.Number),
        agentOverridesJson: Schema.optional(Schema.String),
        agentSnapshotJson: Schema.String,
        environmentId: Schema.optional(Schema.String),
        desktopHostId: Schema.optional(Schema.String),
        vaultIds: Schema.Array(Schema.String),
        memoryStoreIds: Schema.Array(Schema.String),
        initialStatus: ManagedSessionStatusSchema,
        budgetUsdMicros: Schema.optional(Schema.Number),
        outcomeSpecJson: Schema.optional(Schema.String),
        deploymentRunId: Schema.optional(Schema.String),
        metadata: Schema.optional(MetadataRecordSchema),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          session: managedSessionsTable.Doc,
          primaryThread: managedSessionThreadsTable.Doc,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "appendManagedSessionEventsInternal",
      args: () => ({
        sessionId: Schema.String,
        events: Schema.Array(ManagedEventInputSchema),
        nextStatus: Schema.optional(ManagedSessionStatusSchema),
        stopReasonType: Schema.optional(ManagedStopReasonTypeSchema),
        stopReasonEventIds: Schema.optional(Schema.Array(Schema.String)),
        usagePatch: Schema.optional(ManagedUsageSchema),
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          session: managedSessionsTable.Doc,
          insertedEvents: Schema.Array(managedSessionEventsTable.Doc),
        }),
      error: () => ManagedAgentConflictError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertManagedSessionThreadInternal",
      args: () => ({
        threadId: Schema.String,
        sessionId: Schema.String,
        parentThreadId: Schema.optional(Schema.String),
        workflowRunId: Schema.optional(Schema.String),
        role: ManagedThreadRoleSchema,
        status: ManagedThreadStatusSchema,
        stopReasonType: Schema.optional(ManagedStopReasonTypeSchema),
        agentSnapshotJson: Schema.String,
        usage: ManagedUsageSchema,
        nowMs: Schema.Number,
      }),
      returns: () => managedSessionThreadsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listManagedSessionEventsInternal",
      args: () => ({
        sessionId: Schema.String,
        threadId: Schema.optional(Schema.String),
        afterSeq: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(managedSessionEventsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertManagedSessionResourceInternal",
      args: () => ({
        resourceId: Schema.String,
        sessionId: Schema.String,
        kind: ManagedSessionResourceKindSchema,
        sourceRefId: Schema.String,
        mountPath: Schema.String,
        accessMode: SessionResourceAccessModeSchema,
        repoRef: Schema.optional(Schema.String),
        nowMs: Schema.Number,
      }),
      returns: () => managedSessionResourcesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listManagedSessionResourcesInternal",
      args: () => ({
        sessionId: Schema.String,
      }),
      returns: () => Schema.Array(managedSessionResourcesTable.Doc),
    }),
  );
