import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { SlackExecutionTargetSchema } from "./slackWorkspaces";

export const SlackChannelVisibilitySchema = Schema.Literals([
  "public",
  "private",
  "slack_connect",
  "dm",
]);

export const SlackAmbientModeSchema = Schema.Literals([
  "active",
  "mentions_only",
]);

export const SlackInvocationPolicySchema = Schema.Literals([
  "workspace_members",
  "team_members_only",
  "rbac_capability_only",
]);

/**
 * Pre-join and active Slack channel bindings (`slkb_`) mapping Slack channels to
 * OpenAgents Projects, department personas, execution worlds, taint rules, and USD caps.
 */
export default Table.make(() =>
  Schema.Struct({
    bindingId: Schema.String,
    teamId: Schema.String,
    slackTeamId: Schema.String,
    slackChannelId: Schema.String,
    slackChannelName: Schema.String,
    channelVisibility: SlackChannelVisibilitySchema,
    botJoined: Schema.Boolean,
    projectId: Schema.String,
    agentPersonaName: Schema.String,
    executionTarget: SlackExecutionTargetSchema,
    model: Schema.String,
    environmentId: Schema.optional(Schema.String),
    ambientMode: SlackAmbientModeSchema,
    ambientWindowMessages: Schema.Number,
    unmentionedCount: Schema.Number,
    allowSlackConnectReplies: Schema.Boolean,
    allowGuestInvocations: Schema.Boolean,
    allowPersonalConnectors: Schema.Boolean,
    invocationPolicy: SlackInvocationPolicySchema,
    monthlyBudgetUsdMicros: Schema.Number,
    spentMonthUsdMicros: Schema.Number,
    spentMonthKey: Schema.String,
    alert75SentMonth: Schema.optional(Schema.String),
    alert95SentMonth: Schema.optional(Schema.String),
    revision: Schema.Number,
    updatedByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_bindingId", ["bindingId"])
  .index("by_slack_channel", ["slackTeamId", "slackChannelId"])
  .index("by_team_updated", ["teamId", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"]);
