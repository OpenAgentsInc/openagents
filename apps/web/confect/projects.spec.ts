import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import projectActivityTable from "./_generated/tables/projectActivity";
import projectsTable from "./_generated/tables/projects";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  EffortLevelSchema,
  EnvironmentRepoSchema,
  ProjectDefaultExecutionTargetSchema,
  ProjectDependencySchema,
  ProjectHarnessSettingSchema,
  ProjectIssueQuerySchema,
  ProjectVisibilitySchema,
  PublicProjectMilestoneSchema,
} from "./shared/schemas";

export class InvalidProjectError extends Schema.TaggedError<
  InvalidProjectError,
  { readonly brand: unique symbol }
>()("InvalidProjectError", {
  reason: Schema.String,
}) {}

export class ProjectNotFoundError extends Schema.TaggedError<
  ProjectNotFoundError,
  { readonly brand: unique symbol }
>()("ProjectNotFoundError", {
  projectId: Schema.String,
}) {}

export class ProjectAccessDeniedError extends Schema.TaggedError<
  ProjectAccessDeniedError,
  { readonly brand: unique symbol }
>()("ProjectAccessDeniedError", {
  reason: Schema.String,
}) {}

export const ProjectDetailsResult = Schema.Struct({
  project: projectsTable.Doc,
  activity: Schema.Array(projectActivityTable.Doc),
  threadCount: Schema.Number,
});
export type ProjectDetailsResult = typeof ProjectDetailsResult.Type;

export const PublicProjectProjectionResult = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  teamSlug: Schema.String,
  teamName: Schema.String,
  parentProjectId: Schema.NullOr(Schema.String),
  slug: Schema.String,
  name: Schema.String,
  icon: Schema.optional(Schema.String),
  description: Schema.String,
  publicSummary: Schema.String,
  goal: Schema.String,
  license: Schema.String,
  githubRepo: Schema.String,
  trackedPaths: Schema.Array(Schema.String),
  issueQuery: Schema.optional(ProjectIssueQuerySchema),
  dependencies: Schema.Array(ProjectDependencySchema),
  publicMilestones: Schema.Array(PublicProjectMilestoneSchema),
  memoryDoc: Schema.optional(Schema.String),
  pinned: Schema.Boolean,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type PublicProjectProjectionResult =
  typeof PublicProjectProjectionResult.Type;

export const ProjectErrorUnion = Schema.Union([
  InvalidProjectError,
  ProjectNotFoundError,
  ProjectAccessDeniedError,
]);

export default GroupSpec.make()
  // ---- Public authenticated queries & mutations ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      args: () => ({
        teamId: Schema.optional(Schema.String),
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(projectsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => ({ projectId: Schema.String }),
      returns: () => Schema.NullOr(projectsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getDetails",
      args: () => ({ projectId: Schema.String }),
      returns: () => Schema.NullOr(ProjectDetailsResult),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "matchByRepo",
      args: () => ({
        githubRepo: Schema.String,
        teamId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.NullOr(projectsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsert",
      args: () => ({
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        parentProjectId: Schema.optional(Schema.String),
        name: Schema.String,
        slug: Schema.optional(Schema.String),
        icon: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        publicSummary: Schema.optional(Schema.String),
        license: Schema.optional(Schema.String),
        trackedPaths: Schema.optional(Schema.Array(Schema.String)),
        issueQuery: Schema.optional(ProjectIssueQuerySchema),
        dependencies: Schema.optional(Schema.Array(ProjectDependencySchema)),
        publicMilestones: Schema.optional(Schema.Array(PublicProjectMilestoneSchema)),
        goal: Schema.optional(Schema.String),
        githubRepo: Schema.optional(Schema.String),
        repos: Schema.optional(Schema.Array(EnvironmentRepoSchema)),
        instructions: Schema.optional(Schema.String),
        coordinatorConversationId: Schema.optional(Schema.String),
        defaultEnvironmentId: Schema.optional(Schema.String),
        defaultModel: Schema.optional(Schema.String),
        coordinatorProviderAccountId: Schema.optional(Schema.String),
        coordinatorModel: Schema.optional(Schema.String),
        coordinatorEffort: Schema.optional(EffortLevelSchema),
        coordinatorHarness: Schema.optional(ProjectHarnessSettingSchema),
        threadProviderAccountId: Schema.optional(Schema.String),
        threadModel: Schema.optional(Schema.String),
        threadEffort: Schema.optional(EffortLevelSchema),
        threadHarness: Schema.optional(ProjectHarnessSettingSchema),
        defaultExecutionTarget: Schema.optional(ProjectDefaultExecutionTargetSchema),
        maxConcurrentThreads: Schema.optional(Schema.Number),
        allowedPathGlobs: Schema.optional(Schema.Array(Schema.String)),
        forbiddenPathGlobs: Schema.optional(Schema.Array(Schema.String)),
        maxFixIterationsPerPr: Schema.optional(Schema.Number),
        maxThreadWallClockMs: Schema.optional(Schema.Number),
        maxThreadCostUsd: Schema.optional(Schema.Number),
        dailyBudgetUsd: Schema.optional(Schema.Number),
        planBeforeStart: Schema.optional(Schema.Boolean),
        autoContinueOnLimitReset: Schema.optional(Schema.Boolean),
        paused: Schema.optional(Schema.Boolean),
        memoryDoc: Schema.optional(Schema.String),
        defaultTools: Schema.optional(Schema.Array(Schema.String)),
        visibility: Schema.optional(ProjectVisibilitySchema),
        pinned: Schema.optional(Schema.Boolean),
        archived: Schema.optional(Schema.Boolean),
      }),
      returns: () => projectsTable.Doc,
      error: () => ProjectErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "setArchived",
      args: () => ({
        projectId: Schema.String,
        archived: Schema.Boolean,
      }),
      returns: () => projectsTable.Doc,
      error: () => ProjectErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "remove",
      args: () => ({ projectId: Schema.String }),
      returns: () => Schema.Null,
      error: () => ProjectErrorUnion,
    }).middleware(RequireAccount),
  )
  // ---- Internal server bridge for REST/SSR parity ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(projectsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () => Schema.NullOr(projectsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        parentProjectId: Schema.optional(Schema.String),
        name: Schema.String,
        slug: Schema.optional(Schema.String),
        icon: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        publicSummary: Schema.optional(Schema.String),
        license: Schema.optional(Schema.String),
        trackedPaths: Schema.optional(Schema.Array(Schema.String)),
        issueQuery: Schema.optional(ProjectIssueQuerySchema),
        dependencies: Schema.optional(Schema.Array(ProjectDependencySchema)),
        publicMilestones: Schema.optional(Schema.Array(PublicProjectMilestoneSchema)),
        goal: Schema.optional(Schema.String),
        githubRepo: Schema.optional(Schema.String),
        repos: Schema.optional(Schema.Array(EnvironmentRepoSchema)),
        instructions: Schema.optional(Schema.String),
        coordinatorConversationId: Schema.optional(Schema.String),
        defaultEnvironmentId: Schema.optional(Schema.String),
        defaultModel: Schema.optional(Schema.String),
        coordinatorProviderAccountId: Schema.optional(Schema.String),
        coordinatorModel: Schema.optional(Schema.String),
        coordinatorEffort: Schema.optional(EffortLevelSchema),
        coordinatorHarness: Schema.optional(ProjectHarnessSettingSchema),
        threadProviderAccountId: Schema.optional(Schema.String),
        threadModel: Schema.optional(Schema.String),
        threadEffort: Schema.optional(EffortLevelSchema),
        threadHarness: Schema.optional(ProjectHarnessSettingSchema),
        defaultExecutionTarget: Schema.optional(ProjectDefaultExecutionTargetSchema),
        maxConcurrentThreads: Schema.optional(Schema.Number),
        allowedPathGlobs: Schema.optional(Schema.Array(Schema.String)),
        forbiddenPathGlobs: Schema.optional(Schema.Array(Schema.String)),
        maxFixIterationsPerPr: Schema.optional(Schema.Number),
        maxThreadWallClockMs: Schema.optional(Schema.Number),
        maxThreadCostUsd: Schema.optional(Schema.Number),
        dailyBudgetUsd: Schema.optional(Schema.Number),
        planBeforeStart: Schema.optional(Schema.Boolean),
        autoContinueOnLimitReset: Schema.optional(Schema.Boolean),
        paused: Schema.optional(Schema.Boolean),
        memoryDoc: Schema.optional(Schema.String),
        defaultTools: Schema.optional(Schema.Array(Schema.String)),
        visibility: Schema.optional(ProjectVisibilitySchema),
        pinned: Schema.optional(Schema.Boolean),
        archived: Schema.optional(Schema.Boolean),
      }),
      returns: () => projectsTable.Doc,
      error: () => ProjectErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "setArchivedInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        archived: Schema.Boolean,
      }),
      returns: () => projectsTable.Doc,
      error: () => ProjectErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () => Schema.Null,
      error: () => ProjectErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listPublicInternal",
      args: () => ({
        teamSlug: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(PublicProjectProjectionResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getPublicBySlugInternal",
      args: () => ({
        teamSlug: Schema.String,
        projectSlug: Schema.String,
      }),
      returns: () => Schema.NullOr(PublicProjectProjectionResult),
    }),
  );
