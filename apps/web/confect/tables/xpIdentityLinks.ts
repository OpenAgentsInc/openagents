import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Verified Seeder Nostr Key <-> OpenAgents Account identity links (#14534).
 *
 * Enforces:
 *  - 1 `seederPubkey` maps to at most 1 `accountId`.
 *  - 1 `githubUserId` maps to at most 1 reward-eligible `accountId` (Sybil anchor).
 *  - Stores the BIP-340 Schnorr-signed kind `13195` link event JSON for auditability.
 */
export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    seederPubkey: Schema.String,
    githubUserId: Schema.optional(Schema.String),
    linkEventId: Schema.String,
    linkEventJson: Schema.String,
    linkedAtMs: Schema.Number,
  }),
)
  .index("by_seederPubkey", ["seederPubkey"])
  .index("by_accountId", ["accountId"])
  .index("by_githubUserId", ["githubUserId"]);
