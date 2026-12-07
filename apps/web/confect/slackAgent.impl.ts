import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import slackAgentSpec from "./slackAgent.spec";

const upsertSlackWorkspaceInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "upsertSlackWorkspaceInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("slackWorkspaces")
        .index("by_teamId", (q) => q.eq("teamId", args.teamId))
        .first()
        .pipe(Effect.orDie);

      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const doc = {
        connectionId: Option.isSome(existing)
          ? existing.value.connectionId
          : args.connectionId,
        teamId: args.teamId,
        slackTeamId: args.slackTeamId,
        slackTeamName: args.slackTeamName,
        botUserId: args.botUserId,
        botUserName: args.botUserName,
        ...(args.botAppId !== undefined ? { botAppId: args.botAppId } : {}),
        transportMode: args.transportMode,
        ...(args.botTokenEnc !== undefined
          ? { botTokenEnc: args.botTokenEnc }
          : Option.isSome(existing) && existing.value.botTokenEnc !== undefined
            ? { botTokenEnc: existing.value.botTokenEnc }
            : {}),
        ...(args.appTokenEnc !== undefined
          ? { appTokenEnc: args.appTokenEnc }
          : Option.isSome(existing) && existing.value.appTokenEnc !== undefined
            ? { appTokenEnc: existing.value.appTokenEnc }
            : {}),
        ...(args.signingSecretEnc !== undefined
          ? { signingSecretEnc: args.signingSecretEnc }
          : Option.isSome(existing) && existing.value.signingSecretEnc !== undefined
            ? { signingSecretEnc: existing.value.signingSecretEnc }
            : {}),
        keyVersion: args.keyVersion,
        dmPolicy: args.dmPolicy,
        defaultExecutionTarget: args.defaultExecutionTarget,
        defaultModel: args.defaultModel,
        ...(args.defaultEnvironmentId !== undefined
          ? { defaultEnvironmentId: args.defaultEnvironmentId }
          : {}),
        teamMonthlyBudgetUsdMicros: args.teamMonthlyBudgetUsdMicros,
        teamSpentMonthUsdMicros: args.teamSpentMonthUsdMicros,
        spentMonthKey: args.spentMonthKey,
        defaultChannelBudgetUsdMicros: args.defaultChannelBudgetUsdMicros,
        updatedByAccountId: args.updatedByAccountId,
        createdMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("slackWorkspaces")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader.table("slackWorkspaces").get(existing.value._id).pipe(Effect.orDie);
      }
      const id = yield* writer.table("slackWorkspaces").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("slackWorkspaces").get(id).pipe(Effect.orDie);
    }),
);

const getSlackWorkspaceByTeamInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "getSlackWorkspaceByTeamInternal",
  ({ teamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("slackWorkspaces")
        .index("by_teamId", (q) => q.eq("teamId", teamId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const getSlackWorkspaceBySlackTeamInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "getSlackWorkspaceBySlackTeamInternal",
  ({ slackTeamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("slackWorkspaces")
        .index("by_slackTeamId", (q) => q.eq("slackTeamId", slackTeamId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const listAllSlackWorkspacesInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "listAllSlackWorkspacesInternal",
  () =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("slackWorkspaces")
        .index("by_creation_time")
        .collect()
        .pipe(Effect.orDie);
    }),
);

const deleteSlackWorkspaceByTeamInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "deleteSlackWorkspaceByTeamInternal",
  ({ teamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("slackWorkspaces")
        .index("by_teamId", (q) => q.eq("teamId", teamId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found)) return false;
      yield* writer.table("slackWorkspaces").delete(found.value._id).pipe(Effect.orDie);
      return true;
    }),
);

const upsertSlackChannelBindingInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "upsertSlackChannelBindingInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("slackChannelBindings")
        .index("by_slack_channel", (q) =>
          q.eq("slackTeamId", args.slackTeamId).eq("slackChannelId", args.slackChannelId),
        )
        .first()
        .pipe(Effect.orDie);

      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const revision = Option.isSome(existing) ? existing.value.revision + 1 : 1;
      const doc = {
        bindingId: Option.isSome(existing) ? existing.value.bindingId : args.bindingId,
        teamId: args.teamId,
        slackTeamId: args.slackTeamId,
        slackChannelId: args.slackChannelId,
        slackChannelName: args.slackChannelName,
        channelVisibility: args.channelVisibility,
        botJoined: args.botJoined,
        projectId: args.projectId,
        agentPersonaName: args.agentPersonaName,
        executionTarget: args.executionTarget,
        model: args.model,
        ...(args.environmentId !== undefined ? { environmentId: args.environmentId } : {}),
        ambientMode: args.ambientMode,
        ambientWindowMessages: args.ambientWindowMessages,
        unmentionedCount: args.unmentionedCount,
        allowSlackConnectReplies: args.allowSlackConnectReplies,
        allowGuestInvocations: args.allowGuestInvocations,
        allowPersonalConnectors: args.allowPersonalConnectors,
        invocationPolicy: args.invocationPolicy,
        monthlyBudgetUsdMicros: args.monthlyBudgetUsdMicros,
        spentMonthUsdMicros: args.spentMonthUsdMicros,
        spentMonthKey: args.spentMonthKey,
        ...(args.alert75SentMonth !== undefined
          ? { alert75SentMonth: args.alert75SentMonth }
          : {}),
        ...(args.alert95SentMonth !== undefined
          ? { alert95SentMonth: args.alert95SentMonth }
          : {}),
        revision,
        updatedByAccountId: args.updatedByAccountId,
        createdMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("slackChannelBindings")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("slackChannelBindings")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("slackChannelBindings").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("slackChannelBindings").get(id).pipe(Effect.orDie);
    }),
);

const listSlackChannelsByTeamInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "listSlackChannelsByTeamInternal",
  ({ teamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("slackChannelBindings")
        .index("by_team_updated", (q) => q.eq("teamId", teamId), "desc")
        .collect()
        .pipe(Effect.orDie);
    }),
);

const getSlackChannelBindingInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "getSlackChannelBindingInternal",
  ({ slackTeamId, slackChannelId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("slackChannelBindings")
        .index("by_slack_channel", (q) =>
          q.eq("slackTeamId", slackTeamId).eq("slackChannelId", slackChannelId),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertSlackThreadSessionInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "upsertSlackThreadSessionInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("slackThreadSessions")
        .index("by_threadKey", (q) => q.eq("threadKey", args.threadKey))
        .first()
        .pipe(Effect.orDie);

      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const doc = {
        threadKey: args.threadKey,
        teamId: args.teamId,
        slackTeamId: args.slackTeamId,
        slackChannelId: args.slackChannelId,
        threadTs: args.threadTs,
        sessionId: args.sessionId,
        projectId: args.projectId,
        personaName: args.personaName,
        executionTarget: args.executionTarget,
        model: args.model,
        ...(args.statusMessageTs !== undefined
          ? { statusMessageTs: args.statusMessageTs }
          : Option.isSome(existing) && existing.value.statusMessageTs !== undefined
            ? { statusMessageTs: existing.value.statusMessageTs }
            : {}),
        tainted: args.tainted,
        archived: args.archived,
        createdMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("slackThreadSessions")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("slackThreadSessions")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("slackThreadSessions").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("slackThreadSessions").get(id).pipe(Effect.orDie);
    }),
);

const getSlackThreadSessionInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "getSlackThreadSessionInternal",
  ({ threadKey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("slackThreadSessions")
        .index("by_threadKey", (q) => q.eq("threadKey", threadKey))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertSlackActivityInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "upsertSlackActivityInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("slackActivityLogs")
        .index("by_activityId", (q) => q.eq("activityId", args.activityId))
        .first()
        .pipe(Effect.orDie);

      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const doc = {
        activityId: args.activityId,
        teamId: args.teamId,
        slackChannelId: args.slackChannelId,
        slackChannelName: args.slackChannelName,
        threadTs: args.threadTs,
        sessionId: args.sessionId,
        surface: args.surface,
        actorSlackUserId: args.actorSlackUserId,
        actorLabel: args.actorLabel,
        executionTarget: args.executionTarget,
        model: args.model,
        tainted: args.tainted,
        status: args.status,
        costUsdMicros: args.costUsdMicros,
        summary: args.summary,
        createdMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("slackActivityLogs")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("slackActivityLogs")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("slackActivityLogs").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("slackActivityLogs").get(id).pipe(Effect.orDie);
    }),
);

const listSlackActivityByTeamInternal = FunctionImpl.make(
  schema,
  slackAgentSpec,
  "listSlackActivityByTeamInternal",
  ({ teamId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const max =
        limit === undefined || !Number.isFinite(limit)
          ? 50
          : Math.max(1, Math.min(200, Math.floor(limit)));
      return yield* reader
        .table("slackActivityLogs")
        .index("by_team_created", (q) => q.eq("teamId", teamId), "desc")
        .take(max)
        .pipe(Effect.orDie);
    }),
);

export default GroupImpl.make(schema, slackAgentSpec).pipe(
  Layer.provide(upsertSlackWorkspaceInternal),
  Layer.provide(getSlackWorkspaceByTeamInternal),
  Layer.provide(getSlackWorkspaceBySlackTeamInternal),
  Layer.provide(listAllSlackWorkspacesInternal),
  Layer.provide(deleteSlackWorkspaceByTeamInternal),
  Layer.provide(upsertSlackChannelBindingInternal),
  Layer.provide(listSlackChannelsByTeamInternal),
  Layer.provide(getSlackChannelBindingInternal),
  Layer.provide(upsertSlackThreadSessionInternal),
  Layer.provide(getSlackThreadSessionInternal),
  Layer.provide(upsertSlackActivityInternal),
  Layer.provide(listSlackActivityByTeamInternal),
  GroupImpl.finalize,
);
