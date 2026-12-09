import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

const RsiLeverKindSchema = Schema.Literals([
  "L-A_prompt_context",
  "L-B_skill_tool_recipe",
  "L-C_repo_code_harness",
  "L-D_operator_policy",
  "L-E_exact_authority_core",
  "L-F_sovereign_lora",
]);

/**
 * Immutable promotion receipts for Recursive Self-Improvement loops (`rsip_`, #14590).
 *
 * Records exact paired statistical evidence (one-sided McNemar p-value, Confirm delta bps)
 * and integer USD-micro marginal ROI (`marginalRoiMicrosPerBps`).
 */
export default Table.make(() =>
  Schema.Struct({
    promotionId: Schema.String,
    loopId: Schema.String,
    experimentId: Schema.String,
    lever: RsiLeverKindSchema,
    baselineScoreBps: Schema.Number,
    previousChampionBps: Schema.Number,
    newChampionBps: Schema.Number,
    confirmDeltaBps: Schema.Number,
    pMcNemar: Schema.Number,
    spentUsdMicros: Schema.Number,
    marginalRoiMicrosPerBps: Schema.NullOr(Schema.Number),
    artifactRef: Schema.NullOr(Schema.String),
    createdAtMs: Schema.Number,
  }),
)
  .index("by_promotionId", ["promotionId"])
  .index("by_loop_created", ["loopId", "createdAtMs"]);
