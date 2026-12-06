import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  EffortLevelSchema,
  EnvironmentRepoSchema,
  ProjectDefaultExecutionTargetSchema,
  ProjectDependencySchema,
  ProjectHarnessSettingSchema,
  ProjectIssueQuerySchema,
  ProjectVisibilitySchema,
  PublicProjectMilestoneSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    projectId: Schema.String,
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
    githubRepo: Schema.String,
    repos: Schema.optional(Schema.Array(EnvironmentRepoSchema)),
    instructions: Schema.String,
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
    memoryUpdatedMs: Schema.optional(Schema.Number),
    defaultTools: Schema.optional(Schema.Array(Schema.String)),
    visibility: Schema.optional(ProjectVisibilitySchema),
    pinned: Schema.optional(Schema.Boolean),
    archived: Schema.optional(Schema.Boolean),
    revision: Schema.optional(Schema.Number),
    targetLaunchMs: Schema.optional(Schema.Number),
    availableEngineerDays: Schema.optional(Schema.Number),
    riskBufferPct: Schema.optional(Schema.Number),
    defaultVaultIds: Schema.optional(Schema.Array(Schema.String)),
    defaultMemoryStoreIds: Schema.optional(Schema.Array(Schema.String)),
    createdByAccountId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account", ["accountId", "updatedMs"])
  .index("by_account_projectId", ["accountId", "projectId"])
  .index("by_account_repo", ["accountId", "githubRepo"])
  .index("by_team", ["teamId", "updatedMs"])
  .index("by_team_slug", ["teamId", "slug"])
  .index("by_visibility", ["visibility", "updatedMs"])
  .index("by_projectId", ["projectId"]);
