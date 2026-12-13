import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import conversationsTable from "./_generated/tables/conversations";
import desktopAuditTable from "./_generated/tables/desktopAudit";
import desktopControlCommandsTable from "./_generated/tables/desktopControlCommands";
import desktopExecOpsTable from "./_generated/tables/desktopExecOps";
import desktopExecsTable from "./_generated/tables/desktopExecs";
import desktopGrantsTable from "./_generated/tables/desktopGrants";
import desktopHostsTable from "./_generated/tables/desktopHosts";
import environmentsTable from "./_generated/tables/environments";
import githubStatusTable from "./_generated/tables/githubStatus";
import streamDeltasTable from "./_generated/tables/streamDeltas";
import turnEventsTable from "./_generated/tables/turnEvents";
import turnsTable from "./_generated/tables/turns";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ApprovalStatusKind,
  CloudEventKind,
  CloudUsageSchema,
  ComputeKind,
  ConversationAccessSchema,
  DesktopExecOpKindSchema,
  DesktopHostControlActionSchema,
  DesktopHostDrainStateSchema,
  DesktopHostRightSchema,
  DesktopHostSwarmSummarySchema,
  DesktopHostUpdateStatusSchema,
  DesktopRefusalCodeSchema,
  DurableTurnRequestSchema,
  EncryptionTierSchema,
  EnvironmentRepoSchema,
  ThreadExecutionTargetSchema,
  TurnGitCheckpointSchema,
  WorkspaceCheckpointSchema,
} from "./shared/schemas";

export const SessionSnapshotPayloadSchema = Schema.Struct({
  conversation: Schema.NullOr(conversationsTable.Doc),
  events: Schema.Array(turnEventsTable.Doc),
  streamDeltas: Schema.Array(streamDeltasTable.Doc),
  latestTurn: Schema.NullOr(turnsTable.Doc),
});
export type SessionSnapshotPayload = typeof SessionSnapshotPayloadSchema.Type;

export const InternalSyncEventInputSchema = Schema.Struct({
  kind: CloudEventKind,
  text: Schema.optional(Schema.String),
  toolId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  diff: Schema.optional(Schema.String),
  failed: Schema.optional(Schema.Boolean),
  approvalStatus: Schema.optional(ApprovalStatusKind),
  ticket: Schema.optional(Schema.Number),
  question: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Schema.String)),
  usage: Schema.optional(Schema.NullOr(CloudUsageSchema)),
  costMsat: Schema.optional(Schema.Number),
  stopReason: Schema.optional(Schema.String),
  encryptionTier: Schema.optional(EncryptionTierSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  deviceOpSeq: Schema.optional(Schema.Number),
  createdMs: Schema.optional(Schema.Number),
});

export const InternalSyncReplySchema = Schema.Struct({
  schema: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  revision: Schema.Number,
  lastEventSeq: Schema.Number,
  replayed: Schema.Boolean,
});

export const InternalSyncOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.Number,
  code: Schema.optional(Schema.Literals(["DEVICE_REVOKED", "EPOCH_STALE"])),
  minWriteEpoch: Schema.optional(Schema.Number),
  currentEpoch: Schema.optional(Schema.Number),
  message: Schema.String,
  reply: Schema.NullOr(InternalSyncReplySchema),
  events: Schema.Array(turnEventsTable.Doc),
});

export const InternalDesktopHostSummarySchema = Schema.Struct({
  host: desktopHostsTable.Doc,
  online: Schema.Boolean,
  activeGrants: Schema.Array(desktopGrantsTable.Doc),
});

export const InternalDesktopHostListSchema = Schema.Struct({
  hosts: Schema.Array(InternalDesktopHostSummarySchema),
  audit: Schema.Array(desktopAuditTable.Doc),
});

export const InternalDesktopGrantOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  grant: Schema.NullOr(desktopGrantsTable.Doc),
});

export const InternalDesktopRevokeOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  hostId: Schema.String,
  epoch: Schema.Number,
  revokedCount: Schema.Number,
});

export const InternalDesktopClaimOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  request: Schema.NullOr(desktopExecsTable.Doc),
  execOp: Schema.optional(Schema.NullOr(desktopExecOpsTable.Doc)),
  control: Schema.optional(Schema.NullOr(desktopControlCommandsTable.Doc)),
  epoch: Schema.Number,
});

export const InternalDesktopHeartbeatOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  epoch: Schema.Number,
  host: Schema.NullOr(desktopHostsTable.Doc),
  control: Schema.NullOr(desktopControlCommandsTable.Doc),
});

export const InternalDesktopEnqueueExecOpOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  execOp: Schema.NullOr(desktopExecOpsTable.Doc),
});

export const InternalDesktopControlOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  command: Schema.NullOr(desktopControlCommandsTable.Doc),
});

export const InternalDesktopControlAuditListOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  entries: Schema.Array(desktopControlCommandsTable.Doc),
});

export const InternalDesktopEnqueueOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(DesktopRefusalCodeSchema),
  status: Schema.Number,
  message: Schema.String,
  exec: Schema.NullOr(desktopExecsTable.Doc),
});

export const ResolveConversationTenantResultSchema = Schema.Struct({
  authorized: Schema.Boolean,
  effectiveTeamId: Schema.NullOr(Schema.String),
  reason: Schema.optional(Schema.String),
});

export const BatchImportEventItemSchema = Schema.Struct({
  turnId: Schema.String,
  kind: CloudEventKind,
  text: Schema.optional(Schema.String),
  toolId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  diff: Schema.optional(Schema.String),
  failed: Schema.optional(Schema.Boolean),
  approvalStatus: Schema.optional(ApprovalStatusKind),
  ticket: Schema.optional(Schema.Number),
  question: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Schema.String)),
  compute: Schema.optional(ComputeKind),
  model: Schema.optional(Schema.String),
  costMsat: Schema.optional(Schema.Number),
  sourceDevice: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.String),
  usage: Schema.optional(Schema.NullOr(CloudUsageSchema)),
  stopReason: Schema.optional(Schema.String),
  encryptionTier: Schema.optional(EncryptionTierSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  deviceOpSeq: Schema.optional(Schema.Number),
  createdMs: Schema.optional(Schema.Number),
});

export const BatchImportEventsResultSchema = Schema.Struct({
  appendedCount: Schema.Number,
  lastEventSeq: Schema.Number,
});

export default GroupSpec.make()
  // ---- Public reactive query for browser / mobile / desktop clients ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getSessionSnapshot",
      args: () => ({
        conversationId: Schema.String,
      }),
      returns: () => SessionSnapshotPayloadSchema,
    }).middleware(RequireAccount),
  )

  // ---- Internal server bridge: Conversations, Events, Turns, Sync ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "ensureConversationInternal",
      args: () => ({
        accountId: Schema.String,
        externalId: Schema.String,
        title: Schema.optional(Schema.String),
        triageSummary: Schema.optional(Schema.String),
        blockedQuestion: Schema.optional(Schema.String),
        encryptionTier: Schema.optional(EncryptionTierSchema),
        keyEpoch: Schema.optional(Schema.Number),
        ciphertextEnvelope: Schema.optional(Schema.String),
        deviceId: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
        sourceDevice: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        access: Schema.optional(ConversationAccessSchema),
        memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
        isShared: Schema.optional(Schema.Boolean),
        forkedFromConversationId: Schema.optional(Schema.String),
        forkedAtTurnId: Schema.optional(Schema.String),
        parentSessionId: Schema.optional(Schema.String),
        isSideChat: Schema.optional(Schema.Boolean),
      }),
      returns: () => conversationsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listConversationsInternal",
      args: () => ({
        accountId: Schema.String,
        includeArchived: Schema.optional(Schema.Boolean),
        limit: Schema.optional(Schema.Number),
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(conversationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getConversationInternal",
      args: () => ({
        accountId: Schema.String,
        externalId: Schema.String,
      }),
      returns: () => Schema.NullOr(conversationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateConversationMetaInternal",
      args: () => ({
        accountId: Schema.String,
        externalId: Schema.String,
        title: Schema.optional(Schema.String),
        pinned: Schema.optional(Schema.Boolean),
        archived: Schema.optional(Schema.Boolean),
        archivedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
        settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
        snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
        autoSettleOptOut: Schema.optional(Schema.Boolean),
        lastReadAtMs: Schema.optional(Schema.Number),
        unread: Schema.optional(Schema.Boolean),
        isSideChat: Schema.optional(Schema.Boolean),
        parentSessionId: Schema.optional(Schema.NullOr(Schema.String)),
        teamId: Schema.optional(Schema.NullOr(Schema.String)),
        projectId: Schema.optional(Schema.NullOr(Schema.String)),
        access: Schema.optional(ConversationAccessSchema),
        memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
        isShared: Schema.optional(Schema.Boolean),
        executionTarget: Schema.optional(ThreadExecutionTargetSchema),
        desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
        branchName: Schema.optional(Schema.NullOr(Schema.String)),
        triageSummary: Schema.optional(Schema.NullOr(Schema.String)),
        blockedQuestion: Schema.optional(Schema.NullOr(Schema.String)),
        encryptionTier: Schema.optional(EncryptionTierSchema),
        keyEpoch: Schema.optional(Schema.Number),
        ciphertextEnvelope: Schema.optional(Schema.String),
        deviceId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.NullOr(conversationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "appendEventInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        turnId: Schema.String,
        kind: CloudEventKind,
        text: Schema.optional(Schema.String),
        toolId: Schema.optional(Schema.String),
        toolName: Schema.optional(Schema.String),
        toolArgs: Schema.optional(Schema.String),
        diff: Schema.optional(Schema.String),
        failed: Schema.optional(Schema.Boolean),
        approvalStatus: Schema.optional(ApprovalStatusKind),
        ticket: Schema.optional(Schema.Number),
        question: Schema.optional(Schema.Boolean),
        options: Schema.optional(Schema.Array(Schema.String)),
        compute: Schema.optional(ComputeKind),
        model: Schema.optional(Schema.String),
        costMsat: Schema.optional(Schema.Number),
        sourceDevice: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
        usage: Schema.optional(Schema.NullOr(CloudUsageSchema)),
        stopReason: Schema.optional(Schema.String),
        encryptionTier: Schema.optional(EncryptionTierSchema),
        keyEpoch: Schema.optional(Schema.Number),
        ciphertextEnvelope: Schema.optional(Schema.String),
        deviceId: Schema.optional(Schema.String),
        deviceOpSeq: Schema.optional(Schema.Number),
        createdMs: Schema.optional(Schema.Number),
      }),
      returns: () => turnEventsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listEventsInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        afterSeq: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(turnEventsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "applySyncInternal",
      args: () => ({
        accountId: Schema.String,
        operation: Schema.String,
        conversation: Schema.String,
        turn: Schema.optional(Schema.String),
        title: Schema.optional(Schema.String),
        pinned: Schema.optional(Schema.Boolean),
        archived: Schema.optional(Schema.Boolean),
        compute: Schema.optional(ComputeKind),
        model: Schema.optional(Schema.String),
        costMsat: Schema.optional(Schema.Number),
        sourceDevice: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
        userText: Schema.optional(Schema.String),
        output: Schema.optional(Schema.String),
        stopReason: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
        encryptionTier: Schema.optional(EncryptionTierSchema),
        keyEpoch: Schema.optional(Schema.Number),
        ciphertextEnvelope: Schema.optional(Schema.String),
        deviceId: Schema.optional(Schema.String),
        deviceOpSeq: Schema.optional(Schema.Number),
        events: Schema.optional(Schema.Array(InternalSyncEventInputSchema)),
      }),
      returns: () => InternalSyncOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordTurnStartInternal",
      args: () => ({
        accountId: Schema.String,
        turnId: Schema.String,
        conversationId: Schema.String,
        request: DurableTurnRequestSchema,
        compute: ComputeKind,
        model: Schema.String,
        sourceDevice: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
        createdMs: Schema.optional(Schema.Number),
      }),
      returns: () => turnsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "markTurnStopRequestedInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        turnId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "saveTurnCheckpointInternal",
      args: () => ({
        accountId: Schema.String,
        turnId: Schema.String,
        workspace: WorkspaceCheckpointSchema,
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateTurnStateInternal",
      args: () => ({
        accountId: Schema.String,
        turnId: Schema.String,
        state: Schema.optional(Schema.Number),
        stopReason: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
        updatedMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getTurnInternal",
      args: () => ({
        accountId: Schema.String,
        turnId: Schema.String,
      }),
      returns: () => Schema.NullOr(turnsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getLatestTurnInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
      }),
      returns: () => Schema.NullOr(turnsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listTurnsInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
      }),
      returns: () => Schema.Array(turnsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "saveTurnGitCheckpointInternal",
      args: () => ({
        accountId: Schema.String,
        turnId: Schema.String,
        checkpointRef: Schema.String,
        gitCheckpoint: TurnGitCheckpointSchema,
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "rewindConversationInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        targetOrdinal: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          rolledBackTurnIds: Schema.Array(Schema.String),
          removedEventCount: Schema.Number,
          lastEventSeq: Schema.Number,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "pruneEmptyShadowConversationInternal",
      args: () => ({
        accountId: Schema.String,
        externalId: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          deleted: Schema.Boolean,
          reason: Schema.String,
        }),
    }),
  )

  // ---- Internal server bridge: Environments ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listEnvironmentsInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.Array(environmentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getEnvironmentInternal",
      args: () => ({
        accountId: Schema.String,
        envId: Schema.String,
      }),
      returns: () => Schema.NullOr(environmentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertEnvironmentInternal",
      args: () => ({
        accountId: Schema.String,
        envId: Schema.String,
        teamId: Schema.optional(Schema.String),
        name: Schema.String,
        description: Schema.String,
        image: Schema.String,
        repos: Schema.Array(EnvironmentRepoSchema),
        setupCommand: Schema.String,
        isDefault: Schema.Boolean,
      }),
      returns: () => environmentsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeEnvironmentInternal",
      args: () => ({
        accountId: Schema.String,
        envId: Schema.String,
        fallbackDefaultEnvId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Boolean,
    }),
  )

  // ---- Internal server bridge: GitHub status & disconnect ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getGitHubStatusInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.NullOr(githubStatusTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "disconnectGitHubInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.Null,
    }),
  )

  // ---- Internal server bridge: Desktop Host Relay ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "registerDesktopHostInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        label: Schema.String,
        hostname: Schema.String,
        platform: Schema.String,
        arch: Schema.String,
        generation: Schema.Number,
        workspaceRoots: Schema.Array(Schema.String),
        capabilities: Schema.Array(Schema.String),
        daemonVersion: Schema.optional(Schema.String),
        workerVersion: Schema.optional(Schema.String),
        stagedVersion: Schema.optional(Schema.String),
        drainState: Schema.optional(DesktopHostDrainStateSchema),
        diskFreeGb: Schema.optional(Schema.Number),
        uptimeMs: Schema.optional(Schema.Number),
        lastCrashSummary: Schema.optional(Schema.String),
        updateStatus: Schema.optional(DesktopHostUpdateStatusSchema),
        activeRuns: Schema.optional(Schema.Number),
        maxRuns: Schema.optional(Schema.Number),
        swarmSummary: Schema.optional(DesktopHostSwarmSummarySchema),
      }),
      returns: () => InternalDesktopHostSummarySchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "heartbeatDesktopHostInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        label: Schema.optional(Schema.String),
        hostname: Schema.optional(Schema.String),
        platform: Schema.optional(Schema.String),
        arch: Schema.optional(Schema.String),
        generation: Schema.optional(Schema.Number),
        workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
        capabilities: Schema.optional(Schema.Array(Schema.String)),
        daemonVersion: Schema.optional(Schema.String),
        workerVersion: Schema.optional(Schema.String),
        stagedVersion: Schema.optional(Schema.String),
        drainState: Schema.optional(DesktopHostDrainStateSchema),
        diskFreeGb: Schema.optional(Schema.Number),
        uptimeMs: Schema.optional(Schema.Number),
        lastCrashSummary: Schema.optional(Schema.String),
        updateStatus: Schema.optional(DesktopHostUpdateStatusSchema),
        activeRuns: Schema.optional(Schema.Number),
        maxRuns: Schema.optional(Schema.Number),
        swarmSummary: Schema.optional(DesktopHostSwarmSummarySchema),
      }),
      returns: () => InternalDesktopHeartbeatOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "issueDesktopGrantInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        grantId: Schema.String,
        rights: Schema.Array(DesktopHostRightSchema),
        workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
        ttlMs: Schema.Number,
      }),
      returns: () => InternalDesktopGrantOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeDesktopHostInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        grantId: Schema.optional(Schema.String),
        reason: Schema.optional(Schema.String),
      }),
      returns: () => InternalDesktopRevokeOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listDesktopHostsInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => InternalDesktopHostListSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "claimNextDesktopExecInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        draining: Schema.optional(Schema.Boolean),
      }),
      returns: () => InternalDesktopClaimOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "enqueueDesktopExecOpInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        requestId: Schema.String,
        op: DesktopExecOpKindSchema,
        grantId: Schema.String,
        epoch: Schema.optional(Schema.Number),
        command: Schema.optional(Schema.String),
        cwd: Schema.optional(Schema.String),
        timeoutMs: Schema.optional(Schema.Number),
        handle: Schema.optional(Schema.String),
        cursor: Schema.optional(Schema.Number),
        stderrCursor: Schema.optional(Schema.Number),
        maxBytes: Schema.optional(Schema.Number),
      }),
      returns: () => InternalDesktopEnqueueExecOpOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "completeDesktopExecOpInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        requestId: Schema.String,
        ok: Schema.Boolean,
        handle: Schema.optional(Schema.String),
        status: Schema.String,
        running: Schema.optional(Schema.Boolean),
        exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
        stdout: Schema.optional(Schema.String),
        stderr: Schema.optional(Schema.String),
        cursor: Schema.optional(Schema.Number),
        stderrCursor: Schema.optional(Schema.Number),
        logHead: Schema.optional(Schema.Number),
        stderrHead: Schema.optional(Schema.Number),
        hasMore: Schema.optional(Schema.Boolean),
        eof: Schema.optional(Schema.Boolean),
        reset: Schema.optional(Schema.Boolean),
        pid: Schema.optional(Schema.Number),
        startedAtMs: Schema.optional(Schema.Number),
        endedAtMs: Schema.optional(Schema.Number),
        durationMs: Schema.optional(Schema.Number),
        refusalCode: Schema.optional(Schema.NullOr(Schema.String)),
        error: Schema.optional(Schema.NullOr(Schema.String)),
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getDesktopExecOpInternal",
      args: () => ({
        accountId: Schema.String,
        requestId: Schema.String,
      }),
      returns: () => Schema.NullOr(desktopExecOpsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "enqueueDesktopControlInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        commandId: Schema.String,
        actor: Schema.String,
        action: DesktopHostControlActionSchema,
        reason: Schema.String,
        manifestJson: Schema.optional(Schema.String),
        manifestIsString: Schema.optional(Schema.Boolean),
        manifestUrl: Schema.optional(Schema.String),
        maxBytes: Schema.optional(Schema.Number),
        drainTimeoutMs: Schema.optional(Schema.Number),
      }),
      returns: () => InternalDesktopControlOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "completeDesktopControlInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        commandId: Schema.String,
        ok: Schema.Boolean,
        action: Schema.optional(DesktopHostControlActionSchema),
        outcome: Schema.optional(Schema.String),
        daemonVersion: Schema.optional(Schema.String),
        stagedVersion: Schema.optional(Schema.String),
        drainState: Schema.optional(DesktopHostDrainStateSchema),
        updateStatus: Schema.optional(DesktopHostUpdateStatusSchema),
        lastCrashSummary: Schema.optional(Schema.String),
        logs: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
        auditTs: Schema.optional(Schema.Number),
      }),
      returns: () => InternalDesktopControlOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getDesktopControlInternal",
      args: () => ({
        accountId: Schema.String,
        commandId: Schema.String,
      }),
      returns: () => Schema.NullOr(desktopControlCommandsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listDesktopControlAuditInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => InternalDesktopControlAuditListOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "completeDesktopExecInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        execId: Schema.String,
        status: Schema.Literals(["completed", "failed", "refused", "timeout"]),
        exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
        signal: Schema.optional(Schema.NullOr(Schema.String)),
        stdout: Schema.optional(Schema.String),
        stderr: Schema.optional(Schema.String),
        truncated: Schema.optional(Schema.Boolean),
        durationMs: Schema.optional(Schema.Number),
        refusalCode: Schema.optional(DesktopRefusalCodeSchema),
        error: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "enqueueDesktopExecInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        grantId: Schema.String,
        execId: Schema.String,
        epoch: Schema.optional(Schema.Number),
        command: Schema.String,
        cwd: Schema.String,
        timeoutMs: Schema.Number,
      }),
      returns: () => InternalDesktopEnqueueOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getDesktopExecInternal",
      args: () => ({
        accountId: Schema.String,
        execId: Schema.String,
      }),
      returns: () => Schema.NullOr(desktopExecsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "timeoutDesktopExecInternal",
      args: () => ({
        accountId: Schema.String,
        execId: Schema.String,
        error: Schema.String,
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordDesktopAuditInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        grantId: Schema.String,
        execId: Schema.String,
        action: Schema.String,
        command: Schema.String,
        cwd: Schema.String,
        outcome: Schema.String,
        refusalCode: Schema.String,
        exitCode: Schema.NullOr(Schema.Number),
        durationMs: Schema.NullOr(Schema.Number),
        createdMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Null,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "resolveConversationTenantInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        requireWrite: Schema.optional(Schema.Boolean),
      }),
      returns: () => ResolveConversationTenantResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAllDesktopHostsInternal",
      args: () => ({
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(InternalDesktopHostSummarySchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "importEventsBatchInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        events: Schema.Array(BatchImportEventItemSchema),
        workspace: Schema.optional(Schema.String),
        sourceDevice: Schema.optional(Schema.String),
      }),
      returns: () => BatchImportEventsResultSchema,
    }),
  );
