import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Strictly server-internal table recording processed GitHub webhook
 * `X-GitHub-Delivery` IDs with TTL expiry so retries across Vercel cold starts
 * or concurrent instances never double-dispatch agent turns.
 */
export default Table.make(() =>
  Schema.Struct({
    deliveryId: Schema.String,
    eventName: Schema.optional(Schema.String),
    receivedMs: Schema.Number,
    expiresAtMs: Schema.Number,
  }),
)
  .index("by_deliveryId", ["deliveryId"])
  .index("by_expiresAt", ["expiresAtMs"]);
