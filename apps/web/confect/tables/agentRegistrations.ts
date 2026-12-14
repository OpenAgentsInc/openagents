import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const AgentRegistrationStatusSchema = Schema.Literals([
  "pending_github",
  "completed",
  "claimed",
  "expired",
]);

export const AgentCreditGrantStatusSchema = Schema.Literals([
  "granted",
  "already_claimed_for_github_user",
  "failed",
]);

/**
 * Durable headless AI agent self-registration ledger.
 *
 * Tracks pending agent accounts awaiting owner GitHub OAuth verification,
 * one-time encrypted `oa_live_...` API key delivery (wiped atomically on first
 * poll), and $5.00 USD onboarding credit grant status.
 */
export default Table.make(() =>
  Schema.Struct({
    registrationId: Schema.String,
    registrationTokenHash: Schema.String,
    claimCode: Schema.String,
    accountId: Schema.String,
    agentName: Schema.String,
    keyLabel: Schema.String,
    minTier: Schema.String,
    status: AgentRegistrationStatusSchema,
    githubUserId: Schema.optional(Schema.String),
    githubLogin: Schema.optional(Schema.String),
    githubName: Schema.optional(Schema.String),
    githubEmail: Schema.optional(Schema.String),
    apiKeyId: Schema.optional(Schema.String),
    apiKeyPrefix: Schema.optional(Schema.String),
    encryptedApiKey: Schema.optional(Schema.String),
    scopes: Schema.optional(Schema.Array(Schema.String)),
    creditGrantId: Schema.optional(Schema.String),
    creditGrantedMicros: Schema.optional(Schema.Number),
    creditGrantStatus: Schema.optional(AgentCreditGrantStatusSchema),
    creditExpiresAtMs: Schema.optional(Schema.Number),
    completedAtMs: Schema.optional(Schema.Number),
    claimedAtMs: Schema.optional(Schema.Number),
    lastPolledAtMs: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    expiresAtMs: Schema.Number,
  }),
)
  .index("by_registrationId", ["registrationId"])
  .index("by_registrationTokenHash", ["registrationTokenHash"])
  .index("by_claimCode", ["claimCode"])
  .index("by_accountId", ["accountId"])
  .index("by_githubUserId", ["githubUserId"])
  .index("by_expiresAt", ["expiresAtMs"]);
