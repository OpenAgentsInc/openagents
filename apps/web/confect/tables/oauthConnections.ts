import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const OAuthConnectionOwnerScopeSchema = Schema.Literals([
  "account",
  "team",
  "project",
]);

export const OAuthConnectionAuthKindSchema = Schema.Literals([
  "oauth2_pkce",
  "bearer",
  "service_account",
]);

export const OAuthConnectionStatusSchema = Schema.Literals([
  "connected",
  "pending",
  "expired",
  "revoked",
  "error",
]);

/**
 * Strictly server-internal table holding AES-256-GCM encrypted OAuth 2.1 tokens
 * and PKCE transactions for scoped third-party connectors (Google Drive, Google
 * Workspace, Slack, Notion, etc.). NEVER exposed via any public Convex query.
 */
export default Table.make(() =>
  Schema.Struct({
    connectionId: Schema.String,
    ownerScope: OAuthConnectionOwnerScopeSchema,
    ownerId: Schema.String,
    createdByAccountId: Schema.String,
    provider: Schema.String,
    authKind: OAuthConnectionAuthKindSchema,
    displayName: Schema.String,
    accountLabel: Schema.String,
    externalAccountId: Schema.optional(Schema.String),
    grantedScopes: Schema.Array(Schema.String),
    status: OAuthConnectionStatusSchema,
    tokenEnc: Schema.String,
    keyVersion: Schema.String,
    expiresAtMs: Schema.optional(Schema.Number),
    lastError: Schema.optional(Schema.String),
    connectedMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_connectionId", ["connectionId"])
  .index("by_owner", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_owner_provider", ["ownerScope", "ownerId", "provider"])
  .index("by_creator", ["createdByAccountId", "updatedMs"]);
