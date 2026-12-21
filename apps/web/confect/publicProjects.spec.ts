import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ProjectDependencySchema,
  ProjectIssueQuerySchema,
  ProjectVisibilitySchema,
  PublicProjectGitHubMilestoneSchema,
  PublicProjectMilestoneSchema,
  PublicProjectTelemetryStatSchema,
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

export const PublicProjectDocResult = Schema.Struct({
  projectId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  parentProjectId: Schema.optional(Schema.String),
  slug: Schema.String,
  name: Schema.String,
  icon: Schema.optional(Schema.String),
  visibility: ProjectVisibilitySchema,
  statusLabel: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  publicSummary: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  githubRepo: Schema.String,
  companionRepos: Schema.optional(Schema.Array(Schema.String)),
  githubMilestones: Schema.optional(
    Schema.Array(PublicProjectGitHubMilestoneSchema),
  ),
  trackedPaths: Schema.optional(Schema.Array(Schema.String)),
  issueQuery: Schema.optional(ProjectIssueQuerySchema),
  dependencies: Schema.optional(Schema.Array(ProjectDependencySchema)),
  milestones: Schema.optional(Schema.Array(PublicProjectMilestoneSchema)),
  telemetry: Schema.optional(Schema.Array(PublicProjectTelemetryStatSchema)),
  planDocPath: Schema.optional(Schema.String),
  planMarkdown: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
  createdByAccountId: Schema.optional(Schema.String),
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
});
export type PublicProjectDocResult = typeof PublicProjectDocResult.Type;

export const PublicProjectProjectionResult = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  teamSlug: Schema.String,
  teamName: Schema.String,
  parentProjectId: Schema.NullOr(Schema.String),
  slug: Schema.String,
  name: Schema.String,
  icon: Schema.optional(Schema.String),
  statusLabel: Schema.optional(Schema.String),
  description: Schema.String,
  publicSummary: Schema.String,
  goal: Schema.String,
  license: Schema.String,
  githubRepo: Schema.String,
  companionRepos: Schema.optional(Schema.Array(Schema.String)),
  githubMilestones: Schema.optional(
    Schema.Array(PublicProjectGitHubMilestoneSchema),
  ),
  trackedPaths: Schema.Array(Schema.String),
  issueQuery: Schema.optional(ProjectIssueQuerySchema),
  dependencies: Schema.Array(ProjectDependencySchema),
  publicMilestones: Schema.Array(PublicProjectMilestoneSchema),
  telemetry: Schema.optional(Schema.Array(PublicProjectTelemetryStatSchema)),
  planDocPath: Schema.optional(Schema.String),
  memoryDoc: Schema.String,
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

const upsertArgs = () => ({
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  parentProjectId: Schema.optional(Schema.String),
  name: Schema.String,
  slug: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  visibility: Schema.optional(ProjectVisibilitySchema),
  statusLabel: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  publicSummary: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  githubRepo: Schema.optional(Schema.String),
  companionRepos: Schema.optional(Schema.Array(Schema.String)),
  githubMilestones: Schema.optional(
    Schema.Array(PublicProjectGitHubMilestoneSchema),
  ),
  trackedPaths: Schema.optional(Schema.Array(Schema.String)),
  issueQuery: Schema.optional(ProjectIssueQuerySchema),
  dependencies: Schema.optional(Schema.Array(ProjectDependencySchema)),
  milestones: Schema.optional(Schema.Array(PublicProjectMilestoneSchema)),
  telemetry: Schema.optional(Schema.Array(PublicProjectTelemetryStatSchema)),
  planDocPath: Schema.optional(Schema.String),
  planMarkdown: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      args: () => ({
        teamId: Schema.optional(Schema.String),
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(PublicProjectDocResult),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => ({ projectId: Schema.String }),
      returns: () => Schema.NullOr(PublicProjectDocResult),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsert",
      args: upsertArgs,
      returns: () => PublicProjectDocResult,
      error: () => ProjectErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "remove",
      args: () => ({ projectId: Schema.String }),
      returns: () => Schema.Boolean,
      error: () => ProjectErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(PublicProjectDocResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () => Schema.NullOr(PublicProjectDocResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertInternal",
      args: () => ({
        accountId: Schema.String,
        ...upsertArgs(),
      }),
      returns: () => PublicProjectDocResult,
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
      returns: () => PublicProjectDocResult,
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
      returns: () => Schema.Boolean,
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
