import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  EnvironmentNetworkingTypeSchema,
  ResourceOwnerScopeSchema,
  VaultAuthTypeSchema,
  VaultStatusSchema,
  VaultTokenEndpointAuthSchema,
} from "../shared/protocolPrimitives";

/**
 * Strictly server-internal Vault credentials (`vcrd_`, `/v1/vaults/{id}/credentials`).
 * `secretEnc` is AES-256-GCM + AAD encrypted and NEVER returned by any public query.
 */
export default Table.make(() =>
  Schema.Struct({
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
    secretEnc: Schema.String,
    keyVersion: Schema.String,
    expiresAtMs: Schema.optional(Schema.Number),
    status: VaultStatusSchema,
    lastValidatedMs: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    archivedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_credentialId", ["credentialId"])
  .index("by_vault_status", ["vaultId", "status", "createdMs"])
  .index("by_vault_mcpUrl", ["vaultId", "mcpServerUrl"])
  .index("by_vault_secretName", ["vaultId", "secretName"]);
