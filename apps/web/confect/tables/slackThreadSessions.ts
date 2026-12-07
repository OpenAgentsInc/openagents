import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { SlackExecutionTargetSchema } from "./slackWorkspaces";

/**
 * Durable multiplayer Slack thread -> OpenAgents ManagedSession / Conversation binding.
 */
export default Table.make(() =>
  Schema.Struct({
    threadKey: Schema.String,
    teamId: Schema.String,
    slackTeamId: Schema.String,
    slackChannelId: Schema.String,
    threadTs: Schema.String,
    sessionId: Schema.String,
    projectId: Schema.String,
    personaName: Schema.String,
    executionTarget: SlackExecutionTargetSchema,
    model: Schema.String,
    statusMessageTs: Schema.optional(Schema.String),
    tainted: Schema.Boolean,
    archived: Schema.Boolean,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_threadKey", ["threadKey"])
  .index("by_sessionId", ["sessionId"])
  .index("by_team_updated", ["teamId", "updatedMs"]);
