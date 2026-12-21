import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ProjectDependencySchema,
  ProjectIssueQuerySchema,
  ProjectVisibilitySchema,
  PublicProjectGitHubMilestoneSchema,
  PublicProjectMilestoneSchema,
  PublicProjectTelemetryStatSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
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
  }),
)
  .index("by_projectId", ["projectId"])
  .index("by_account", ["accountId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"])
  .index("by_team_slug", ["teamId", "slug"])
  .index("by_visibility", ["visibility", "updatedMs"]);
