import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import mcpCredentialsTable from "./_generated/tables/mcpCredentials";
import { McpCredentialKindSchema } from "./tables/mcpCredentials";

/**
 * Strictly server-internal Confect group for encrypted MCP connectors,
 * OAuth 2.1 tokens, DCR/CIMD client registrations, and single-use PKCE
 * transactions. ZERO public queries or mutations are exposed.
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getCredentialInternal",
      args: () => ({
        lookupKey: Schema.String,
      }),
      returns: () => Schema.NullOr(mcpCredentialsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listProjectConnectorsAndTokensInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          connectors: Schema.Array(mcpCredentialsTable.Doc),
          tokens: Schema.Array(mcpCredentialsTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listTokensByResourceInternal",
      args: () => ({
        accountId: Schema.String,
        projectId: Schema.String,
        resourceUri: Schema.String,
      }),
      returns: () => Schema.Array(mcpCredentialsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertCredentialInternal",
      args: () => ({
        lookupKey: Schema.String,
        kind: McpCredentialKindSchema,
        accountId: Schema.String,
        projectId: Schema.String,
        connectorId: Schema.String,
        issuer: Schema.String,
        resourceUri: Schema.String,
        tokenEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.optional(Schema.Number),
        updatedMs: Schema.Number,
      }),
      returns: () => mcpCredentialsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteCredentialInternal",
      args: () => ({
        lookupKey: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          deleted: Schema.Boolean,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteConnectorCascadeInternal",
      args: () => ({
        lookupKey: Schema.String,
        accountId: Schema.String,
        projectId: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          deleted: Schema.Boolean,
          purgedCount: Schema.Number,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "consumePendingAuthInternal",
      args: () => ({
        lookupKey: Schema.String,
      }),
      returns: () => Schema.NullOr(mcpCredentialsTable.Doc),
    }),
  );
