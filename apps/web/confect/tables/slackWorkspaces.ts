import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const SlackTransportModeSchema = Schema.Literals([
  "socket_and_http",
  "socket_only",
  "http_only",
]);

export const SlackDmPolicySchema = Schema.Literals([
  "enabled",
  "team_members_only",
  "disabled",
]);

export const SlackExecutionTargetSchema = Schema.Literals([
  "self_hosted_agent_q",
  "cloud",
]);

/**
 * Strictly server-internal Slack workspace credentials & team-wide Slack Agent policy.
 * `botTokenEnc`, `appTokenEnc`, and `signingSecretEnc` are AES-256-GCM + AAD encrypted
 * and NEVER returned by any public query.
 */
export default Table.make(() =>
  Schema.Struct({
    connectionId: Schema.String,
    teamId: Schema.String,
    slackTeamId: Schema.String,
    slackTeamName: Schema.String,
    botUserId: Schema.String,
    botUserName: Schema.String,
    botAppId: Schema.optional(Schema.String),
    transportMode: SlackTransportModeSchema,
    botTokenEnc: Schema.optional(Schema.String),
    appTokenEnc: Schema.optional(Schema.String),
    signingSecretEnc: Schema.optional(Schema.String),
    keyVersion: Schema.String,
    dmPolicy: SlackDmPolicySchema,
    defaultExecutionTarget: SlackExecutionTargetSchema,
    defaultModel: Schema.String,
    defaultEnvironmentId: Schema.optional(Schema.String),
    teamMonthlyBudgetUsdMicros: Schema.Number,
    teamSpentMonthUsdMicros: Schema.Number,
    spentMonthKey: Schema.String,
    defaultChannelBudgetUsdMicros: Schema.Number,
    updatedByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_connectionId", ["connectionId"])
  .index("by_teamId", ["teamId"])
  .index("by_slackTeamId", ["slackTeamId"]);
