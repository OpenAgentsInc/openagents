import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
  VaultStatusSchema,
} from "../shared/protocolPrimitives";

/**
 * Credential vaults (`vlt_`, `/v1/vaults` & `openagents.agent.managed.v1.Vault`).
 * Holds metadata only; encrypted credential material lives strictly in `vaultCredentials`.
 */
export default Table.make(() =>
  Schema.Struct({
    vaultId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    name: Schema.String,
    description: Schema.optional(Schema.String),
    credentialCount: Schema.Number,
    status: VaultStatusSchema,
    metadata: Schema.optional(MetadataRecordSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    archivedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_vaultId", ["vaultId"])
  .index("by_owner", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"]);
