import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import slackActivityLogsTable from "./_generated/tables/slackActivityLogs";
import slackChannelBindingsTable from "./_generated/tables/slackChannelBindings";
import slackThreadSessionsTable from "./_generated/tables/slackThreadSessions";
import slackWorkspacesTable from "./_generated/tables/slackWorkspaces";
import {
  SlackActivityStatusSchema,
  SlackSurfaceKindSchema,
} from "./tables/slackActivityLogs";
import {
  SlackAmbientModeSchema,
  SlackChannelVisibilitySchema,
  SlackInvocationPolicySchema,
} from "./tables/slackChannelBindings";
import {
  SlackDmPolicySchema,
  SlackExecutionTargetSchema,
  SlackTransportModeSchema,
} from "./tables/slackWorkspaces";

/**
 * Strictly server-internal Confect function group (`internalQuery` / `internalMutation`)
 * for OpenAgents Pro Slack Agent workspace credentials (`secretEnc`), channel bindings,
 * durable thread-session mappings, and compliance activity logs.
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSlackWorkspaceInternal",
      args: () => ({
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
        nowMs: Schema.Number,
      }),
      returns: () => slackWorkspacesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSlackWorkspaceByTeamInternal",
      args: () => ({ teamId: Schema.String }),
      returns: () => Schema.NullOr(slackWorkspacesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSlackWorkspaceBySlackTeamInternal",
      args: () => ({ slackTeamId: Schema.String }),
      returns: () => Schema.NullOr(slackWorkspacesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAllSlackWorkspacesInternal",
      args: () => ({}),
      returns: () => Schema.Array(slackWorkspacesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteSlackWorkspaceByTeamInternal",
      args: () => ({ teamId: Schema.String }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSlackChannelBindingInternal",
      args: () => ({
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
        updatedByAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => slackChannelBindingsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listSlackChannelsByTeamInternal",
      args: () => ({ teamId: Schema.String }),
      returns: () => Schema.Array(slackChannelBindingsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSlackChannelBindingInternal",
      args: () => ({
        slackTeamId: Schema.String,
        slackChannelId: Schema.String,
      }),
      returns: () => Schema.NullOr(slackChannelBindingsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSlackThreadSessionInternal",
      args: () => ({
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
        nowMs: Schema.Number,
      }),
      returns: () => slackThreadSessionsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSlackThreadSessionInternal",
      args: () => ({ threadKey: Schema.String }),
      returns: () => Schema.NullOr(slackThreadSessionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSlackActivityInternal",
      args: () => ({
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
        nowMs: Schema.Number,
      }),
      returns: () => slackActivityLogsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listSlackActivityByTeamInternal",
      args: () => ({
        teamId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(slackActivityLogsTable.Doc),
    }),
  );
