import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import agentRegistrationsTable from "./_generated/tables/agentRegistrations";
import { AgentCreditGrantStatusSchema } from "./tables/agentRegistrations";

export const AgentRegistrationPollOutcomeSchema = Schema.Struct({
  outcome: Schema.Literals([
    "pending_github",
    "completed",
    "claimed",
    "expired",
    "not_found",
  ]),
  doc: Schema.NullOr(agentRegistrationsTable.Doc),
  encryptedApiKey: Schema.optional(Schema.String),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createRegistrationInternal",
      args: () => ({
        registrationId: Schema.String,
        registrationTokenHash: Schema.String,
        claimCode: Schema.String,
        accountId: Schema.String,
        agentName: Schema.String,
        keyLabel: Schema.String,
        minTier: Schema.String,
        createdMs: Schema.Number,
        expiresAtMs: Schema.Number,
      }),
      returns: () => agentRegistrationsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRegistrationByClaimCodeInternal",
      args: () => ({
        claimCode: Schema.String,
      }),
      returns: () => Schema.NullOr(agentRegistrationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRegistrationByIdInternal",
      args: () => ({
        registrationId: Schema.String,
      }),
      returns: () => Schema.NullOr(agentRegistrationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRegistrationByTokenHashInternal",
      args: () => ({
        registrationTokenHash: Schema.String,
      }),
      returns: () => Schema.NullOr(agentRegistrationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "completeRegistrationInternal",
      args: () => ({
        registrationId: Schema.String,
        githubUserId: Schema.String,
        githubLogin: Schema.String,
        githubName: Schema.String,
        githubEmail: Schema.String,
        apiKeyId: Schema.String,
        apiKeyPrefix: Schema.String,
        encryptedApiKey: Schema.String,
        scopes: Schema.Array(Schema.String),
        creditGrantId: Schema.optional(Schema.String),
        creditGrantedMicros: Schema.Number,
        creditGrantStatus: AgentCreditGrantStatusSchema,
        creditExpiresAtMs: Schema.optional(Schema.Number),
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          reason: Schema.optional(Schema.String),
          doc: Schema.NullOr(agentRegistrationsTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "pollRegistrationInternal",
      args: () => ({
        registrationTokenHash: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => AgentRegistrationPollOutcomeSchema,
    }),
  );
