import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Per-tenant KMS-wrapped Data Encryption Key (`DEK`) epochs for `VaultCryptoV2`.
 *
 * Raw 32-byte DEKs are NEVER stored in Convex; only the KMS-wrapped ciphertext
 * (`wrappedDekB64`) and key version metadata are persisted here.
 */
export default Table.make(() =>
  Schema.Struct({
    tenantScope: Schema.Literals(["account", "team", "workspace"]),
    tenantId: Schema.String,
    keyEpoch: Schema.Number,
    kmsProvider: Schema.Literals(["gcp_kms", "aws_kms", "local_dev"]),
    kmsKeyResource: Schema.String,
    kmsKeyVersion: Schema.String,
    hkdfSaltKeyVersion: Schema.optional(Schema.String),
    wrappedDekB64: Schema.String,
    cmkConfigId: Schema.optional(Schema.String),
    status: Schema.Literals(["active", "decrypt_only", "revoked"]),
    writeCountEstimate: Schema.Number,
    createdMs: Schema.Number,
    rotatedAtMs: Schema.optional(Schema.Number),
    revokedAtMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_tenant_epoch", ["tenantScope", "tenantId", "keyEpoch"])
  .index("by_tenant_status", ["tenantScope", "tenantId", "status"])
  .index("by_kmsKeyVersion", ["kmsKeyVersion"])
  .index("by_cmkConfigId", ["cmkConfigId"]);
