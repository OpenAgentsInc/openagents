import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * OpenAI-compatible Model Mesh bearer API keys (`oa_live_...`, #14625).
 *
 * Raw secret is returned once at mint/rotation and NEVER persisted.
 * Only SHA-256 hash (`keyHashSha256`) and display prefix are stored.
 */
export default Table.make(() =>
  Schema.Struct({
    keyId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.NullOr(Schema.String)),
    workspaceName: Schema.optional(Schema.String),
    createdByName: Schema.optional(Schema.String),
    label: Schema.String,
    prefix: Schema.String,
    keyHashSha256: Schema.String,
    minTier: Schema.Literals([
      "auto",
      "private",
      "hardened-os",
      "bare-metal",
      "tee",
    ]),
    scopes: Schema.Array(
      Schema.Literals([
        "mesh:inference",
        "mesh:forge",
        "mesh:read",
        "usage:read",
        "account:read",
      ]),
    ),
    whiteLabel: Schema.optional(Schema.Boolean),
    promptCacheMode: Schema.optional(
      Schema.Literals(["passthrough", "on", "off", "require"]),
    ),
    expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
    createdAtMs: Schema.Number,
    lastUsedAtMs: Schema.NullOr(Schema.Number),
    revokedAtMs: Schema.NullOr(Schema.Number),
  }),
)
  .index("by_accountId", ["accountId"])
  .index("by_keyHash", ["keyHashSha256"])
  .index("by_keyId", ["keyId"]);
