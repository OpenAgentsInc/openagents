import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import conversationsTable from "./_generated/tables/conversations";
import projectActivityTable from "./_generated/tables/projectActivity";
import projectConnectorsTable from "./_generated/tables/projectConnectors";
import projectLibraryItemsTable from "./_generated/tables/projectLibraryItems";
import projectPullRequestsTable from "./_generated/tables/projectPullRequests";
import projectRoutinesTable from "./_generated/tables/projectRoutines";
import projectsTable from "./_generated/tables/projects";
import routineRunsTable from "./_generated/tables/routineRuns";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "./projects.spec";
import {
  EffortLevelSchema,
  LibraryItemKindSchema,
  ProviderCapabilitiesSchema,
  ProviderHarnessSchema,
  PullRequestStatusSchema,
  RoutineOverlapPolicySchema,
  ThreadExecutionTargetSchema,
  ThreadTriageStateSchema,
} from "./shared/schemas";

export class InvalidWorkspaceActionError extends Schema.TaggedError<
  InvalidWorkspaceActionError,
  { readonly brand: unique symbol }
>()("InvalidWorkspaceActionError", {
  reason: Schema.String,
}) {}

export const WorkspaceErrorUnion = Schema.Union([
  InvalidWorkspaceActionError,
  ProjectNotFoundError,
  ProjectAccessDeniedError,
]);

export const ProjectWorkspacePayload = Schema.Struct({
  project: projectsTable.Doc,
  coordinatorConversationId: Schema.String,
  threads: Schema.Array(conversationsTable.Doc),
  pullRequests: Schema.Array(projectPullRequestsTable.Doc),
  libraryItems: Schema.Array(projectLibraryItemsTable.Doc),
  routines: Schema.Array(projectRoutinesTable.Doc),
  connectors: Schema.Array(projectConnectorsTable.Doc),
  activity: Schema.Array(projectActivityTable.Doc),
  totalTurns: Schema.Number,
});
export type ProjectWorkspacePayload = typeof ProjectWorkspacePayload.Type;

export const ClaimedDueRoutineSchema = Schema.Struct({
  runId: Schema.String,
  routineId: Schema.String,
  projectId: Schema.String,
  accountId: Schema.String,
  name: Schema.String,
  prompt: Schema.String,
  cronExpression: Schema.String,
  timezone: Schema.String,
  scheduledSlotUtc: Schema.Number,
  idempotencyKey: Schema.String,
  attempt: Schema.Number,
  maxAttempts: Schema.Number,
  nextRunMs: Schema.Number,
});
export type ClaimedDueRoutine = typeof ClaimedDueRoutineSchema.Type;

export const DispatchDueRoutinesResultSchema = Schema.Struct({
  claimed: Schema.Number,
  enqueued: Schema.Number,
  deduplicated: Schema.Number,
  skippedMisfire: Schema.Number,
  skippedOverlap: Schema.Number,
  cancelledPrevious: Schema.Number,
  recoveredExpiredLeases: Schema.Number,
  deadLetteredExpiredLeases: Schema.Number,
  enqueuedRunIds: Schema.Array(Schema.String),
});
export type DispatchDueRoutinesResult =
  typeof DispatchDueRoutinesResultSchema.Type;

export const MergeQueueCandidateProjectSchema = Schema.Struct({
  projectId: Schema.String,
  accountId: Schema.String,
  readyPrCount: Schema.Number,
});
export type MergeQueueCandidateProject =
  typeof MergeQueueCandidateProjectSchema.Type;

export const MergeQueueTickOutcomeSchema = Schema.Struct({
  outcome: Schema.Literals(["idle", "dispatched", "unconfigured", "failed"]),
  checkedProjects: Schema.Number,
  dispatchedProjects: Schema.Number,
  mergedCount: Schema.Number,
  reason: Schema.optional(Schema.String),
});
export type MergeQueueTickOutcome = typeof MergeQueueTickOutcomeSchema.Type;

export const ReapExpiredRoutineLeasesResultSchema = Schema.Struct({
  recovered: Schema.Number,
  deadLettered: Schema.Number,
  recoveredRunIds: Schema.Array(Schema.String),
  deadLetteredRunIds: Schema.Array(Schema.String),
});
export type ReapExpiredRoutineLeasesResult =
  typeof ReapExpiredRoutineLeasesResultSchema.Type;

export const BeginRoutineRunAttemptResultSchema = Schema.Struct({
  proceed: Schema.Boolean,
  attempt: Schema.Number,
  maxAttempts: Schema.Number,
  reason: Schema.optional(Schema.String),
});
export type BeginRoutineRunAttemptResult =
  typeof BeginRoutineRunAttemptResultSchema.Type;

export const RoutineExecutionOutcomeSchema = Schema.Struct({
  outcome: Schema.Literals(["succeeded", "skipped", "unconfigured"]),
  runId: Schema.String,
  attempt: Schema.Number,
  httpStatus: Schema.optional(Schema.Number),
  conversationId: Schema.optional(Schema.String),
  receiptSummary: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
});
export type RoutineExecutionOutcome = typeof RoutineExecutionOutcomeSchema.Type;

export const RoutineWorkCompleteContextSchema = Schema.Struct({
  runId: Schema.String,
  routineId: Schema.String,
  projectId: Schema.String,
  accountId: Schema.String,
  routineName: Schema.String,
  maxAttempts: Schema.Number,
});
export type RoutineWorkCompleteContext =
  typeof RoutineWorkCompleteContextSchema.Type;

export const WorkpoolRunResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    returnValue: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    error: Schema.String,
    errorData: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    kind: Schema.Literal("canceled"),
  }),
]);
export type WorkpoolRunResult = typeof WorkpoolRunResultSchema.Type;

export default GroupSpec.make()
  // ---- Public reactive queries & mutations ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getWorkspace",
      args: () => ({ projectId: Schema.String }),
      returns: () => Schema.NullOr(ProjectWorkspacePayload),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "ensureCoordinator",
      args: () => ({ projectId: Schema.String }),
      returns: () => Schema.String,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "spawnThread",
      args: () => ({
        projectId: Schema.String,
        externalId: Schema.optional(Schema.String),
        title: Schema.String,
        branchName: Schema.optional(Schema.String),
        executionTarget: Schema.optional(ThreadExecutionTargetSchema),
        desktopHostId: Schema.optional(Schema.String),
        triageState: Schema.optional(ThreadTriageStateSchema),
        triageSummary: Schema.optional(Schema.String),
        blockedQuestion: Schema.optional(Schema.String),
        progressDone: Schema.optional(Schema.Number),
        progressTotal: Schema.optional(Schema.Number),
        threadModel: Schema.optional(Schema.String),
        threadEffort: Schema.optional(EffortLevelSchema),
        providerAccountId: Schema.optional(Schema.String),
        harness: Schema.optional(ProviderHarnessSchema),
        providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
      }),
      returns: () => conversationsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updateThreadState",
      args: () => ({
        projectId: Schema.String,
        conversationId: Schema.String,
        title: Schema.optional(Schema.String),
        branchName: Schema.optional(Schema.String),
        executionTarget: Schema.optional(ThreadExecutionTargetSchema),
        desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
        triageState: Schema.optional(ThreadTriageStateSchema),
        triageSummary: Schema.optional(Schema.String),
        blockedQuestion: Schema.optional(Schema.NullOr(Schema.String)),
        progressDone: Schema.optional(Schema.Number),
        progressTotal: Schema.optional(Schema.Number),
        threadModel: Schema.optional(Schema.String),
        threadEffort: Schema.optional(EffortLevelSchema),
        providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
        harness: Schema.optional(ProviderHarnessSchema),
        providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
        unread: Schema.optional(Schema.Boolean),
        snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
        settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
      returns: () => Schema.NullOr(conversationsTable.Doc),
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsertPullRequest",
      args: () => ({
        projectId: Schema.String,
        prId: Schema.optional(Schema.String),
        conversationId: Schema.String,
        repoSlug: Schema.String,
        prNumber: Schema.Number,
        title: Schema.String,
        url: Schema.optional(Schema.String),
        branchName: Schema.optional(Schema.String),
        status: Schema.optional(PullRequestStatusSchema),
        additions: Schema.optional(Schema.Number),
        deletions: Schema.optional(Schema.Number),
        ciPassed: Schema.optional(Schema.Number),
        ciInProgress: Schema.optional(Schema.Number),
        ciFailed: Schema.optional(Schema.Number),
        autoFixCi: Schema.optional(Schema.Boolean),
        autoMerge: Schema.optional(Schema.Boolean),
      }),
      returns: () => projectPullRequestsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updatePullRequest",
      args: () => ({
        projectId: Schema.String,
        prId: Schema.String,
        status: Schema.optional(PullRequestStatusSchema),
        title: Schema.optional(Schema.String),
        additions: Schema.optional(Schema.Number),
        deletions: Schema.optional(Schema.Number),
        ciPassed: Schema.optional(Schema.Number),
        ciInProgress: Schema.optional(Schema.Number),
        ciFailed: Schema.optional(Schema.Number),
        autoFixCi: Schema.optional(Schema.Boolean),
        autoMerge: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.NullOr(projectPullRequestsTable.Doc),
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsertLibraryItem",
      args: () => ({
        projectId: Schema.String,
        itemId: Schema.optional(Schema.String),
        kind: LibraryItemKindSchema,
        folder: Schema.optional(Schema.String),
        title: Schema.String,
        mimeType: Schema.optional(Schema.String),
        content: Schema.String,
        summary: Schema.optional(Schema.String),
        sourceConversationId: Schema.optional(Schema.String),
        storageId: Schema.optional(Schema.String),
        byteLength: Schema.optional(Schema.Number),
        fileName: Schema.optional(Schema.String),
        pinned: Schema.optional(Schema.Boolean),
      }),
      returns: () => projectLibraryItemsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "addLibraryComment",
      args: () => ({
        projectId: Schema.String,
        itemId: Schema.String,
        authorLabel: Schema.String,
        text: Schema.String,
      }),
      returns: () => Schema.NullOr(projectLibraryItemsTable.Doc),
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "removeLibraryItem",
      args: () => ({
        projectId: Schema.String,
        itemId: Schema.String,
      }),
      returns: () => Schema.Boolean,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsertRoutine",
      args: () => ({
        projectId: Schema.String,
        routineId: Schema.optional(Schema.String),
        name: Schema.String,
        scheduleLabel: Schema.optional(Schema.String),
        cronExpression: Schema.optional(Schema.String),
        timezone: Schema.optional(Schema.String),
        prompt: Schema.String,
        enabled: Schema.optional(Schema.Boolean),
        nextRunMs: Schema.optional(Schema.Number),
        misfireWindowMs: Schema.optional(Schema.Number),
        overlapPolicy: Schema.optional(RoutineOverlapPolicySchema),
        maxRetries: Schema.optional(Schema.Number),
      }),
      returns: () => projectRoutinesTable.Doc,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listRoutineRuns",
      args: () => ({
        projectId: Schema.String,
        routineId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(routineRunsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "toggleRoutine",
      args: () => ({
        projectId: Schema.String,
        routineId: Schema.String,
        enabled: Schema.Boolean,
      }),
      returns: () => Schema.NullOr(projectRoutinesTable.Doc),
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "removeRoutine",
      args: () => ({
        projectId: Schema.String,
        routineId: Schema.String,
      }),
      returns: () => Schema.Boolean,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "toggleConnector",
      args: () => ({
        projectId: Schema.String,
        connectorSlug: Schema.String,
        enabled: Schema.Boolean,
        name: Schema.optional(Schema.String),
        category: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        configJson: Schema.optional(Schema.String),
      }),
      returns: () => projectConnectorsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updateMemory",
      args: () => ({
        projectId: Schema.String,
        memoryDoc: Schema.String,
      }),
      returns: () => projectsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }).middleware(RequireAccount),
  )
  // ---- Internal server bridge for REST/SSR parity ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getWorkspaceInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () => Schema.NullOr(ProjectWorkspacePayload),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "ensureCoordinatorInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () => Schema.String,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "spawnThreadInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        externalId: Schema.optional(Schema.String),
        title: Schema.String,
        branchName: Schema.optional(Schema.String),
        executionTarget: Schema.optional(ThreadExecutionTargetSchema),
        desktopHostId: Schema.optional(Schema.String),
        triageState: Schema.optional(ThreadTriageStateSchema),
        triageSummary: Schema.optional(Schema.String),
        blockedQuestion: Schema.optional(Schema.String),
        progressDone: Schema.optional(Schema.Number),
        progressTotal: Schema.optional(Schema.Number),
        threadModel: Schema.optional(Schema.String),
        threadEffort: Schema.optional(EffortLevelSchema),
        providerAccountId: Schema.optional(Schema.String),
        harness: Schema.optional(ProviderHarnessSchema),
        providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
      }),
      returns: () => conversationsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateThreadStateInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        conversationId: Schema.String,
        title: Schema.optional(Schema.String),
        branchName: Schema.optional(Schema.String),
        executionTarget: Schema.optional(ThreadExecutionTargetSchema),
        desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
        triageState: Schema.optional(ThreadTriageStateSchema),
        triageSummary: Schema.optional(Schema.String),
        blockedQuestion: Schema.optional(Schema.NullOr(Schema.String)),
        progressDone: Schema.optional(Schema.Number),
        progressTotal: Schema.optional(Schema.Number),
        threadModel: Schema.optional(Schema.String),
        threadEffort: Schema.optional(EffortLevelSchema),
        providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
        harness: Schema.optional(ProviderHarnessSchema),
        providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
        unread: Schema.optional(Schema.Boolean),
        snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
        settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
      returns: () => Schema.NullOr(conversationsTable.Doc),
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertPullRequestInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        prId: Schema.optional(Schema.String),
        conversationId: Schema.String,
        repoSlug: Schema.String,
        prNumber: Schema.Number,
        title: Schema.String,
        url: Schema.optional(Schema.String),
        branchName: Schema.optional(Schema.String),
        status: Schema.optional(PullRequestStatusSchema),
        additions: Schema.optional(Schema.Number),
        deletions: Schema.optional(Schema.Number),
        ciPassed: Schema.optional(Schema.Number),
        ciInProgress: Schema.optional(Schema.Number),
        ciFailed: Schema.optional(Schema.Number),
        autoFixCi: Schema.optional(Schema.Boolean),
        autoMerge: Schema.optional(Schema.Boolean),
      }),
      returns: () => projectPullRequestsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updatePullRequestInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        prId: Schema.String,
        status: Schema.optional(PullRequestStatusSchema),
        title: Schema.optional(Schema.String),
        additions: Schema.optional(Schema.Number),
        deletions: Schema.optional(Schema.Number),
        ciPassed: Schema.optional(Schema.Number),
        ciInProgress: Schema.optional(Schema.Number),
        ciFailed: Schema.optional(Schema.Number),
        autoFixCi: Schema.optional(Schema.Boolean),
        autoMerge: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.NullOr(projectPullRequestsTable.Doc),
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertLibraryItemInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        itemId: Schema.optional(Schema.String),
        kind: LibraryItemKindSchema,
        folder: Schema.optional(Schema.String),
        title: Schema.String,
        mimeType: Schema.optional(Schema.String),
        content: Schema.String,
        summary: Schema.optional(Schema.String),
        sourceConversationId: Schema.optional(Schema.String),
        storageId: Schema.optional(Schema.String),
        byteLength: Schema.optional(Schema.Number),
        fileName: Schema.optional(Schema.String),
        pinned: Schema.optional(Schema.Boolean),
      }),
      returns: () => projectLibraryItemsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "addLibraryCommentInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        itemId: Schema.String,
        authorLabel: Schema.String,
        text: Schema.String,
      }),
      returns: () => Schema.NullOr(projectLibraryItemsTable.Doc),
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeLibraryItemInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        itemId: Schema.String,
      }),
      returns: () => Schema.Boolean,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertRoutineInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        routineId: Schema.optional(Schema.String),
        name: Schema.String,
        scheduleLabel: Schema.optional(Schema.String),
        cronExpression: Schema.optional(Schema.String),
        timezone: Schema.optional(Schema.String),
        prompt: Schema.String,
        enabled: Schema.optional(Schema.Boolean),
        nextRunMs: Schema.optional(Schema.Number),
        misfireWindowMs: Schema.optional(Schema.Number),
        overlapPolicy: Schema.optional(RoutineOverlapPolicySchema),
        maxRetries: Schema.optional(Schema.Number),
      }),
      returns: () => projectRoutinesTable.Doc,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listRoutineRunsInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        routineId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(routineRunsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "toggleRoutineInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        routineId: Schema.String,
        enabled: Schema.Boolean,
      }),
      returns: () => Schema.NullOr(projectRoutinesTable.Doc),
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeRoutineInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        routineId: Schema.String,
      }),
      returns: () => Schema.Boolean,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordRoutineRunInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        routineId: Schema.String,
        status: Schema.String,
        spawnedConversationId: Schema.optional(Schema.String),
        nextRunMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(projectRoutinesTable.Doc),
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "toggleConnectorInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        connectorSlug: Schema.String,
        enabled: Schema.Boolean,
        name: Schema.optional(Schema.String),
        category: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        configJson: Schema.optional(Schema.String),
      }),
      returns: () => projectConnectorsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateMemoryInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        memoryDoc: Schema.String,
      }),
      returns: () => projectsTable.Doc,
      error: () => WorkspaceErrorUnion,
    }),
  )
  // ---- Autonomous scheduled routines cron dispatch & durable workpool ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "claimDueRoutinesInternal",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(ClaimedDueRoutineSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "reapExpiredRoutineLeasesInternal",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
        retryInitialBackoffMs: Schema.optional(Schema.Number),
      }),
      returns: () => ReapExpiredRoutineLeasesResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "dispatchDueRoutinesInternal",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
        retryInitialBackoffMs: Schema.optional(Schema.Number),
      }),
      returns: () => DispatchDueRoutinesResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "beginRoutineRunAttemptInternal",
      args: () => ({
        runId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => BeginRoutineRunAttemptResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordRoutineRunAttemptErrorInternal",
      args: () => ({
        runId: Schema.String,
        error: Schema.String,
        retryable: Schema.Boolean,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(routineRunsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalAction({
      name: "executeRoutineRunInternal",
      args: () => ({
        runId: Schema.String,
        routineId: Schema.String,
        projectId: Schema.String,
        accountId: Schema.String,
        name: Schema.String,
        prompt: Schema.String,
        cronExpression: Schema.String,
        timezone: Schema.String,
        scheduledSlotUtc: Schema.Number,
        idempotencyKey: Schema.String,
        nextRunMs: Schema.Number,
      }),
      returns: () => RoutineExecutionOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "onRoutineWorkCompleteInternal",
      args: () => ({
        workId: Schema.String,
        context: RoutineWorkCompleteContextSchema,
        result: WorkpoolRunResultSchema,
      }),
      returns: () => Schema.Null,
    }),
  )
  // ---- Project Library Binary Storage ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "generateLibraryUploadUrlInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () => Schema.String,
      error: () => WorkspaceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getLibraryBlobUrlInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        storageId: Id("_storage"),
      }),
      returns: () => Schema.NullOr(Schema.String),
    }),
  )
  // ---- GitHub Webhook PR lookup ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "findPullRequestsByRepoInternal",
      args: () => ({
        repoSlug: Schema.String,
        prNumber: Schema.optional(Schema.Number),
        branchName: Schema.optional(Schema.String),
      }),
      returns: () =>
        Schema.Array(
          Schema.Struct({
            pr: projectPullRequestsTable.Doc,
            ownerAccountId: Schema.String,
          }),
        ),
    }),
  )
  // ---- Autonomous serialized merge queue periodic tick ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listMergeQueueCandidateProjectsInternal",
      args: () => ({
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(MergeQueueCandidateProjectSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalAction({
      name: "dispatchMergeQueueTickInternal",
      args: () => ({
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => MergeQueueTickOutcomeSchema,
    }),
  );
