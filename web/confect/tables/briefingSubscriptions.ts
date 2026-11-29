import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const BriefingSourceKindSchema = Schema.Literals([
  "rss",
  "atom",
  "arxiv",
  "hn",
  "web",
  "email_digest",
]);
export type BriefingSourceKind = typeof BriefingSourceKindSchema.Type;

/**
 * Signal-over-Slop Daily Briefing Subscriptions table (#52 / ADE-4).
 *
 * Stores per-account feed subscriptions configured conversationally via
 * `openagents.briefings.*` MCP tools or authenticated `/api/briefings/sources` routes.
 */
export default Table.make(() =>
  Schema.Struct({
    subscriptionId: Schema.String,
    accountId: Schema.String,
    kind: BriefingSourceKindSchema,
    label: Schema.String,
    url: Schema.String,
    topics: Schema.Array(Schema.String),
    mutedTopics: Schema.Array(Schema.String),
    minSignalScore: Schema.Number,
    enabled: Schema.Boolean,
    lastRunAtMs: Schema.optional(Schema.Number),
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_subscriptionId", ["subscriptionId"])
  .index("by_accountId", ["accountId", "createdAtMs"])
  .index("by_account_url", ["accountId", "url"]);
