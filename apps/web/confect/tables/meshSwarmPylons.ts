import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const SwarmPylonAtLevelSchema = Schema.Literals([1, 2, 3, 4]);
export const SwarmPylonModeSchema = Schema.Literals(["S1_whole", "S2_split", "S3_moa"]);
export const SwarmPylonModelFamilySchema = Schema.Literals([
  "qwen4",
  "deepseek_v41",
  "deepseek_v41_maya",
  "deepseek_v41_uncensored",
  "inkling2_mini",
  "inkling2_mini_base",
]);

export default Table.make(() =>
  Schema.Struct({
    pylonId: Schema.String,
    ownerAccountId: Schema.optional(Schema.String),
    pylonPubkey: Schema.optional(Schema.String),
    label: Schema.optional(Schema.String),
    endpointUrl: Schema.String,
    oaciKeysUrl: Schema.optional(Schema.String),
    oaciEnabled: Schema.optional(Schema.Boolean),
    token: Schema.optional(Schema.String),
    region: Schema.String,
    healthy: Schema.Boolean,
    atLevel: SwarmPylonAtLevelSchema,
    zdrCapable: Schema.Boolean,
    pylonXpLevel: Schema.Number,
    strikes: Schema.Number,
    maxCtxTokens: Schema.Number,
    productMask: Schema.Number,
    swarmMode: Schema.optional(SwarmPylonModeSchema),
    rttMs: Schema.optional(Schema.Number),
    estimatedTtftMs: Schema.Number,
    modelMerkleRoot: Schema.String,
    loraSha256: Schema.optional(Schema.NullOr(Schema.String)),
    warmLoras: Schema.optional(Schema.Array(Schema.String)),
    modelFamily: Schema.optional(SwarmPylonModelFamilySchema),
    supportsCompletions: Schema.optional(Schema.Boolean),
    supportsVision: Schema.optional(Schema.Boolean),
    supportsDynamicLora: Schema.optional(Schema.Boolean),
    activeSlots: Schema.optional(Schema.Number),
    maxSlots: Schema.optional(Schema.Number),
    inflightPrefillTokens: Schema.optional(Schema.Number),
    prefillTps: Schema.optional(Schema.Number),
    queueDepth: Schema.optional(Schema.Number),
    beaconEventJson: Schema.optional(Schema.String),
    updatedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
  }),
)
  .index("by_pylonId", ["pylonId"])
  .index("by_ownerAccountId", ["ownerAccountId"])
  .index("by_pylonPubkey", ["pylonPubkey"])
  .index("by_expiresAtMs", ["expiresAtMs"]);
