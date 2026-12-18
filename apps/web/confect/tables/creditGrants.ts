import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Authoritative credit grant ledger.
 *
 * Enforces one $100 GitHub starter credit grant (`github_starter_100`, with
 * backwards compatibility for earlier `github_starter_50` rows) per immutable
 * numeric GitHub user ID (`githubUserId`) and per OpenAgents account, capped
 * to the first 50 open beta testers, with explicit expiration timestamps
 * (`expiresAtMs`, 3 days from claim).
 */
export default Table.make(() =>
  Schema.Struct({
    grantId: Schema.String,
    grantType: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    allowedModels: Schema.optional(Schema.Array(Schema.String)),
    githubUserId: Schema.String,
    githubLogin: Schema.String,
    initialMicros: Schema.Number,
    remainingMicros: Schema.Number,
    grantedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_accountId", ["accountId"])
  .index("by_teamId", ["teamId"])
  .index("by_githubUserId", ["githubUserId"])
  .index("by_grantId", ["grantId"])
  .index("by_grantType", ["grantType"]);
