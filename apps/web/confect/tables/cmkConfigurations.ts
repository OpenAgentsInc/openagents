import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Enterprise Customer-Managed Encryption Key (BYOK / CMEK) configurations bound to teams.
 * Referenced by `workspaceFiles.cmkKeyId` and `tenantEncryptionKeys.cmkConfigId`.
 */
export default Table.make(() =>
  Schema.Struct({
    teamId: Schema.String,
    cmkKeyId: Schema.String,
    kmsProvider: Schema.Literals(["gcp_kms", "aws_kms"]),
    kmsKeyResource: Schema.String,
    serviceAccountEmail: Schema.String,
    status: Schema.Literals([
      "pending_verify",
      "active",
      "key_unavailable",
      "revoked",
    ]),
    lastVerifiedMs: Schema.Number,
    createdMs: Schema.Number,
  }),
)
  .index("by_teamId", ["teamId"])
  .index("by_cmkKeyId", ["cmkKeyId"])
  .index("by_status", ["status"]);
