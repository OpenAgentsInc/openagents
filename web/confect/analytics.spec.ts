import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ApprovalStatusKind,
  CloudEventKind,
  CloudUsageSchema,
  ComputeKind,
  DesktopExecStatusSchema,
  DesktopHostRightSchema,
  DesktopRefusalCodeSchema,
  DurableTurnRequestSchema,
  EnvironmentRepoSchema,
  TurnCheckpointSnapshotSchema,
} from "./shared/schemas";

export const ExportedTurnStatusSchema = Schema.Literals([
  "completed",
  "failed",
  "cancelled",
]);
export type ExportedTurnStatus = typeof ExportedTurnStatusSchema.Type;

export const ExportedTurnSummarySchema = Schema.Struct({
  turnId: Schema.String,
  accountId: Schema.String,
  conversationId: Schema.String,
  conversationTitle: Schema.String,
  ordinal: Schema.Number,
  status: ExportedTurnStatusSchema,
  model: Schema.String,
  compute: ComputeKind,
  costMsat: Schema.Number,
  workspace: Schema.String,
  stopReason: Schema.String,
  error: Schema.String,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  ttftMs: Schema.NullOr(Schema.Number),
  decodeMs: Schema.NullOr(Schema.Number),
  toksPerSec: Schema.NullOr(Schema.Number),
  eventCount: Schema.Number,
  toolCallCount: Schema.Number,
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
  durationMs: Schema.Number,
});
export type ExportedTurnSummary = typeof ExportedTurnSummarySchema.Type;

export const ExportCompletedTurnsResultSchema = Schema.Struct({
  turns: Schema.Array(ExportedTurnSummarySchema),
  nextSinceMs: Schema.Number,
  hasMore: Schema.Boolean,
});
export type ExportCompletedTurnsResult =
  typeof ExportCompletedTurnsResultSchema.Type;

export const ExportedDesktopAuditRowSchema = Schema.Struct({
  id: Schema.String,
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
  createdMs: Schema.Number,
});
export type ExportedDesktopAuditRow = typeof ExportedDesktopAuditRowSchema.Type;

export const ExportDesktopAuditResultSchema = Schema.Struct({
  rows: Schema.Array(ExportedDesktopAuditRowSchema),
  nextSinceMs: Schema.Number,
  hasMore: Schema.Boolean,
});
export type ExportDesktopAuditResult =
  typeof ExportDesktopAuditResultSchema.Type;

export const TableCountsSchema = Schema.Struct({
  conversations: Schema.Number,
  turns: Schema.Number,
  turnEvents: Schema.Number,
  environments: Schema.Number,
  desktopHosts: Schema.Number,
  desktopGrants: Schema.Number,
  desktopExecs: Schema.Number,
  desktopAudit: Schema.Number,
  accountBalances: Schema.Number,
  referralStats: Schema.Number,
});
export type TableCounts = typeof TableCountsSchema.Type;

export const BackfillResultSchema = Schema.Struct({
  inserted: Schema.Boolean,
});

export default GroupSpec.make()
  // ---- Incremental Analytics Export Queries (Convex -> Cloud SQL oa_analytics) ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "exportCompletedTurnsInternal",
      args: () => ({
        sinceMs: Schema.Number,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => ExportCompletedTurnsResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "exportDesktopAuditInternal",
      args: () => ({
        sinceMs: Schema.Number,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => ExportDesktopAuditResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "tableCountsInternal",
      returns: () => TableCountsSchema,
    }),
  )

  // ---- Idempotent Historical Backfill Mutations (Neon -> Self-Hosted Convex) ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillConversationInternal",
      args: () => ({
        accountId: Schema.String,
        externalId: Schema.String,
        projectId: Schema.optional(Schema.String),
        title: Schema.String,
        pinned: Schema.Boolean,
        archived: Schema.Boolean,
        revision: Schema.Number,
        sourceDevice: Schema.String,
        workspace: Schema.String,
        lastEventSeq: Schema.Number,
        createdMs: Schema.Number,
        updatedMs: Schema.Number,
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillTurnEventInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        turnId: Schema.String,
        sequence: Schema.Number,
        kind: CloudEventKind,
        text: Schema.String,
        toolId: Schema.String,
        toolName: Schema.String,
        toolArgs: Schema.String,
        diff: Schema.String,
        failed: Schema.Boolean,
        approvalStatus: ApprovalStatusKind,
        ticket: Schema.optional(Schema.Number),
        question: Schema.optional(Schema.Boolean),
        options: Schema.optional(Schema.Array(Schema.String)),
        compute: ComputeKind,
        model: Schema.String,
        costMsat: Schema.Number,
        sourceDevice: Schema.String,
        workspace: Schema.String,
        usage: Schema.NullOr(CloudUsageSchema),
        stopReason: Schema.String,
        createdMs: Schema.Number,
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillTurnInternal",
      args: () => ({
        accountId: Schema.String,
        turnId: Schema.String,
        conversationId: Schema.String,
        ordinal: Schema.Number,
        operation: Schema.optional(Schema.String),
        digest: Schema.optional(Schema.String),
        state: Schema.Number,
        stopRequested: Schema.Boolean,
        request: DurableTurnRequestSchema,
        snapshot: TurnCheckpointSnapshotSchema,
        model: Schema.String,
        compute: ComputeKind,
        costMsat: Schema.Number,
        workspace: Schema.String,
        stopReason: Schema.String,
        error: Schema.String,
        createdMs: Schema.Number,
        updatedMs: Schema.Number,
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillEnvironmentInternal",
      args: () => ({
        accountId: Schema.String,
        envId: Schema.String,
        name: Schema.String,
        description: Schema.String,
        image: Schema.String,
        repos: Schema.Array(EnvironmentRepoSchema),
        setupCommand: Schema.String,
        isDefault: Schema.Boolean,
        updatedMs: Schema.Number,
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillGitHubConnectionInternal",
      args: () => ({
        accountId: Schema.String,
        connected: Schema.Boolean,
        login: Schema.optional(Schema.String),
        scopes: Schema.Array(Schema.String),
        needsReauth: Schema.Boolean,
        tokenEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.optional(Schema.Number),
        updatedMs: Schema.Number,
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillDesktopHostInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        label: Schema.String,
        hostname: Schema.String,
        platform: Schema.String,
        arch: Schema.String,
        generation: Schema.Number,
        epoch: Schema.Number,
        workspaceRoots: Schema.Array(Schema.String),
        capabilities: Schema.Array(Schema.String),
        lastSeenMs: Schema.Number,
        updatedMs: Schema.Number,
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillDesktopGrantInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        grantId: Schema.String,
        epoch: Schema.Number,
        rights: Schema.Array(DesktopHostRightSchema),
        workspaceRoots: Schema.Array(Schema.String),
        issuedMs: Schema.Number,
        expiresMs: Schema.Number,
        revokedMs: Schema.optional(Schema.Number),
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillDesktopExecInternal",
      args: () => ({
        accountId: Schema.String,
        hostId: Schema.String,
        execId: Schema.String,
        grantId: Schema.String,
        epoch: Schema.Number,
        status: DesktopExecStatusSchema,
        command: Schema.String,
        cwd: Schema.String,
        timeoutMs: Schema.Number,
        claimedBy: Schema.optional(Schema.String),
        claimedMs: Schema.optional(Schema.Number),
        exitCode: Schema.NullOr(Schema.Number),
        signal: Schema.NullOr(Schema.String),
        stdout: Schema.String,
        stderr: Schema.String,
        truncated: Schema.Boolean,
        durationMs: Schema.optional(Schema.Number),
        refusalCode: Schema.optional(DesktopRefusalCodeSchema),
        error: Schema.optional(Schema.String),
        createdMs: Schema.Number,
        completedMs: Schema.optional(Schema.Number),
      }),
      returns: () => BackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "backfillDesktopAuditInternal",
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
        createdMs: Schema.Number,
      }),
      returns: () => BackfillResultSchema,
    }),
  );
