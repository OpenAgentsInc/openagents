import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import agentRuntimesTable from "./_generated/tables/agentRuntimes";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  AgentRuntimeCapabilitiesSchema,
  AgentRuntimeHostScopeSchema,
  AgentRuntimeKindSchema,
  AgentRuntimeStatusSchema,
  AgentRuntimeTransportConfigSchema,
} from "./shared/schemas";

export class AgentRuntimeForbiddenError extends Schema.TaggedError<
  AgentRuntimeForbiddenError,
  { readonly brand: unique symbol }
>()("AgentRuntimeForbiddenError", {
  reason: Schema.String,
}) {}

export class InvalidAgentRuntimeError extends Schema.TaggedError<
  InvalidAgentRuntimeError,
  { readonly brand: unique symbol }
>()("InvalidAgentRuntimeError", {
  reason: Schema.String,
}) {}

const AgentRuntimeErrorUnion = Schema.Union([
  AgentRuntimeForbiddenError,
  InvalidAgentRuntimeError,
]);

const UpsertRuntimeFields = {
  runtimeId: Schema.String,
  teamId: Schema.optional(Schema.String),
  displayName: Schema.String,
  kind: AgentRuntimeKindSchema,
  registryAgentId: Schema.optional(Schema.String),
  transportConfig: AgentRuntimeTransportConfigSchema,
  hostScope: AgentRuntimeHostScopeSchema,
  desktopHostId: Schema.optional(Schema.String),
  capabilities: AgentRuntimeCapabilitiesSchema,
  status: AgentRuntimeStatusSchema,
  version: Schema.optional(Schema.String),
  managedPolicyLocked: Schema.optional(Schema.Boolean),
  providerAccountId: Schema.optional(Schema.String),
  lastCheckedAtMs: Schema.optional(Schema.Number),
  lastError: Schema.optional(Schema.String),
  nowMs: Schema.optional(Schema.Number),
};

export default GroupSpec.make()
  // ---- Public functions (RequireAccount) ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listByAccount",
      args: () => ({
        teamId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(agentRuntimesTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listByTeam",
      args: () => ({
        teamId: Schema.String,
      }),
      returns: () => Schema.Array(agentRuntimesTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getById",
      args: () => ({
        runtimeId: Schema.String,
      }),
      returns: () => Schema.NullOr(agentRuntimesTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsert",
      args: () => UpsertRuntimeFields,
      returns: () => agentRuntimesTable.Doc,
      error: () => AgentRuntimeErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "patchStatus",
      args: () => ({
        runtimeId: Schema.String,
        status: AgentRuntimeStatusSchema,
        lastError: Schema.optional(Schema.String),
        clearLastError: Schema.optional(Schema.Boolean),
        lastCheckedAtMs: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(agentRuntimesTable.Doc),
      error: () => AgentRuntimeForbiddenError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "remove",
      args: () => ({
        runtimeId: Schema.String,
      }),
      returns: () => Schema.Struct({ removed: Schema.Boolean }),
      error: () => AgentRuntimeForbiddenError,
    }).middleware(RequireAccount),
  )
  // ---- Strictly server-internal functions (ConvexAdminClient backend) ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listByAccountInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(agentRuntimesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listByTeamInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.String,
      }),
      returns: () => Schema.Array(agentRuntimesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getByIdInternal",
      args: () => ({
        accountId: Schema.String,
        runtimeId: Schema.String,
      }),
      returns: () => Schema.NullOr(agentRuntimesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertInternal",
      args: () => ({
        accountId: Schema.String,
        ...UpsertRuntimeFields,
      }),
      returns: () => agentRuntimesTable.Doc,
      error: () => AgentRuntimeErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "patchStatusInternal",
      args: () => ({
        accountId: Schema.String,
        runtimeId: Schema.String,
        status: AgentRuntimeStatusSchema,
        lastError: Schema.optional(Schema.String),
        clearLastError: Schema.optional(Schema.Boolean),
        lastCheckedAtMs: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(agentRuntimesTable.Doc),
      error: () => AgentRuntimeForbiddenError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeInternal",
      args: () => ({
        accountId: Schema.String,
        runtimeId: Schema.String,
      }),
      returns: () => Schema.Struct({ removed: Schema.Boolean }),
      error: () => AgentRuntimeForbiddenError,
    }),
  );
