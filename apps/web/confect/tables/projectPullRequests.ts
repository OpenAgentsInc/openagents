import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { PullRequestStatusSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    prId: Schema.String,
    projectId: Schema.String,
    conversationId: Schema.String,
    repoSlug: Schema.String,
    prNumber: Schema.Number,
    title: Schema.String,
    url: Schema.String,
    branchName: Schema.String,
    status: PullRequestStatusSchema,
    additions: Schema.Number,
    deletions: Schema.Number,
    ciPassed: Schema.Number,
    ciInProgress: Schema.Number,
    ciFailed: Schema.Number,
    autoFixCi: Schema.Boolean,
    autoMerge: Schema.Boolean,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_prId", ["prId"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_conversation", ["conversationId", "updatedMs"])
  .index("by_repo_pr", ["repoSlug", "prNumber"])
  .index("by_repo_branch", ["repoSlug", "branchName"]);
