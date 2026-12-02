import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const BriefingItemStatusSchema = Schema.Literals([
  "unread",
  "read",
  "saved",
  "muted",
]);
export type BriefingItemStatus = typeof BriefingItemStatusSchema.Type;

/**
 * Signal-over-Slop Daily Briefing Items table (#52 / ADE-4).
 *
 * Deduplicated idempotently per `(accountId, dedupeKey)` so repeated briefing
 * runs never create duplicate cards in the `Briefings` sidebar shelf.
 */
export default Table.make(() =>
  Schema.Struct({
    itemId: Schema.String,
    accountId: Schema.String,
    subscriptionId: Schema.String,
    canonicalUrl: Schema.String,
    dedupeKey: Schema.String,
    title: Schema.String,
    sourceLabel: Schema.String,
    summary: Schema.String,
    signalScore: Schema.Number,
    topics: Schema.Array(Schema.String),
    status: BriefingItemStatusSchema,
    publishedAtMs: Schema.Number,
    ingestedAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_itemId", ["itemId"])
  .index("by_accountId", ["accountId", "ingestedAtMs"])
  .index("by_account_status", ["accountId", "status", "ingestedAtMs"])
  .index("by_account_dedupeKey", ["accountId", "dedupeKey"]);
