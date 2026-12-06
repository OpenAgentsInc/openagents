import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import capabilitiesTable from "./_generated/tables/capabilities";
import capabilityGrantsTable from "./_generated/tables/capabilityGrants";
import disclosurePoliciesTable from "./_generated/tables/disclosurePolicies";
import vaultCredentialsTable from "./_generated/tables/vaultCredentials";
import vaultsTable from "./_generated/tables/vaults";
import {
  CapabilityEffectsDocSchema,
  CapabilityImplKindSchema,
  CapabilityLifecycleStatusSchema,
  CapabilityProfileSchema,
  CapabilityTransportSchema,
  CapabilityWriteApprovalPolicySchema,
  EnvironmentNetworkingTypeSchema,
  GrantPrincipalKindSchema,
  GrantPurposeSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
  VaultAuthTypeSchema,
  VaultStatusSchema,
  VaultTokenEndpointAuthSchema,
} from "./shared/protocolPrimitives";

export class VaultConstraintError extends Schema.TaggedError<
  VaultConstraintError,
  { readonly brand: unique symbol }
>()("VaultConstraintError", {
  code: Schema.Literals([
    "vault_not_found",
    "vault_archived",
    "vault_credential_limit_exceeded",
    "duplicate_mcp_server_url",
    "duplicate_secret_name",
  ]),
  reason: Schema.String,
}) {}

export const VaultCredentialPublicMetadataSchema = Schema.Struct({
  credentialId: Schema.String,
  vaultId: Schema.String,
  ownerScope: ResourceOwnerScopeSchema,
  ownerId: Schema.String,
  displayName: Schema.String,
  authType: VaultAuthTypeSchema,
  mcpServerUrl: Schema.optional(Schema.String),
  secretName: Schema.optional(Schema.String),
  tokenEndpoint: Schema.optional(Schema.String),
  clientId: Schema.optional(Schema.String),
  tokenEndpointAuthType: Schema.optional(VaultTokenEndpointAuthSchema),
  networkingType: EnvironmentNetworkingTypeSchema,
  allowedHosts: Schema.Array(Schema.String),
  injectHeader: Schema.Boolean,
  injectBody: Schema.Boolean,
  keyVersion: Schema.String,
  expiresAtMs: Schema.optional(Schema.Number),
  status: VaultStatusSchema,
  lastValidatedMs: Schema.optional(Schema.Number),
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
  archivedMs: Schema.optional(Schema.Number),
});

/**
 * Strictly server-internal Confect group for `openagents.capability.v1`,
 * `openagents.grant.v1`, `openagents.policy.v1.DisclosurePolicy`, and `/v1/vaults`.
 * Encrypted secret ciphertext (`vaultCredentials.secretEnc`) NEVER leaves internal bounds.
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertCapabilityInternal",
      args: () => ({
        capabilityId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        name: Schema.String,
        version: Schema.String,
        profile: CapabilityProfileSchema,
        transport: CapabilityTransportSchema,
        endpoint: Schema.optional(Schema.String),
        connectionId: Schema.optional(Schema.String),
        vaultId: Schema.optional(Schema.String),
        summary: Schema.String,
        inputSchemaJson: Schema.String,
        outputSchemaJson: Schema.optional(Schema.String),
        declaredEffects: CapabilityEffectsDocSchema,
        redactedFields: Schema.Array(Schema.String),
        writeApprovalPolicy: CapabilityWriteApprovalPolicySchema,
        implementationKind: CapabilityImplKindSchema,
        implementationSource: Schema.String,
        evalCasesJson: Schema.optional(Schema.String),
        status: CapabilityLifecycleStatusSchema,
        activeGrantId: Schema.optional(Schema.String),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => capabilitiesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listCapabilitiesByOwnerInternal",
      args: () => ({
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
      }),
      returns: () => Schema.Array(capabilitiesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "issueCapabilityGrantInternal",
      args: () => ({
        grantId: Schema.String,
        issuerAccountId: Schema.String,
        scope: ResourceOwnerScopeSchema,
        scopeId: Schema.String,
        principalKind: GrantPrincipalKindSchema,
        principalId: Schema.String,
        capabilityId: Schema.String,
        capabilityRevision: Schema.optional(Schema.Number),
        purpose: GrantPurposeSchema,
        effects: CapabilityEffectsDocSchema,
        basisEvalRunId: Schema.optional(Schema.String),
        expiresAtMs: Schema.Number,
        createdMs: Schema.Number,
      }),
      returns: () => capabilityGrantsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeCapabilityGrantInternal",
      args: () => ({
        grantId: Schema.String,
        revokedAtMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(capabilityGrantsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listGrantsByScopePrincipalInternal",
      args: () => ({
        scope: ResourceOwnerScopeSchema,
        scopeId: Schema.String,
        principalKind: GrantPrincipalKindSchema,
        principalId: Schema.String,
      }),
      returns: () => Schema.Array(capabilityGrantsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertDisclosurePolicyInternal",
      args: () => ({
        policyId: Schema.String,
        scope: ResourceOwnerScopeSchema,
        scopeId: Schema.String,
        issuerAccountId: Schema.String,
        rulesJson: Schema.String,
        observerGrantsJson: Schema.String,
        requireSignoffForExternal: Schema.Boolean,
        nowMs: Schema.Number,
      }),
      returns: () => disclosurePoliciesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getDisclosurePolicyInternal",
      args: () => ({
        scope: ResourceOwnerScopeSchema,
        scopeId: Schema.String,
      }),
      returns: () => Schema.NullOr(disclosurePoliciesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertVaultInternal",
      args: () => ({
        vaultId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        name: Schema.String,
        description: Schema.optional(Schema.String),
        metadata: Schema.optional(MetadataRecordSchema),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => vaultsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "archiveVaultInternal",
      args: () => ({
        vaultId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(vaultsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listVaultsByOwnerInternal",
      args: () => ({
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(vaultsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertVaultCredentialInternal",
      args: () => ({
        credentialId: Schema.String,
        vaultId: Schema.String,
        displayName: Schema.String,
        authType: VaultAuthTypeSchema,
        mcpServerUrl: Schema.optional(Schema.String),
        secretName: Schema.optional(Schema.String),
        tokenEndpoint: Schema.optional(Schema.String),
        clientId: Schema.optional(Schema.String),
        tokenEndpointAuthType: Schema.optional(VaultTokenEndpointAuthSchema),
        networkingType: EnvironmentNetworkingTypeSchema,
        allowedHosts: Schema.Array(Schema.String),
        injectHeader: Schema.Boolean,
        injectBody: Schema.Boolean,
        secretEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.optional(Schema.Number),
        nowMs: Schema.Number,
      }),
      returns: () => VaultCredentialPublicMetadataSchema,
      error: () => VaultConstraintError,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listVaultCredentialsMetadataInternal",
      args: () => ({
        vaultId: Schema.String,
        includeArchived: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(VaultCredentialPublicMetadataSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getVaultCredentialSecretInternal",
      args: () => ({
        credentialId: Schema.String,
      }),
      returns: () => Schema.NullOr(vaultCredentialsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "archiveVaultCredentialInternal",
      args: () => ({
        credentialId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(VaultCredentialPublicMetadataSchema),
    }),
  );
