import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const McpCredentialKindSchema = Schema.Literals([
  "oauth_token",
  "client_registration",
  "pkce_state",
  "connector",
]);

/**
 * Strictly server-internal table holding AES-256-GCM encrypted MCP connector
 * records, OAuth 2.1 tokens, DCR/CIMD client registrations, and single-use
 * PKCE transactions. Never exposed via any public Convex query.
 */
export default Table.make(() =>
  Schema.Struct({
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
)
  .index("by_lookupKey", ["lookupKey"])
  .index("by_account_project_kind", ["accountId", "projectId", "kind"])
  .index("by_account_project_resource", ["accountId", "projectId", "resourceUri"])
  .index("by_kind_expiresAt", ["kind", "expiresAtMs"]);
