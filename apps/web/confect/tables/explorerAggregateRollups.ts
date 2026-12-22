import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ExplorerRailSchema,
  ExplorerRollupGranularitySchema,
  ExplorerTxFamilySchema,
} from "../shared/explorerSchemas";

export default Table.make(() =>
  Schema.Struct({
    bucketKey: Schema.String,
    granularity: ExplorerRollupGranularitySchema,
    windowStartMs: Schema.Number,
    windowEndMs: Schema.Number,
    family: ExplorerTxFamilySchema,
    txKind: Schema.String,
    rail: ExplorerRailSchema,
    itemizedTxCount: Schema.Number,
    itemizedSats: Schema.Number,
    itemizedMsat: Schema.Number,
    itemizedUsdMicros: Schema.Number,
    privateRollupTxCount: Schema.Number,
    privateRollupSats: Schema.Number,
    privateRollupMsat: Schema.Number,
    privateRollupUsdMicros: Schema.Number,
    isPublished: Schema.Boolean,
    coalescedIntoBucketKey: Schema.NullOr(Schema.String),
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_bucketKey", ["bucketKey"])
  .index("by_granularity_windowStart", ["granularity", "windowStartMs"])
  .index("by_family_granularity_windowStart", ["family", "granularity", "windowStartMs"])
  .index("by_rail_granularity_windowStart", ["rail", "granularity", "windowStartMs"])
  .index("by_published_windowEnd", ["isPublished", "windowEndMs"]);
