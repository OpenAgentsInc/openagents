import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Materialized cache of verified `NIP-XP` `swarm-seed` `3193` awards (#14534).
 *
 * Strictly bound to exact uniqueness key `swarm-seed:<epoch>:<btmh>:seeder:<seederPubkey>`,
 * preserving non-spendable XP reputation and tracking `3194` revocations for clawbacks.
 */
export default Table.make(() =>
  Schema.Struct({
    awardEventId: Schema.String,
    refereePubkey: Schema.String,
    questId: Schema.String,
    questCoordinate: Schema.String,
    uniquenessKey: Schema.String,
    seederPubkey: Schema.String,
    accountId: Schema.String,
    btmh: Schema.String,
    epoch: Schema.String,
    xp: Schema.Number,
    acceptedAtSec: Schema.Number,
    awardEventJson: Schema.String,
    revokedAtMs: Schema.optional(Schema.Number),
    revocationEventId: Schema.optional(Schema.String),
    revocationReason: Schema.optional(Schema.String),
    xpClass: Schema.optional(
      Schema.Literals(["pirate", "pylon", "wizard", "rogue", "builder"]),
    ),
    rule: Schema.optional(Schema.String),
    atLevel: Schema.optional(Schema.String),
    receiptId: Schema.optional(Schema.String),
    verdictId: Schema.optional(Schema.String),
    productId: Schema.optional(Schema.String),
    createdAtMs: Schema.Number,
  }),
)
  .index("by_awardEventId", ["awardEventId"])
  .index("by_uniquenessKey", ["uniquenessKey"])
  .index("by_accountId", ["accountId"])
  .index("by_accountId_xpClass", ["accountId", "xpClass"])
  .index("by_receiptId", ["receiptId"])
  .index("by_seederPubkey", ["seederPubkey"])
  .index("by_epoch", ["epoch"]);
