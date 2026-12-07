import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { SlackExecutionTargetSchema } from "./slackWorkspaces";

export const SlackSurfaceKindSchema = Schema.Literals([
  "channel",
  "thread",
  "dm",
  "assistant",
  "slash_command",
  "ambient",
]);

export const SlackActivityStatusSchema = Schema.Literals([
  "running",
  "completed",
  "steered",
  "stopped",
  "approval_required",
  "declined_budget",
  "declined_policy",
  "error",
]);

/**
 * Real-time Activity Log and Compliance export rows for OpenAgents in Slack.
 */
export default Table.make(() =>
  Schema.Struct({
    activityId: Schema.String,
    teamId: Schema.String,
    slackChannelId: Schema.String,
    slackChannelName: Schema.String,
    threadTs: Schema.String,
    sessionId: Schema.String,
    surface: SlackSurfaceKindSchema,
    actorSlackUserId: Schema.String,
    actorLabel: Schema.String,
    executionTarget: SlackExecutionTargetSchema,
    model: Schema.String,
    tainted: Schema.Boolean,
    status: SlackActivityStatusSchema,
    costUsdMicros: Schema.Number,
    summary: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_activityId", ["activityId"])
  .index("by_team_created", ["teamId", "createdMs"])
  .index("by_sessionId", ["sessionId", "createdMs"]);
