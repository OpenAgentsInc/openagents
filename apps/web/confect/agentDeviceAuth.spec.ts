import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import agentDeviceCodesTable from "./_generated/tables/agentDeviceCodes";
import {
  AgentDeviceAuthStatusSchema,
  ConversationAccessSchema,
} from "./shared/schemas";

export const DevicePollOutcomeSchema = Schema.Struct({
  outcome: Schema.Literals([
    "authorization_pending",
    "approved",
    "access_denied",
    "expired_token",
    "not_found",
    "slow_down",
  ]),
  doc: Schema.NullOr(agentDeviceCodesTable.Doc),
  encryptedToken: Schema.optional(Schema.String),
});

export const AgentTokenRecordSchema = Schema.Struct({
  tokenSessionId: Schema.String,
  clientName: Schema.String,
  scopes: Schema.Array(Schema.String),
  approvedTeamId: Schema.optional(Schema.String),
  approvedProjectId: Schema.optional(Schema.String),
  approvedDefaultAccess: Schema.optional(ConversationAccessSchema),
  status: AgentDeviceAuthStatusSchema,
  createdMs: Schema.Number,
  approvedAtMs: Schema.optional(Schema.Number),
  tokenExpiresAtMs: Schema.optional(Schema.Number),
  revokedAtMs: Schema.optional(Schema.Number),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createDeviceCodeInternal",
      args: () => ({
        deviceCodeHash: Schema.String,
        userCode: Schema.String,
        clientName: Schema.String,
        requestedScopes: Schema.Array(Schema.String),
        teamHint: Schema.optional(Schema.String),
        projectHint: Schema.optional(Schema.String),
        accessHint: Schema.optional(ConversationAccessSchema),
        createdMs: Schema.Number,
        expiresAtMs: Schema.Number,
      }),
      returns: () => agentDeviceCodesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getDeviceCodeByUserCodeInternal",
      args: () => ({
        userCode: Schema.String,
      }),
      returns: () => Schema.NullOr(agentDeviceCodesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "approveDeviceCodeInternal",
      args: () => ({
        userCode: Schema.String,
        approvedByAccountId: Schema.String,
        approvedTeamId: Schema.optional(Schema.String),
        approvedProjectId: Schema.optional(Schema.String),
        approvedDefaultAccess: Schema.optional(ConversationAccessSchema),
        approvedScopes: Schema.Array(Schema.String),
        tokenSessionId: Schema.String,
        encryptedToken: Schema.String,
        tokenExpiresAtMs: Schema.Number,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          reason: Schema.optional(Schema.String),
          doc: Schema.NullOr(agentDeviceCodesTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "denyDeviceCodeInternal",
      args: () => ({
        userCode: Schema.String,
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.Struct({ ok: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "pollDeviceCodeInternal",
      args: () => ({
        deviceCodeHash: Schema.String,
        minIntervalMs: Schema.optional(Schema.Number),
        nowMs: Schema.Number,
      }),
      returns: () => DevicePollOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordIssuedAgentTokenInternal",
      args: () => ({
        deviceCodeHash: Schema.String,
        userCode: Schema.String,
        clientName: Schema.String,
        approvedByAccountId: Schema.String,
        approvedTeamId: Schema.optional(Schema.String),
        approvedProjectId: Schema.optional(Schema.String),
        approvedDefaultAccess: Schema.optional(ConversationAccessSchema),
        approvedScopes: Schema.Array(Schema.String),
        tokenSessionId: Schema.String,
        tokenExpiresAtMs: Schema.Number,
        nowMs: Schema.Number,
      }),
      returns: () => agentDeviceCodesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAgentTokensByAccountInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(AgentTokenRecordSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeAgentTokenInternal",
      args: () => ({
        accountId: Schema.String,
        tokenSessionId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.Struct({ ok: Schema.Boolean }),
    }),
  );
