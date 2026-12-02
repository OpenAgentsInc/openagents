import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  AgentRuntimeCapabilitiesSchema,
  AgentRuntimeHostScopeSchema,
  AgentRuntimeKindSchema,
  AgentRuntimeStatusSchema,
  AgentRuntimeTransportConfigSchema,
} from "../shared/schemas";

/**
 * Pluggable `AgentRuntime` registry records (#44 / ACP-3).
 *
 * Scoped by `accountId` + optional `teamId`. NEVER stores raw secrets, API keys,
 * OAuth tokens, or private keys — secret references use `envSecretKeys` or
 * `authSecretRef` pointing to encrypted vault / 1Password entries.
 */
export default Table.make(() =>
  Schema.Struct({
    runtimeId: Schema.String,
    accountId: Schema.String,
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
    managedPolicyLocked: Schema.Boolean,
    providerAccountId: Schema.optional(Schema.String),
    lastCheckedAtMs: Schema.optional(Schema.Number),
    lastError: Schema.optional(Schema.String),
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_runtimeId", ["runtimeId"])
  .index("by_accountId", ["accountId", "updatedAtMs"])
  .index("by_account_runtimeId", ["accountId", "runtimeId"])
  .index("by_teamId", ["teamId", "updatedAtMs"])
  .index("by_account_desktopHostId", ["accountId", "desktopHostId"]);
