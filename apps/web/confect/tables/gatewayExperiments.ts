import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const GatewayExperimentVariantRowSchema = Schema.Struct({
  name: Schema.String,
  weight: Schema.Number,
  model: Schema.optional(Schema.String),
  systemPromptPrefix: Schema.optional(Schema.String),
  cartridgeId: Schema.optional(Schema.String),
  ranking: Schema.optional(
    Schema.Literals([
      "balance",
      "discount",
      "speed",
      "throughput",
      "privacy",
      "local_first",
    ]),
  ),
});

/**
 * Sticky A/B routing experiments (`X-OA-Experiment`, `#14711` GW-07).
 */
export default Table.make(() =>
  Schema.Struct({
    experimentId: Schema.String,
    accountId: Schema.String,
    slug: Schema.String,
    name: Schema.String,
    status: Schema.Literals(["running", "paused"]),
    variants: Schema.Array(GatewayExperimentVariantRowSchema),
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_experimentId", ["experimentId"])
  .index("by_accountId", ["accountId"])
  .index("by_accountId_slug", ["accountId", "slug"]);
